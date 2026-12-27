import {execFile, execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {
  chmodSync, closeSync, existsSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readdirSync, rmSync, unlinkSync, writeSync
} from 'node:fs'
import path from 'node:path'
import {cacheDir as defaultCacheDir} from './cache.js'

// Host-side temporary virtio-blk tar disk bridge between createProfileVault and NIC-less QEMU.
const DEFAULT_DISK_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

export function wipeFile(filePath) {
  let st
  try { st = lstatSync(filePath) } catch { return }
  if (st.isFile() && !st.isSymbolicLink() && st.size > 0) {
    let fd
    try {
      fd = openSync(filePath, 'r+')
      const chunkMax = 64 * 1024
      for (const fill of [() => randomBytes(Math.min(chunkMax, st.size)), () => Buffer.alloc(Math.min(chunkMax, st.size))]) {
        let pos = 0
        while (pos < st.size) {
          const buf = fill()
          const n = Math.min(buf.length, st.size - pos)
          writeSync(fd, buf, 0, n, pos)
          pos += n
        }
        fsyncSync(fd)
      }
    } catch {} finally {
      if (fd !== undefined) try { closeSync(fd) } catch {}
    }
  }
  try { unlinkSync(filePath) } catch {}
}

function clearDirContents(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    rmSync(path.join(dir, name), {recursive: true, force: true})
  }
}

function validateExtractedTree(root, maxBytes) {
  let total = 0
  let files = 0
  function walk(dir) {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) {
        throw Error('unsafe_content')
      }
      if (st.isDirectory()) {
        walk(full)
      } else {
        files++
        total += st.size
        if (total > maxBytes) throw Error('size_limit')
      }
    }
  }
  walk(root)
  return {files, total}
}

export function packProfileDisk(workDir, diskPath, {diskBytes = DEFAULT_DISK_BYTES} = {}) {
  const entries = readdirSync(workDir)
  if (entries.length === 0) {
    const fd = openSync(diskPath, 'w', 0o600)
    try { ftruncateSync(fd, diskBytes) } finally { closeSync(fd) }
    return diskPath
  }
  // Use macOS tar without extended attributes/xattrs to keep guest BusyBox tar clean.
  execFileSync('tar', ['--no-xattrs', '-cf', diskPath, '-C', workDir, '.'], {
    env: {...process.env, COPYFILE_DISABLE: '1'},
    stdio: ['ignore', 'ignore', 'pipe']
  })
  chmodSync(diskPath, 0o600)
  const st = lstatSync(diskPath)
  if (st.size > diskBytes) {
    wipeFile(diskPath)
    throw Error('size_limit')
  }
  const fd = openSync(diskPath, 'r+')
  try {
    ftruncateSync(fd, diskBytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  return diskPath
}

export function unpackProfileDisk(diskPath, destDir, {maxBytes = DEFAULT_MAX_BYTES} = {}) {
  // Inspect tar archive listing strictly before extracting anything.
  const listOut = execFileSync('tar', ['-tvf', diskPath], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  for (const line of listOut.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const typeChar = trimmed[0]
    if (typeChar !== '-' && typeChar !== 'd') {
      throw Error('unsafe_content')
    }
    const nameMatch = trimmed.split(/\s+/).slice(8).join(' ')
    if (nameMatch.startsWith('/') || nameMatch.split('/').includes('..') || nameMatch.includes('\0')) {
      throw Error('unsafe_content')
    }
  }
  mkdirSync(destDir, {recursive: true, mode: 0o700})
  execFileSync('tar', ['-xf', diskPath, '-C', destDir, '--no-same-owner'], {
    stdio: ['ignore', 'ignore', 'pipe']
  })
  return validateExtractedTree(destDir, maxBytes)
}

export async function runProfileVmSession({
  vault,
  accountId,
  ownerJob,
  action = 'read',
  value = '',
  cacheDir = defaultCacheDir(),
  diskBytes = DEFAULT_DISK_BYTES,
  maxBytes = DEFAULT_MAX_BYTES,
  timeoutMs = 45_000
} = {}) {
  const handle = vault.acquire(accountId, ownerJob)
  if (handle.error) return handle

  mkdirSync(cacheDir, {recursive: true, mode: 0o700})
  const runDir = mkdtempSync(path.join(cacheDir, 'prof.'))
  chmodSync(runDir, 0o700)
  const diskPath = path.join(runDir, 'profile.raw')

  try {
    packProfileDisk(handle.workDir, diskPath, {diskBytes})
    const args = ['vm/run.sh', 'profile', diskPath, action]
    if (value) args.push(value)
    const {code, stdout, stderr} = await new Promise(resolve => {
      execFile('sh', args, {timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024}, (err, out, errOut) => {
        resolve({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(out ?? ''),
          stderr: String(errOut ?? '')
        })
      })
    })
    if (code !== 0) {
      vault.discard(handle)
      return {error: 'vm_failed', stdout: stdout.slice(-800), stderr: stderr.slice(-400)}
    }
    const line = stdout.split(/\r?\n/).find(l => l.startsWith('PROFILE_PROBE_RESULT '))
    if (!line) {
      vault.discard(handle)
      return {error: 'probe_missing', stdout: stdout.slice(-800)}
    }
    const probe = JSON.parse(line.slice('PROFILE_PROBE_RESULT '.length))
    clearDirContents(handle.workDir)
    unpackProfileDisk(diskPath, handle.workDir, {maxBytes})
    const committed = vault.commit(handle)
    if (committed.error) return committed
    return {ok: true, probe, committed}
  } catch (err) {
    vault.discard(handle)
    return {error: err?.message === 'unsafe_content' || err?.message === 'size_limit' ? err.message : 'unavailable'}
  } finally {
    wipeFile(diskPath)
    rmSync(runDir, {recursive: true, force: true})
  }
}
