import {createHash, randomUUID, timingSafeEqual} from 'node:crypto'
import {
  chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync, writeSync
} from 'node:fs'
import path from 'node:path'

// K13 general download/upload quarantine gate. Uses only Node.js stdlib.
// File names and claimed MIME types are never trusted; content bytes decide.
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii')
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
const PDF_ACTIVE_RE = /\/(?:JavaScript|JS|Launch|OpenAction|AA|EmbeddedFile|RichMedia|XFA)(?=[\s\/<\[\(]|$)/i
const TEXT_ACTIVE_HEAD_RE = /^\s*(?:<!doctype\s+html|<html\b|<script\b|<svg\b|<\?xml\b)/i
const TEXT_SCRIPT_RE = /<script\b/i
const fail = error => ({error})

function startsWith(buf, bytes) {
  if (buf.length < bytes.length) return false
  for (let i = 0; i < bytes.length; i++) if (buf[i] !== bytes[i]) return false
  return true
}

function isArchive(buf) {
  return startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || // ZIP/JAR/DOCX
    startsWith(buf, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWith(buf, [0x1f, 0x8b]) || // GZIP
    startsWith(buf, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]) || // RAR
    startsWith(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) || // 7z
    startsWith(buf, [0x42, 0x5a, 0x68]) || // bzip2
    startsWith(buf, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]) || // xz
    (buf.length > 262 && buf.subarray(257, 262).toString('ascii') === 'ustar')
}

function isExecutable(buf) {
  return startsWith(buf, [0x4d, 0x5a]) || // PE/MZ
    startsWith(buf, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWith(buf, [0xfe, 0xed, 0xfa, 0xce]) || // Mach-O
    startsWith(buf, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWith(buf, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWith(buf, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWith(buf, [0xca, 0xfe, 0xba, 0xbe]) || // Fat Mach-O / Java class
    startsWith(buf, [0x23, 0x21]) // #! shebang
}

export function inspectContent(buffer, claimedMime = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {ok: false, error: 'empty'}
  }
  if (buffer.includes(EICAR)) {
    return {ok: false, error: 'malware_detected'}
  }
  if (isArchive(buffer)) {
    return {ok: false, error: 'archive_denied'}
  }
  if (isExecutable(buffer)) {
    return {ok: false, error: 'executable_denied'}
  }

  // PDF: strict header, trailer, and reject active/embedded content tokens.
  if (buffer.length >= 16 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    if (!buffer.subarray(Math.max(0, buffer.length - 64)).toString('latin1').trimEnd().endsWith('%%EOF')) {
      return {ok: false, error: 'unsupported_type'}
    }
    if (PDF_ACTIVE_RE.test(buffer.toString('latin1'))) {
      return {ok: false, error: 'active_content_denied'}
    }
    return {ok: true, mime: 'application/pdf'}
  }

  // PNG: signature, IHDR dimension bounds, IEND trailer.
  if (buffer.length >= 33 && startsWith(buffer, PNG_SIG)) {
    if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
      return {ok: false, error: 'unsupported_type'}
    }
    const width = buffer.readUInt32BE(16)
    const height = buffer.readUInt32BE(20)
    if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 32_000_000) {
      return {ok: false, error: 'unsupported_type'}
    }
    if (!buffer.subarray(buffer.length - 12).equals(PNG_IEND)) {
      return {ok: false, error: 'unsupported_type'}
    }
    return {ok: true, mime: 'image/png'}
  }

  // JPEG: SOI + EOI markers.
  if (buffer.length >= 12 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
      buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9) {
    return {ok: true, mime: 'image/jpeg'}
  }

  // UTF-8 plain text / CSV with no NUL, disallowed control bytes, or HTML/SVG/script.
  let text
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(buffer)
  } catch {
    return {ok: false, error: 'unsupported_type'}
  }
  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i]
    if (b === 0 || (b < 32 && b !== 9 && b !== 10 && b !== 13)) {
      return {ok: false, error: 'unsupported_type'}
    }
  }
  const head = text.slice(0, 512)
  if (TEXT_ACTIVE_HEAD_RE.test(head) || TEXT_SCRIPT_RE.test(text)) {
    return {ok: false, error: 'active_content_denied'}
  }
  return {ok: true, mime: claimedMime === 'text/csv' ? 'text/csv' : 'text/plain'}
}

function ensureDir0700(dir) {
  mkdirSync(dir, {recursive: true, mode: 0o700})
  const st = lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('invalid_dir')
  chmodSync(dir, 0o700)
}

