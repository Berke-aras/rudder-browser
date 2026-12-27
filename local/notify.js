import {parsePublicOrigin} from './origin.js'

// Optional zero-secret notification bridge pointing only to a validated HTTPS panel origin.
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const REASONS = new Set(['login', 'otp', 'challenge', 'unsupported', 'user'])

function validatePanelUrl(raw) {
  try {
    const parsed = parsePublicOrigin(raw)
    if (!parsed) throw Error('invalid_panel_url')
    return parsed.origin
  } catch {
    throw Error('invalid_panel_url')
  }
}

export function createNotifier({enabled = false, panelUrl, send, now = Date.now, maxPerMinute = 10} = {}) {
  const origin = validatePanelUrl(panelUrl)
  if (send !== undefined && typeof send !== 'function') throw Error('invalid_sender')
  let active = !!enabled
  const seenJobs = new Set()
  const timestamps = []

  function setEnabled(value) {
    active = !!value
    return {enabled: active}
  }

  async function notify(payload) {
    if (!active) return {skipped: 'disabled'}
    if (!send) return {skipped: 'no_sender'}
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {error: 'schema'}
    if (Object.keys(payload).sort().join(' ') !== 'job reason') return {error: 'schema'}
    const {job, reason} = payload
    if (typeof job !== 'string' || !UUID_RE.test(job) || typeof reason !== 'string' || !REASONS.has(reason)) {
      return {error: 'schema'}
    }
    if (seenJobs.has(job)) return {skipped: 'duplicate'}
    const ts = now()
    while (timestamps.length && ts - timestamps[0] >= 60_000) timestamps.shift()
    if (timestamps.length >= maxPerMinute) return {skipped: 'rate_limited'}
    const message = `Dümen · Onay gerekiyor (${reason}) · ${job.slice(0, 8)} · ${origin}`
    seenJobs.add(job)
    timestamps.push(ts)
    try {
      await send({message, url: origin})
      return {sent: true, message}
    } catch {
      return {error: 'delivery_failed'}
    }
  }

  return {notify, setEnabled, isEnabled: () => active}
}
