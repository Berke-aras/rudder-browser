import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync, lstatSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// K15 service boundary check and macOS Seatbelt sandbox profile builder.
const SENSITIVE_EXT = new Set(['.db', '.db-wal', '.db-shm', '.key', '.enc', '.sock'])
const BAD_PATH_CHAR = /[\0\r\n"\\]/
const SAFE_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR']

export function canonicalPath(p) {
  if (typeof p !== 'string' || !p.trim() || BAD_PATH_CHAR.test(p)) {
    throw Error('invalid_path')
  }
  const abs = path.resolve(p)
  let cur = abs
  const suffix = []
  while (true) {
    if (existsSync(cur)) {
      const real = realpathSync(cur)
      const joined = suffix.length ? path.join(real, ...suffix.reverse()) : real
      if (BAD_PATH_CHAR.test(joined)) throw Error('invalid_path')
      return joined
    }
    const parent = path.dirname(cur)
    if (parent === cur) throw Error('invalid_path')
    suffix.push(path.basename(cur))
    cur = parent
  }
}

function checkDirModes(dir, label, issues, depth = 0) {
  if (depth > 8) return
  let st
  try { st = lstatSync(dir) } catch {
    issues.push(`missing_dir:${label}`)
    return
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    issues.push(`unsafe_dir:${label}`)
    return
  }
  if ((st.mode & 0o077) !== 0) {
    issues.push(`loose_dir_mode:${label}`)
  }
  let entries
  try { entries = readdirSync(dir) } catch {
    issues.push(`unreadable_dir:${label}`)
    return
  }
  for (const name of entries) {
    const full = path.join(dir, name)
    let est
    try { est = lstatSync(full) } catch { continue }
    const rel = `${label}/${name}`
    if (est.isSymbolicLink()) {
      issues.push(`symlink_in_service:${rel}`)
      continue
    }
    if (est.isDirectory()) {
      checkDirModes(full, rel, issues, depth + 1)
      continue
    }
    const lower = name.toLowerCase()
    const isSensitive = [...SENSITIVE_EXT].some(ext => lower.endsWith(ext))
    if (isSensitive && (est.mode & 0o077) !== 0) {
      issues.push(`loose_file_mode:${rel}`)
    }
  }
}

export function preflightIsolation({
  serviceRoot,
  keyDir,
  agentUid = process.getuid?.(),
  serviceUid = process.getuid?.(),
  requireSeparateUid = true
} = {}) {
  const issues = []
  if (typeof serviceRoot !== 'string' || !serviceRoot.trim()) {
    issues.push('missing_service_root')
  } else {
    checkDirModes(serviceRoot, 'serviceRoot', issues)
  }
  if (keyDir && path.resolve(keyDir) !== path.resolve(serviceRoot ?? '')) {
    checkDirModes(keyDir, 'keyDir', issues)
  }
  const sameUid = agentUid === serviceUid
  if (requireSeparateUid && sameUid) {
    issues.push('shared_uid')
  }
  return {
    pilotAllowed: issues.length === 0,
    sameUid,
    agentUid,
    serviceUid,
    issues
  }
}

export function buildAgentSandboxProfile({
  serviceRoot,
  keyDir,
  extraDenyPaths = [],
  allowLoopbackPort = null,
  allowAllLoopback = false
} = {}) {
  if (allowLoopbackPort !== null && (!Number.isInteger(allowLoopbackPort) || allowLoopbackPort < 1 || allowLoopbackPort > 65535)) {
    throw Error('invalid_port')
  }
  const denySet = new Set()
  const addDeny = p => {
    if (p) denySet.add(canonicalPath(p))
  }
  addDeny(serviceRoot)
  addDeny(keyDir)
  for (const p of extraDenyPaths) addDeny(p)
  const home = process.env.HOME
  if (home && !BAD_PATH_CHAR.test(home)) {
    for (const rel of [
      'Library/Keychains',
      'Library/Application Support/Google/Chrome',
      '.ssh',
      '.aws',
      '.gnupg'
    ]) {
      const target = path.join(home, rel)
      if (existsSync(target)) addDeny(target)
    }
  }

  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network-inbound)',
    '(deny network-outbound (remote ip))'
  ]
  if (serviceRoot) {
    const svc = canonicalPath(serviceRoot)
    lines.push(`(deny network-outbound (local unix-socket (subpath "${svc}")))`)
    lines.push(`(deny network-outbound (remote unix-socket (subpath "${svc}")))`)
  }
  if (allowAllLoopback) {
    lines.push('(allow network-outbound (remote ip "localhost:*"))')
  } else if (allowLoopbackPort !== null) {
    lines.push(`(allow network-outbound (remote ip "localhost:${allowLoopbackPort}"))`)
  }
  for (const target of [...denySet].sort()) {
    lines.push(`(deny file-read* file-write* (subpath "${target}"))`)
    lines.push(`(deny file-read-metadata (literal "${target}"))`)
  }
  return lines.join('\n') + '\n'
}

export function runSandboxedAgent(command, args = [], {
  profile,
  cwd,
  env = {},
  timeoutMs = 10000
} = {}) {
  if (typeof profile !== 'string' || !profile.startsWith('(version 1)')) {
    return Promise.reject(Error('invalid_profile'))
  }
  if (process.platform !== 'darwin') {
    return Promise.resolve({
      code: 1,
      stdout: '',
      stderr: 'sandbox_unsupported_platform',
      killed: false
    })
  }
  const sbPath = path.join(os.tmpdir(), `dumen-sb-${randomUUID()}.sb`)
  writeFileSync(sbPath, profile, {mode: 0o600})
  const childEnv = {}
  for (const key of SAFE_ENV_KEYS) {
    if (process.env[key] !== undefined) childEnv[key] = process.env[key]
  }
  Object.assign(childEnv, env)
  return new Promise(resolve => {
    execFile('/usr/bin/sandbox-exec', ['-f', sbPath, command, ...args], {
      cwd,
      env: childEnv,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      try { rmSync(sbPath, {force: true}) } catch {}
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        killed: !!error?.killed
      })
    })
  })
}
