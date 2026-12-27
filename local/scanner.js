import {spawn} from 'node:child_process'
import {accessSync, constants} from 'node:fs'
import path from 'node:path'

// Optional local antivirus scanner bridge (ClamAV-compatible exit codes: 0 clean, 1 infected, else error).
// Always fails closed when unavailable or errored; designed to plug directly into createQuarantine({scanner}).
function findBinary(name) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const full = path.join(dir, name)
    try {
      accessSync(full, constants.X_OK)
      return full
    } catch {}
  }
  return null
}

export function createLocalScanner({command, args, timeoutMs = 15_000} = {}) {
  let cmd = command ?? null
  let cmdArgs = args
  let engine = command ? path.basename(command) : 'none'
  if (!cmd) {
    const clamd = findBinary('clamdscan')
    const clam = findBinary('clamscan')
    if (clamd) {
      cmd = clamd
      cmdArgs = cmdArgs ?? ['--no-summary', '--stream', '-']
      engine = 'clamdscan'
    } else if (clam) {
      cmd = clam
      cmdArgs = cmdArgs ?? ['--no-summary', '-']
      engine = 'clamscan'
    }
  }
  if (!cmd) {
    return {
      available: false,
      engine: 'none',
      scan: async () => { throw Error('scanner_unavailable') }
    }
  }
  const finalArgs = cmdArgs ?? ['--no-summary', '-']

  async function scan(buffer) {
    if (!Buffer.isBuffer(buffer)) throw Error('invalid_buffer')
    return new Promise((resolve, reject) => {
      let settled = false
      const child = spawn(cmd, finalArgs, {stdio: ['pipe', 'ignore', 'ignore']})
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill('SIGKILL')
        reject(Error('scanner_timeout'))
      }, timeoutMs)
      child.once('error', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(Error('scanner_error'))
      })
      child.once('close', code => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (code === 0) return resolve({clean: true, engine})
        if (code === 1) return resolve({clean: false, reason: 'infected', engine})
        reject(Error('scanner_failed'))
      })
      child.stdin.on('error', () => {})
      child.stdin.end(buffer)
    })
  }

  return {available: true, engine, scan}
}
