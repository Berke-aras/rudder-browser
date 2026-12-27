import {createServer} from 'node:http'
import {connect as netConnect} from 'node:net'

// Blind CONNECT tunnel proxy (no MITM). Resolves once and connects strictly by pinned IP.
const CONNECT_RE = /^([^:\s/]+):(\d{1,5})$/

function defaultConnect({ip, port}) {
  return netConnect({host: ip, port})
}

export function createHttpsEgressProxy({
  policy,
  resolve,
  connect = defaultConnect,
  maxTunnels = 16,
  idleTimeoutMs = 60_000
} = {}) {
  if (!policy || typeof policy.authorizeHost !== 'function' || typeof policy.onCut !== 'function') {
    throw Error('invalid_policy')
  }
  const counts = {allowed: 0, denied: 0, forbiddenIp: 0, nonConnect: 0, killed: 0}
  const activeTunnels = new Set()

  const unsub = policy.onCut(ownerJob => {
    for (const tunnel of [...activeTunnels]) {
      if (ownerJob === null || tunnel.ownerJob === ownerJob) {
        counts.killed++
        tunnel.destroy()
      }
    }
  })

  const server = createServer((req, res) => {
    counts.nonConnect++
    res.writeHead(405, {'Content-Type': 'text/plain', 'Cache-Control': 'no-store'})
    res.end('CONNECT only')
  })

  server.on('connect', async (req, clientSocket, head) => {
    const replyClose = (status, reason) => {
      try {
        if (!clientSocket.destroyed) {
          clientSocket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
        }
      } catch {}
      clientSocket.destroy()
    }
    clientSocket.on('error', () => clientSocket.destroy())
    const match = typeof req.url === 'string' ? req.url.match(CONNECT_RE) : null
    if (!match) {
      counts.denied++
      return replyClose(400, 'Bad Request')
    }
    if (activeTunnels.size >= maxTunnels) {
      counts.denied++
      return replyClose(503, 'Service Unavailable')
    }
    const rawHost = match[1]
    const port = Number(match[2])
    const decision = await policy.authorizeHost(rawHost, port, resolve)
    if (clientSocket.destroyed) return
    if (!decision.ok) {
      if (decision.error === 'forbidden_ip') counts.forbiddenIp++
      counts.denied++
      return replyClose(decision.error === 'stopped' ? 503 : 403, decision.error === 'stopped' ? 'Service Unavailable' : 'Forbidden')
    }

    let upstream
    let tunnel
    const cleanup = () => {
      if (tunnel) activeTunnels.delete(tunnel)
      clientSocket.destroy()
      upstream?.destroy()
    }
    tunnel = {ownerJob: decision.ownerJob, destroy: cleanup}
    activeTunnels.add(tunnel)

    try {
      upstream = connect({ip: decision.ip, port: decision.port, host: decision.host})
    } catch {
      counts.denied++
      cleanup()
      return
    }
    let established = false
    upstream.setTimeout(idleTimeoutMs, cleanup)
    clientSocket.setTimeout(idleTimeoutMs, cleanup)
    upstream.once('error', () => {
      if (!established) replyClose(502, 'Bad Gateway')
      cleanup()
    })
    clientSocket.once('close', cleanup)
    upstream.once('close', cleanup)
    upstream.once('connect', () => {
      if (!activeTunnels.has(tunnel) || clientSocket.destroyed) {
        cleanup()
        return
      }
      established = true
      counts.allowed++
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head?.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
  })

  function stats() {
    return {...counts, activeTunnels: activeTunnels.size}
  }

  function halt() {
    policy.halt()
    for (const tunnel of [...activeTunnels]) {
      counts.killed++
      tunnel.destroy()
    }
  }

  function close() {
    unsub()
    for (const tunnel of [...activeTunnels]) tunnel.destroy()
    server.closeAllConnections?.()
    return new Promise(resolveClose => {
      if (!server.listening) return resolveClose()
      server.close(() => resolveClose())
    })
  }

  return {server, stats, halt, close}
}
