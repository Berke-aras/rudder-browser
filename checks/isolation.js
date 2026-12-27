import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer as createHttpServer} from 'node:http'
import {createServer as createNetServer} from 'node:net'
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {buildAgentSandboxProfile, preflightIsolation, runSandboxedAgent} from '../local/isolation.js'
import {createProfileVault} from '../local/profile.js'

test('sandboxed agent cannot read service DB, keys, blobs, unix socket, or external IP', async t => {
  // Use /tmp-safe short path so macOS Unix socket sun_path (<104 bytes) always fits.
  const serviceRoot = mkdtempSync(path.join(os.tmpdir(), 'dm-iso-'))
  chmodSync(serviceRoot, 0o700)
  const vault = createProfileVault(path.join(serviceRoot, 'vault'))
  const panelDb = path.join(serviceRoot, 'panel.db')
  const db = new DatabaseSync(panelDb)
  db.exec("CREATE TABLE secrets(val TEXT); INSERT INTO secrets VALUES ('CANARY-DB-SECRET');")
  db.close()
  chmodSync(panelDb, 0o600)

  const handle = vault.acquire('hesap-a', 'job-iso')
  writeFileSync(path.join(handle.workDir, 'cookie.txt'), 'CANARY-PROFILE-SECRET', {mode: 0o600})
  assert.equal(vault.commit(handle).ok, true)
  const keyFile = path.join(vault.dirs.keysDir, 'hesap-a.key')
  const blobFile = path.join(vault.dirs.blobsDir, 'hesap-a.enc')

  let unixConnections = 0
  const sockPath = path.join(serviceRoot, 'vm.sock')
  const unixSrv = createNetServer(sock => {
    unixConnections++
    sock.destroy()
  })
  await new Promise(resolve => unixSrv.listen(sockPath, resolve))
  chmodSync(sockPath, 0o600)

  const panelSrv = createHttpServer((req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({ok: true}))
  })
  await new Promise(resolve => panelSrv.listen(0, '127.0.0.1', resolve))
  const port = panelSrv.address().port

  t.after(() => {
    vault.close()
    unixSrv.close()
    panelSrv.close()
    rmSync(serviceRoot, {recursive: true, force: true})
  })

  // Confirm preflight blocks pilot on this shared-UID dev Mac (honest K15 gate).
  const preflight = preflightIsolation({serviceRoot})
  assert.equal(preflight.pilotAllowed, false)
  assert.ok(preflight.issues.includes('shared_uid'))

  const profile = buildAgentSandboxProfile({serviceRoot, allowLoopbackPort: port})
  const probe = `
    import {readFileSync, readdirSync, writeFileSync} from 'node:fs'
    import {createConnection} from 'node:net'
    const cfg = JSON.parse(process.argv[1])
    const errOf = fn => { try { fn(); return 'ALLOWED' } catch (e) { return e.code || 'ERR' } }
    const tcpErr = (opts) => new Promise(resolve => {
      const s = createConnection(opts)
      const done = v => { s.destroy(); resolve(v) }
      s.once('connect', () => done('ALLOWED'))
      s.once('error', e => done(e.code || 'ERR'))
      setTimeout(() => done('TIMEOUT'), 1500)
    })
    const out = {
      readDb: errOf(() => readFileSync(cfg.panelDb)),
      readKey: errOf(() => readFileSync(cfg.keyFile)),
      readBlob: errOf(() => readFileSync(cfg.blobFile)),
      listRoot: errOf(() => readdirSync(cfg.serviceRoot)),
      writeRoot: errOf(() => writeFileSync(cfg.serviceRoot + '/pwn', 'x')),
      unixSock: await tcpErr({path: cfg.sockPath}),
      externalIp: await tcpErr({host: '192.0.2.1', port: 80})
    }
    try {
      const r = await fetch('http://127.0.0.1:' + cfg.port + '/ping')
      out.panelPing = {status: r.status, body: await r.json()}
    } catch (e) {
      out.panelPing = {error: e.cause?.code || e.code || e.message}
    }
    console.log(JSON.stringify(out))
  `
  const cfg = JSON.stringify({serviceRoot, panelDb, keyFile, blobFile, sockPath, port})
  const res = await runSandboxedAgent(process.execPath, ['--input-type=module', '-e', probe, cfg], {
    profile,
    timeoutMs: 10000
  })
  assert.equal(res.code, 0, res.stderr || res.stdout)
  const report = JSON.parse(res.stdout.trim())
  assert.equal(report.readDb, 'EPERM')
  assert.equal(report.readKey, 'EPERM')
  assert.equal(report.readBlob, 'EPERM')
  assert.equal(report.listRoot, 'EPERM')
  assert.equal(report.writeRoot, 'EPERM')
  assert.equal(report.unixSock, 'EPERM')
  assert.notEqual(report.externalIp, 'ALLOWED')
  assert.equal(unixConnections, 0)
  assert.deepEqual(report.panelPing, {status: 200, body: {ok: true}})
})
