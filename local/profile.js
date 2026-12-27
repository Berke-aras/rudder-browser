import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto'
import {
  chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync
} from 'node:fs'
import path from 'node:path'
import {gunzipSync, gzipSync} from 'node:zlib'

// Encrypted per-account browser profile vault using only Node.js stdlib.
// Blobs are AES-256-GCM sealed with a per-account 32-byte key stored separately.
export const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/
const MAGIC = Buffer.from('DUMNPROF', 'ascii')
const VERSION = 1
const IV_LEN = 12
const TAG_LEN = 16
const HEADER_LEN = MAGIC.length + 1 + IV_LEN + TAG_LEN
const KEY_LEN = 32
const fail = error => ({error})

const aadFor = accountId => Buffer.from(`dumen-profile-v1\0${accountId}`, 'utf8')

function ensureDir0700(dir) {
  mkdirSync(dir, {recursive: true, mode: 0o700})
  const st = lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('invalid_dir')
  chmodSync(dir, 0o700)
}

function writeAtomic0600(target, data) {
  const tmp = `${target}.${randomUUID()}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, target)
}

function overwriteAndUnlink(filePath) {
  let st
  try { st = lstatSync(filePath) } catch { return }
  if (st.isSymbolicLink() || !st.isFile()) {
    try { unlinkSync(filePath) } catch {}
    return
  }
  const size = st.size
  if (size > 0) {
    let fd
    try {
      fd = openSync(filePath, 'r+')
      const chunkMax = 64 * 1024
      for (const fill of [() => randomBytes(Math.min(chunkMax, size)), () => Buffer.alloc(Math.min(chunkMax, size))]) {
        let pos = 0
        while (pos < size) {
          const buf = fill()
          const n = Math.min(buf.length, size - pos)
          writeSync(fd, buf, 0, n, pos)
          pos += n
        }
        fsyncSync(fd)
      }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  unlinkSync(filePath)
}

function secureWipeDir(dir) {
  let entries
  try { entries = readdirSync(dir, {withFileTypes: true}) } catch { return }
  for (const ent of entries) {
    const full = path.join(dir, ent.name)
    let st
    try { st = lstatSync(full) } catch { continue }
    if (st.isSymbolicLink()) {
      try { unlinkSync(full) } catch {}
    } else if (st.isDirectory()) {
      secureWipeDir(full)
    } else if (st.isFile()) {
      if (st.size > 0) {
        let fd
        try {
          fd = openSync(full, 'r+')
          const zero = Buffer.alloc(Math.min(64 * 1024, st.size))
          let pos = 0
          while (pos < st.size) {
            const n = Math.min(zero.length, st.size - pos)
            writeSync(fd, zero, 0, n, pos)
            pos += n
          }
        } catch {} finally {
          if (fd !== undefined) try { closeSync(fd) } catch {}
        }
      }
      try { unlinkSync(full) } catch {}
    }
  }
  try { rmSync(dir, {recursive: true, force: true}) } catch {}
}

function isSafeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 512) return false
  if (rel.includes('\0') || rel.includes('\\') || path.posix.isAbsolute(rel)) return false
  const parts = rel.split('/')
  return parts.every(p => p.length > 0 && p !== '.' && p !== '..')
}

function ensureSafeBrowserPrefs(workDir) {
  const defaultDir = path.join(workDir, 'Default')
  mkdirSync(defaultDir, {recursive: true, mode: 0o700})
  const prefsPath = path.join(defaultDir, 'Preferences')
  let prefs = {}
  try {
    const st = lstatSync(prefsPath)
    if (st.isFile() && !st.isSymbolicLink()) {
      const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) prefs = parsed
    }
  } catch {
    prefs = {}
  }
  prefs.credentials_enable_service = false
  prefs.credentials_enable_autosignin = false
  prefs.profile = (prefs.profile && typeof prefs.profile === 'object' && !Array.isArray(prefs.profile)) ? prefs.profile : {}
  prefs.profile.password_manager_enabled = false
  prefs.sync = (prefs.sync && typeof prefs.sync === 'object' && !Array.isArray(prefs.sync)) ? prefs.sync : {}
  prefs.sync.requested = false
  prefs.autofill = (prefs.autofill && typeof prefs.autofill === 'object' && !Array.isArray(prefs.autofill)) ? prefs.autofill : {}
  prefs.autofill.profile_enabled = false
  prefs.autofill.credit_card_enabled = false
  writeAtomic0600(prefsPath, Buffer.from(JSON.stringify(prefs), 'utf8'))
}

function collectFiles(root, maxBytes, maxFiles) {
  const files = []
  let totalBytes = 0
  function walk(dir, prefix) {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      const st = lstatSync(full)
      if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) {
        throw {code: 'unsafe_content'}
      }
      if (st.isDirectory()) {
        walk(full, rel)
      } else {
        if (!isSafeRelPath(rel)) throw {code: 'unsafe_content'}
        files.push({full, rel, mode: st.mode & 0o700 || 0o600, size: st.size})
        totalBytes += st.size
        if (files.length > maxFiles || totalBytes > maxBytes) throw {code: 'size_limit'}
      }
    }
  }
  walk(root, '')
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  return {
    totalBytes,
    records: files.map(f => ({
      path: f.rel,
      mode: f.mode,
      data: readFileSync(f.full).toString('base64')
    }))
  }
}

export function createProfileVault(rootDir, {
  keyDir,
  now = Date.now,
  maxBytes = 8 * 1024 * 1024,
  maxFiles = 256
} = {}) {
  const blobsDir = path.join(rootDir, 'blobs')
  const workRoot = path.join(rootDir, 'active')
  const keysDir = keyDir ?? path.join(rootDir, 'keys')
  ensureDir0700(rootDir)
  ensureDir0700(blobsDir)
  ensureDir0700(workRoot)
  ensureDir0700(keysDir)

  const active = new Map() // accountId -> { accountId, ownerJob, token, workDir, existed }
  let halted = false

  const blobPath = accountId => path.join(blobsDir, `${accountId}.enc`)
  const keyPath = accountId => path.join(keysDir, `${accountId}.key`)

  function readKey(accountId) {
    const file = keyPath(accountId)
    const st = lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size !== KEY_LEN) throw Error('bad_key')
    return readFileSync(file)
  }

  function decryptBlob(accountId) {
    const blobFile = blobPath(accountId)
    const st = lstatSync(blobFile)
    if (!st.isFile() || st.isSymbolicLink() || st.size < HEADER_LEN) throw Error('bad_blob')
    const raw = readFileSync(blobFile)
    if (!raw.subarray(0, MAGIC.length).equals(MAGIC) || raw[MAGIC.length] !== VERSION) {
      throw Error('bad_header')
    }
    const iv = raw.subarray(MAGIC.length + 1, MAGIC.length + 1 + IV_LEN)
    const tag = raw.subarray(MAGIC.length + 1 + IV_LEN, HEADER_LEN)
    const ciphertext = raw.subarray(HEADER_LEN)
    const key = readKey(accountId)
    let plaintext
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aadFor(accountId))
      decipher.setAuthTag(tag)
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    } finally {
      key.fill(0)
    }
    const json = gunzipSync(plaintext, {maxOutputLength: Math.max(maxBytes * 2, 1024 * 1024)}).toString('utf8')
    const payload = JSON.parse(json)
    if (!payload || payload.v !== VERSION || payload.accountId !== accountId || !Array.isArray(payload.files)) {
      throw Error('bad_payload')
    }
    if (payload.files.length > maxFiles) throw Error('too_many_files')
    let total = 0
    for (const entry of payload.files) {
      if (!entry || !isSafeRelPath(entry.path) || typeof entry.data !== 'string') throw Error('bad_entry')
      const buf = Buffer.from(entry.data, 'base64')
      total += buf.length
      if (total > maxBytes) throw Error('too_large')
    }
    return payload
  }

  function encryptBlob(accountId, payload) {
    const kFile = keyPath(accountId)
    let key
    if (existsSync(kFile)) {
      key = readKey(accountId)
    } else {
      key = randomBytes(KEY_LEN)
      writeAtomic0600(kFile, key)
    }
    const iv = randomBytes(IV_LEN)
    const compressed = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'))
    let sealed
    try {
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(aadFor(accountId))
      const ct = Buffer.concat([cipher.update(compressed), cipher.final()])
      const tag = cipher.getAuthTag()
      sealed = Buffer.concat([MAGIC, Buffer.from([VERSION]), iv, tag, ct])
    } finally {
      key.fill(0)
    }
    writeAtomic0600(blobPath(accountId), sealed)
    return sealed.length
  }

  function isLiveHandle(handle) {
    if (!handle || typeof handle !== 'object') return null
    const entry = active.get(handle.accountId)
    if (!entry || entry.token !== handle.token) return null
    return entry
  }

  function releaseEntry(entry) {
    active.delete(entry.accountId)
    secureWipeDir(entry.workDir)
  }

  function acquire(accountId, ownerJob) {
    if (halted) return fail('stopped')
    if (typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) return fail('invalid_account')
    if (typeof ownerJob !== 'string' || !ownerJob.trim()) return fail('schema')
    if (active.has(accountId)) return fail('busy')

    const hasBlob = existsSync(blobPath(accountId))
    const hasKey = existsSync(keyPath(accountId))
    if (hasBlob !== hasKey) return fail('tampered')

    const workDir = mkdtempSync(path.join(workRoot, `${accountId}-`))
    chmodSync(workDir, 0o700)
    try {
      if (hasBlob) {
        const payload = decryptBlob(accountId)
        for (const entry of payload.files) {
          const dest = path.resolve(workDir, entry.path)
          if (!dest.startsWith(workDir + path.sep)) throw Error('escape')
          ensureDir0700(path.dirname(dest))
          writeAtomic0600(dest, Buffer.from(entry.data, 'base64'))
        }
      }
      ensureSafeBrowserPrefs(workDir)
    } catch {
      secureWipeDir(workDir)
      return fail('tampered')
    }

    const token = randomUUID()
    const entry = {accountId, ownerJob, token, workDir, existed: hasBlob}
    active.set(accountId, entry)
    return {...entry}
  }

  function commit(handle) {
    const entry = isLiveHandle(handle)
    if (!entry) return fail('denied')
    try {
      // Validate no symlinks/special files were introduced before rewriting prefs.
      const before = collectFiles(entry.workDir, maxBytes, maxFiles)
      void before
      ensureSafeBrowserPrefs(entry.workDir)
      const collected = collectFiles(entry.workDir, maxBytes, maxFiles)
      const updatedAt = now()
      const sizeBytes = encryptBlob(entry.accountId, {
        v: VERSION,
        accountId: entry.accountId,
        updatedAt,
        files: collected.records
      })
      releaseEntry(entry)
      return {ok: true, accountId: entry.accountId, sizeBytes, files: collected.records.length, updatedAt}
    } catch (err) {
      releaseEntry(entry)
      return fail(err?.code === 'unsafe_content' || err?.code === 'size_limit' ? err.code : 'unavailable')
    }
  }

  function discard(handle) {
    const entry = isLiveHandle(handle)
    if (!entry) return fail('denied')
    releaseEntry(entry)
    return {ok: true}
  }

  function forget(accountId, {force = false} = {}) {
    if (typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) return fail('invalid_account')
    const entry = active.get(accountId)
    if (entry) {
      if (!force) return fail('busy')
      releaseEntry(entry)
    }
    overwriteAndUnlink(blobPath(accountId))
    overwriteAndUnlink(keyPath(accountId))
    return {forgotten: true, accountId}
  }

  function list() {
    const rows = []
    for (const name of readdirSync(blobsDir)) {
      if (!name.endsWith('.enc')) continue
      const accountId = name.slice(0, -4)
      if (!ACCOUNT_ID_RE.test(accountId)) continue
      const file = blobPath(accountId)
      const st = lstatSync(file)
      if (!st.isFile() || st.isSymbolicLink()) continue
      rows.push({
        accountId,
        sizeBytes: st.size,
        updatedAt: Math.floor(st.mtimeMs),
        active: active.has(accountId)
      })
    }
    rows.sort((a, b) => a.accountId.localeCompare(b.accountId))
    return rows
  }

  function halt() {
    halted = true
    for (const entry of [...active.values()]) releaseEntry(entry)
    return {halted: true}
  }

  function resume() {
    halted = false
    return {halted: false}
  }

  function close() {
    return halt()
  }

  return {acquire, commit, discard, forget, list, halt, resume, close, dirs: {rootDir, blobsDir, workRoot, keysDir}}
}
