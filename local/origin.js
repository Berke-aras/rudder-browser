import {isIP} from 'node:net'

// Validates public HTTPS origins usable for WebAuthn passkeys, notifications, and remote MCP.
// Rejects HTTP, IP literals, localhost, .local/.internal domains, credentials, paths, queries, and hashes.
const DOMAIN_RE = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

export function parsePublicOrigin(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw Error('invalid_public_origin')
  let u
  try { u = new URL(value) } catch { throw Error('invalid_public_origin') }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search !== '' || u.hash !== '' ||
      u.username !== '' || u.password !== '') {
    throw Error('invalid_public_origin')
  }
  const host = u.hostname.toLowerCase()
  if (!host || isIP(host) !== 0 || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal') || !DOMAIN_RE.test(host)) {
    throw Error('invalid_public_origin')
  }
  return {origin: u.origin, host: u.host, hostname: host}
}

export function isSafePublicOrigin(value) {
  try {
    return parsePublicOrigin(value) !== null
  } catch {
    return false
  }
}