function wipeFile(filePath) {
  let st
  try { st = lstatSync(filePath) } catch { return }
  if (st.isFile() && !st.isSymbolicLink() && st.size > 0) {
    let fd
    try {
      fd = openSync(filePath, 'r+')
      const zero = Buffer.alloc(Math.min(64 * 1024, st.size))
      let pos = 0
      while (pos < st.size) {
        const n = Math.min(zero.length, st.size - pos)
        writeSync(fd, zero, 0, n, pos)
        pos += n
      }
      fsyncSync(fd)
    } catch {} finally {
      if (fd !== undefined) try { closeSync(fd) } catch {}
    }
  }
  try { unlinkSync(filePath) } catch {}
}

function hashHex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length !== 64) {
    return false
  }
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

export function createQuarantine(rootDir, {
  now = Date.now,
  maxBytes = DEFAULT_MAX_BYTES,
  ttlMs = DEFAULT_TTL_MS,
  scanner
} = {}) {
  ensureDir0700(rootDir)
  const entries = new Map() // fileId -> metadata

  function removeEntry(fileId) {
    const entry = entries.get(fileId)
    if (!entry) return false
    entries.delete(fileId)
    wipeFile(entry.filePath)
    const jobDir = path.dirname(entry.filePath)
    try {
      if (existsSync(jobDir) && readdirSync(jobDir).length === 0) rmSync(jobDir, {recursive: true, force: true})
    } catch {}
    return true
  }

  async function intake({job, direction = 'download', claimedMime = '', buffer} = {}) {
    if (typeof job !== 'string' || !UUID_RE.test(job)) return fail('schema')
    if (direction !== 'download' && direction !== 'upload') return fail('schema')
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return fail('empty')
    if (buffer.length > maxBytes) return fail('size_limit')

    const inspected = inspectContent(buffer, claimedMime)
    if (!inspected.ok) return fail(inspected.error)

    if (scanner) {
      let verdict
      try {
        verdict = await scanner(Buffer.from(buffer), {mime: inspected.mime, size: buffer.length, direction})
      } catch {
        return fail('scan_unavailable')
      }
      if (!verdict || verdict.clean !== true) {
        return fail('malware_detected')
      }
    }

    const jobDir = path.join(rootDir, job)
    ensureDir0700(jobDir)
    const fileId = randomUUID()
    const filePath = path.join(jobDir, `${fileId}.bin`)
    const sha256 = hashHex(buffer)
    writeFileSync(filePath, buffer, {mode: 0o600, flag: 'wx'})
    const expiresAt = now() + ttlMs
    const scanMode = scanner ? 'external+rules' : 'local-rules-only'
    const record = {fileId, job, direction, mime: inspected.mime, size: buffer.length, sha256, expiresAt, scanMode, filePath}
    entries.set(fileId, record)
    return {fileId, job, direction, mime: record.mime, size: record.size, sha256, expiresAt, scanMode}
  }

  function release({job, fileId, expectedSha256} = {}) {
    const entry = entries.get(fileId)
    if (!entry) return fail('unknown')
    if (entry.job !== job) return fail('wrong_job')
    if (now() >= entry.expiresAt) {
      removeEntry(fileId)
      return fail('expired')
    }
    let data
    try {
      const st = lstatSync(entry.filePath)
      if (!st.isFile() || st.isSymbolicLink()) throw Error('bad_file')
      data = readFileSync(entry.filePath)
    } catch {
      removeEntry(fileId)
      return fail('tampered')
    }
    const actual = hashHex(data)
    if (!safeEqualHex(actual, entry.sha256) || (expectedSha256 !== undefined && !safeEqualHex(actual, expectedSha256))) {
      removeEntry(fileId)
      return fail('tampered')
    }
    return {fileId, job, mime: entry.mime, size: data.length, sha256: entry.sha256, scanMode: entry.scanMode, content: data}
  }

  function purgeJob(job) {
    let purged = 0
    for (const [id, entry] of [...entries.entries()]) {
      if (entry.job === job && removeEntry(id)) purged++
    }
    if (typeof job === 'string' && UUID_RE.test(job)) {
      const jobDir = path.join(rootDir, job)
      if (existsSync(jobDir)) rmSync(jobDir, {recursive: true, force: true})
    }
    return {purged}
  }

  function sweepExpired() {
    let purged = 0
    const ts = now()
    for (const [id, entry] of [...entries.entries()]) {
      if (ts >= entry.expiresAt && removeEntry(id)) purged++
    }
    return {purged}
  }

  function list(job) {
    const rows = []
    for (const entry of entries.values()) {
      if (job !== undefined && entry.job !== job) continue
      rows.push({
        fileId: entry.fileId,
        job: entry.job,
        direction: entry.direction,
        mime: entry.mime,
        size: entry.size,
        sha256: entry.sha256,
        expiresAt: entry.expiresAt,
        scanMode: entry.scanMode
      })
    }
    return rows
  }

  function clear() {
    let purged = 0
    for (const id of [...entries.keys()]) {
      if (removeEntry(id)) purged++
    }
    return {purged}
  }

  return {intake, release, purgeJob, sweepExpired, list, clear}
}
