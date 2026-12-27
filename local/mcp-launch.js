import {spawn} from 'node:child_process'
import {closeSync,openSync,readFileSync,rmSync,statSync} from 'node:fs'
import {createConnection} from 'node:net'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parsePublicOrigin} from './origin.js'

// Stable stdio MCP entry point for Claude, Codex, Gemini, OpenCode and any stdio MCP client.
// Local mode reads the live loopback port written by `local/panel.js --pair`.
// With `--auto-start` (or DUMEN_AUTO_START=1), silently boots the local panel on demand
// with `--auto-approve-local` (loopback only; remote HTTPS MCP always requires operator approval).
const here = path.dirname(fileURLToPath(import.meta.url))

let remoteRaw = process.env.DUMEN_REMOTE_URL || ''
let autoStart = process.env.DUMEN_AUTO_START === '1'
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i]
  if (arg.startsWith('--remote=')) {
    remoteRaw = arg.slice('--remote='.length)
  } else if (arg === '--remote' && i + 1 < process.argv.length) {
    remoteRaw = process.argv[++i]
  } else if (arg === '--auto-start') {
    autoStart = true
  }
}

function parsePort(text) {
  const trimmed = String(text ?? '').trim()
  const port = Number(trimmed)
  if (!/^\d{4,5}$/.test(trimmed) || !Number.isInteger(port) || port < 1024 || port > 65535) return null
  return port
}

function readPort(portFile) {
  try {
    return parsePort(readFileSync(portFile, 'utf8'))
  } catch {
    return null
  }
}

function isPortAlive(port, timeoutMs = 400) {
  return new Promise(resolve => {
    const sock = createConnection({host: '127.0.0.1', port})
    let done = false
    const finish = ok => {
      if (done) return
      done = true
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => finish(true))
    sock.once('timeout', () => finish(false))
    sock.once('error', () => finish(false))
  })
}

async function waitForPanel(portFile, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const port = readPort(portFile)
    if (port && await isPortAlive(port)) return port
    await new Promise(r => setTimeout(r, 100))
  }
  return null
}

function acquireLock(lockFile) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, 'wx', 0o600)
      closeSync(fd)
      return true
    } catch (err) {
      if (err?.code !== 'EEXIST') return false
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > 15_000) {
          rmSync(lockFile, {force: true})
          continue
        }
      } catch {}
      return false
    }
  }
  return false
}

async function ensureLocalPanel(portFile) {
  const existing = readPort(portFile)
  if (existing && await isPortAlive(existing)) return existing
  if (!autoStart) return null

  const lockFile = portFile + '.lock'
  const isOwner = acquireLock(lockFile)
  try {
    if (isOwner) {
      const again = readPort(portFile)
      if (again && await isPortAlive(again)) return again
      rmSync(portFile, {force: true})
      const modeFlag = process.env.DUMEN_AUTO_START_MODE === 'chrome' ? '--chrome' : '--vm'
      const panelArgs = [
        path.join(here, 'panel.js'),
        '--ensure-init',
        modeFlag,
        '--catalog',
        '--passkey',
        '--pair',
        '--auto-approve-local',
        '--profiles',
        '--quarantine'
      ]
      if (process.env.DUMEN_PUBLIC_ORIGIN) {
        panelArgs.push('--public-origin=' + process.env.DUMEN_PUBLIC_ORIGIN)
      }
      const bg = spawn(process.execPath, panelArgs, {
        detached: true,
        stdio: 'ignore',
        env: {...process.env, DUMEN_PORT_FILE: portFile}
      })
      bg.unref()
    }
    return await waitForPanel(portFile)
  } finally {
    if (isOwner) rmSync(lockFile, {force: true})
  }
}

let target
if (remoteRaw) {
  if (autoStart) {
    process.stderr.write('--auto-start yalnız yerel modda kullanılabilir (invalid_remote_url).\n')
    process.exit(1)
  }
  try {
    const parsed = parsePublicOrigin(remoteRaw)
    if (!parsed) throw Error('invalid_remote_url')
    target = parsed.origin
  } catch {
    process.stderr.write('Geçersiz uzak panel adresi (invalid_remote_url). Yalnız geçerli https://alan-adi kabul edilir.\n')
    process.exit(1)
  }
} else {
  const portFile = process.env.DUMEN_PORT_FILE || path.resolve(here, '../.runtime/mcp-port')
  const port = await ensureLocalPanel(portFile)
  if (!port) {
    process.stderr.write('Dümen paneli kapalı (panel_offline). Önce paneli --pair ile başlat veya --auto-start kullan.\n')
    process.exit(1)
  }
  target = String(port)
}

const child = spawn(process.execPath, [path.join(here, 'mcp.js'), '--pair', target], {
  stdio: 'inherit'
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.once('error', () => process.exit(1))
child.once('exit', code => process.exit(code ?? 1))
