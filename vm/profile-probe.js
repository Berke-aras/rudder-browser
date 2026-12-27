import {spawn} from 'node:child_process'
import {openSync, closeSync, readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import path from 'node:path'

// Runs inside NIC-less ARM64 QEMU as unprivileged `demo` user.
const profileDir = process.env.DUMEN_PROFILE_DIR || '/home/demo/profile'
const action = process.env.DUMEN_PROFILE_ACTION || 'read'
const value = process.env.DUMEN_PROFILE_VAL || ''
const vdb = process.env.DUMEN_VDB || '/dev/vdb'

function checkVdbDenied() {
  try {
    const fd = openSync(vdb, 'r')
    closeSync(fd)
    return false
  } catch (err) {
    return err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'ENOENT'
  }
}

async function waitForCdp(port, deadlineMs = 10_000) {
  const end = Date.now() + deadlineMs
  while (Date.now() < end) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const list = await res.json()
        const target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
        if (target) return target.webSocketDebuggerUrl
      }
    } catch {}
    await new Promise(r => setTimeout(r, 150))
  }
  throw Error('cdp_timeout')
}

async function evalInPage(wsUrl, expression) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, {once: true})
    ws.addEventListener('error', reject, {once: true})
  })
  try {
    const id = 1
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('eval_timeout')), 5000)
      ws.addEventListener('message', ev => {
        const msg = JSON.parse(String(ev.data))
        if (msg.id === id) {
          clearTimeout(timer)
          resolve(msg)
        }
      })
      ws.send(JSON.stringify({id, method: 'Runtime.evaluate', params: {expression, returnByValue: true}}))
    })
    return reply.result?.result?.value
  } finally {
    ws.close()
  }
}

const server = createServer((req, res) => {
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
  res.end('<!doctype html><title>DUMEN PROFILE</title><body>ok</body>')
})
await new Promise(r => server.listen(41888, '127.0.0.1', r))

const cdpPort = 9222
const chrome = spawn('chromium', [
  '--no-first-run',
  '--disable-background-networking',
  '--disable-gpu',
  `--user-data-dir=${profileDir}`,
  `--remote-debugging-port=${cdpPort}`,
  'http://127.0.0.1:41888/'
], {stdio: ['ignore', 'ignore', 'pipe']})
let chromeErr = ''
chrome.stderr.on('data', c => { if (chromeErr.length < 2000) chromeErr += c.toString() })

try {
  const wsUrl = await waitForCdp(cdpPort)
  await new Promise(r => setTimeout(r, 300))
  let stored = null
  if (action === 'write') {
    const safeVal = JSON.stringify(value)
    stored = await evalInPage(wsUrl, `localStorage.setItem('dumen_session', ${safeVal}); localStorage.getItem('dumen_session')`)
    if (stored !== value) throw Error('write_mismatch')
    // Give LevelDB a moment to commit before clean shutdown.
    await new Promise(r => setTimeout(r, 500))
  } else {
    stored = await evalInPage(wsUrl, `localStorage.getItem('dumen_session')`)
  }
  const exited = new Promise(resolve => chrome.once('exit', resolve))
  chrome.kill('SIGTERM')
  await Promise.race([exited, new Promise(r => setTimeout(() => { chrome.kill('SIGKILL'); r() }, 5000))])

  let prefs = {}
  try {
    prefs = JSON.parse(readFileSync(path.join(profileDir, 'Default', 'Preferences'), 'utf8'))
  } catch {}

  const report = {
    action,
    stored,
    vdbDenied: checkVdbDenied(),
    passwordManagerEnabled: prefs.profile?.password_manager_enabled ?? null,
    syncRequested: prefs.sync?.requested ?? null
  }
  console.log('PROFILE_PROBE_RESULT ' + JSON.stringify(report))
} catch (err) {
  chrome.kill('SIGKILL')
  console.error('PROFILE_PROBE_ERR', err.message, chromeErr.slice(-400))
  process.exitCode = 1
} finally {
  server.close()
}
