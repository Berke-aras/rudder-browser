import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {request as httpRequest} from 'node:http'
import {createServer as createTlsServer} from 'node:https'
import {connect as netConnect} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import {createEgressPolicy, normalizeHost} from '../local/egress-policy.js'
import {createHttpsEgressProxy} from '../local/https-egress.js'

const PUBLIC_IP = '93.184.216.34'

function makeCert(t, cn = 'allowed.example.test') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-tls-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', keyPath, '-out', certPath,
    '-subj', `/CN=${cn}`,
    '-addext', `subjectAltName=DNS:allowed.example.test,DNS:sso.example.test`
  ], {stdio: 'ignore'})
  return {key: readFileSync(keyPath), cert: readFileSync(certPath)}
}

function rawConnect(proxyPort, target) {
  return new Promise((resolve, reject) => {
    const sock = netConnect({host: '127.0.0.1', port: proxyPort})
    let head = ''
    sock.on('error', reject)
    sock.on('connect', () => sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`))
    const onData = chunk => {
      head += chunk.toString('latin1')
      const idx = head.indexOf('\r\n\r\n')
      if (idx !== -1) {
        sock.off('data', onData)
        const status = Number(head.match(/^HTTP\/1\.1 (\d{3})/)?.[1] ?? 0)
        resolve({status, sock, head: head.slice(0, idx)})
      }
    }
    sock.on('data', onData)
    sock.on('close', () => {
      const status = Number(head.match(/^HTTP\/1\.1 (\d{3})/)?.[1] ?? 0)
      resolve({status, sock, head})
    })
  })
}

function tlsGetOverSocket(sock, cert, host) {
  return new Promise((resolve, reject) => {
    const tlsSock = tls.connect({socket: sock, servername: host, ca: cert, rejectUnauthorized: true})
    let data = ''
    tlsSock.on('error', reject)
    tlsSock.on('secureConnect', () => tlsSock.write(`GET /ok HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`))
    tlsSock.on('data', c => data += c.toString('utf8'))
    tlsSock.on('end', () => resolve(data))
  })
}

test('https egress allows pinned CONNECT TLS, blocks plain HTTP, bad hosts/ports/IPs, revokes and halts', async t => {
  assert.equal(normalizeHost('Allowed.Example.Test'), 'allowed.example.test')
  assert.equal(normalizeHost('*.example.test'), null)
  assert.equal(normalizeHost('127.0.0.1'), null)
  assert.equal(normalizeHost('site.test:443'), null)

  const {key, cert} = makeCert(t)
  let upstreamHits = 0
  const tlsSrv = createTlsServer({key, cert}, (req, res) => {
    upstreamHits++
    res.writeHead(200, {'Content-Type': 'text/plain'})
    res.end('TLS-OK')
  })
  await new Promise(r => tlsSrv.listen(0, '127.0.0.1', r))
  const tlsPort = tlsSrv.address().port

  let clock = 1700000000000
  let dnsMap = {
    'allowed.example.test': [PUBLIC_IP],
    'sso.example.test': [PUBLIC_IP]
  }
  const policy = createEgressPolicy({allowHosts: ['allowed.example.test'], allowPorts: [443], now: () => clock})
  const proxy = createHttpsEgressProxy({
    policy,
    resolve: async h => dnsMap[h] ?? [],
    connect: ({ip}) => {
      if (ip !== PUBLIC_IP) throw Error('unexpected_connect_ip')
      return netConnect({host: '127.0.0.1', port: tlsPort})
    }
  })
  await new Promise(r => proxy.server.listen(0, '127.0.0.1', r))
  const proxyPort = proxy.server.address().port

  t.after(async () => {
    await proxy.close()
    tlsSrv.close()
  })

  // 1. Plain HTTP GET rejected with 405, zero upstream hits.
  const plainStatus = await new Promise((resolve, reject) => {
    const req = httpRequest({host: '127.0.0.1', port: proxyPort, path: 'http://allowed.example.test/', method: 'GET'}, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(plainStatus, 405)
  assert.equal(upstreamHits, 0)

  // 2. Disallowed host and ports rejected, zero upstream hits.
  for (const target of ['evil.example.test:443', 'allowed.example.test:80', 'allowed.example.test:22', 'allowed.example.test:4450']) {
    const r = await rawConnect(proxyPort, target)
    r.sock.destroy()
    assert.equal(r.status, 403, target)
  }
  assert.equal(upstreamHits, 0)

  // 3. Forbidden / mixed DNS IPs fail closed, zero upstream hits.
  for (const badIps of [['127.0.0.1'], ['100.64.0.1'], ['169.254.169.254'], ['::1'], ['::ffff:127.0.0.1'], [PUBLIC_IP, '10.0.0.1']]) {
    dnsMap['allowed.example.test'] = badIps
    const r = await rawConnect(proxyPort, 'allowed.example.test:443')
    r.sock.destroy()
    assert.equal(r.status, 403, JSON.stringify(badIps))
  }
  assert.equal(upstreamHits, 0)
  assert.equal(proxy.stats().forbiddenIp, 6)

  // 4. Allowed host establishes blind end-to-end TLS tunnel.
  dnsMap['allowed.example.test'] = [PUBLIC_IP]
  const ok = await rawConnect(proxyPort, 'allowed.example.test:443')
  assert.equal(ok.status, 200)
  const resp = await tlsGetOverSocket(ok.sock, cert, 'allowed.example.test')
  assert.ok(resp.includes('TLS-OK'))
  assert.equal(upstreamHits, 1)

  // 5. Temporary SSO grant works while valid, cuts live tunnel immediately on revokeJob, and expires by TTL.
  assert.equal(policy.grantTemporary('sso.example.test', {ttlMs: 5000, reason: 'sso', ownerJob: 'job-1'}).ok, true)
  const liveSso = await rawConnect(proxyPort, 'sso.example.test:443')
  assert.equal(liveSso.status, 200)
  let ssoClosed = false
  liveSso.sock.once('close', () => { ssoClosed = true })
  assert.equal(policy.revokeJob('job-1').removed, 1)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(ssoClosed, true)
  const afterRevoke = await rawConnect(proxyPort, 'sso.example.test:443')
  afterRevoke.sock.destroy()
  assert.equal(afterRevoke.status, 403)

  assert.equal(policy.grantTemporary('sso.example.test', {ttlMs: 2000, reason: 'cdn', ownerJob: 'job-2'}).ok, true)
  clock += 2500
  const afterTtl = await rawConnect(proxyPort, 'sso.example.test:443')
  afterTtl.sock.destroy()
  assert.equal(afterTtl.status, 403)

  // 6. Halt kill-switch cuts active tunnels and rejects new CONNECT with 503.
  const hold = await rawConnect(proxyPort, 'allowed.example.test:443')
  assert.equal(hold.status, 200)
  let holdClosed = false
  hold.sock.once('close', () => { holdClosed = true })
  proxy.halt()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(holdClosed, true)
  const afterHalt = await rawConnect(proxyPort, 'allowed.example.test:443')
  afterHalt.sock.destroy()
  assert.equal(afterHalt.status, 503)
  assert.ok(proxy.stats().killed >= 2)
})
