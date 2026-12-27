import {promises as dns} from 'node:dns'
import {isIP} from 'node:net'
import {isForbiddenIp} from './egress.js'

// Strict ASCII hostname allowlist + time-bounded SSO/CDN/OAuth grants.
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const REASONS = new Set(['sso', 'cdn', 'oauth'])

export function normalizeHost(raw) {
  if (typeof raw !== 'string') return null
  const host = raw.toLowerCase()
  if (host.length < 4 || host.length > 253 || !HOST_RE.test(host) || isIP(host)) return null
  return host
}

async function defaultResolve(host) {
  const rows = await dns.lookup(host, {all: true})
  return rows.map(r => r.address)
}

export function createEgressPolicy({allowHosts = [], allowPorts = [443], now = Date.now} = {}) {
  const staticHosts = new Set()
  for (const h of allowHosts) {
    const norm = normalizeHost(h)
    if (!norm) throw Error('invalid_host')
    staticHosts.add(norm)
  }
  const ports = new Set()
  for (const p of allowPorts) {
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw Error('invalid_port')
    ports.add(p)
  }

  const temporary = new Map() // host -> { host, reason, ownerJob, expiresAt }
  const cutListeners = new Set()
  let halted = false

  function sweep() {
    const ts = now()
    for (const [host, grant] of temporary.entries()) {
      if (ts >= grant.expiresAt) temporary.delete(host)
    }
  }

  function notifyCut(ownerJob) {
    for (const fn of cutListeners) {
      try { fn(ownerJob) } catch {}
    }
  }

  function onCut(fn) {
    if (typeof fn !== 'function') throw Error('invalid_listener')
    cutListeners.add(fn)
    return () => cutListeners.delete(fn)
  }

  function grantTemporary(rawHost, {ttlMs = 120_000, reason = 'sso', ownerJob} = {}) {
    if (halted) return {ok: false, error: 'stopped'}
    const host = normalizeHost(rawHost)
    if (!host) return {ok: false, error: 'invalid_host'}
    if (!REASONS.has(reason)) return {ok: false, error: 'invalid_reason'}
    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 600_000) return {ok: false, error: 'invalid_ttl'}
    if (typeof ownerJob !== 'string' || !ownerJob.trim()) return {ok: false, error: 'schema'}
    sweep()
    const expiresAt = now() + ttlMs
    temporary.set(host, {host, reason, ownerJob, expiresAt})
    return {ok: true, host, reason, expiresAt}
  }

  function revokeJob(ownerJob) {
    let removed = 0
    for (const [host, grant] of [...temporary.entries()]) {
      if (grant.ownerJob === ownerJob) {
        temporary.delete(host)
        removed++
      }
    }
    notifyCut(ownerJob)
    return {removed}
  }

  function halt() {
    halted = true
    temporary.clear()
    notifyCut(null)
    return {halted: true}
  }

  function resume() {
    halted = false
    return {halted: false}
  }

  async function authorizeHost(rawHost, port, resolve = defaultResolve) {
    if (halted) return {ok: false, error: 'stopped'}
    const host = normalizeHost(rawHost)
    if (!host) return {ok: false, error: 'invalid_host'}
    if (!Number.isInteger(port) || !ports.has(port)) return {ok: false, error: 'port_denied'}
    sweep()
    let ownerJob = null
    if (!staticHosts.has(host)) {
      const grant = temporary.get(host)
      if (!grant) return {ok: false, error: 'host_denied'}
      ownerJob = grant.ownerJob
    }
    let ips
    try {
      ips = await resolve(host)
    } catch {
      return {ok: false, error: 'dns_failed'}
    }
    if (!Array.isArray(ips) || ips.length === 0) return {ok: false, error: 'dns_failed'}
    if (!ips.every(ip => typeof ip === 'string' && !isForbiddenIp(ip))) {
      return {ok: false, error: 'forbidden_ip'}
    }
    return {ok: true, host, port, ip: ips[0], ownerJob}
  }

  function list() {
    sweep()
    return {
      halted,
      staticHosts: [...staticHosts].sort(),
      allowPorts: [...ports].sort((a, b) => a - b),
      temporary: [...temporary.values()].map(g => ({
        host: g.host,
        reason: g.reason,
        ownerJob: g.ownerJob,
        expiresAt: g.expiresAt
      }))
    }
  }

  return {grantTemporary, revokeJob, halt, resume, authorizeHost, onCut, list}
}
