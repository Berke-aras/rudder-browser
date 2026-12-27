import {execFileSync} from 'node:child_process'
import {accessSync, constants, existsSync} from 'node:fs'
import os from 'node:os'
import {cacheDir} from '../local/cache.js'
import {preflightIsolation} from '../local/isolation.js'

// Read-only platform, virtualization, isolation, and optional Tailscale audit. Never modifies system state.
function run(cmd, args) {
  try {
    return execFileSync(cmd, args, {encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']})
  } catch (err) {
    return String(err.stdout ?? '') + String(err.stderr ?? '')
  }
}

function hasCommand(cmd) {
  try {
    execFileSync('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'sh', cmd], {stdio: 'ignore'})
    return true
  } catch {
    return false
  }
}

const platform = os.platform()
const arch = os.arch()
const hasQemu = hasCommand('qemu-system-aarch64')
let vmAccel = 'unavailable'
if (hasQemu) {
  if (platform === 'darwin' && arch === 'arm64') {
    vmAccel = 'hvf'
  } else if (platform === 'linux' && arch === 'arm64') {
    try {
      accessSync('/dev/kvm', constants.R_OK | constants.W_OK)
      vmAccel = 'kvm'
    } catch {
      vmAccel = 'tcg'
    }
  } else {
    vmAccel = 'tcg'
  }
}

let tailnetHost = null
let iosDevices = []
const busyPortSet = new Set()
if (hasCommand('tailscale')) {
  try {
    const data = JSON.parse(run('tailscale', ['status', '--json']))
    tailnetHost = data.Self?.DNSName ? data.Self.DNSName.replace(/\.$/, '') : null
    for (const peer of Object.values(data.Peer ?? {})) {
      if (String(peer.OS ?? '').toLowerCase() === 'ios') {
        iosDevices.push({
          hostName: peer.HostName,
          dnsName: peer.DNSName ? peer.DNSName.replace(/\.$/, '') : null,
          online: !!peer.Online
        })
      }
    }
  } catch {
    // Tailscale present but not logged in or stopped.
  }
  const serveRaw = run('tailscale', ['serve', 'status'])
  for (const m of serveRaw.matchAll(/:(\d{2,5})\b/g)) {
    const p = Number(m[1])
    if (p >= 1 && p <= 65535) busyPortSet.add(p)
  }
  if (/^https:\/\/[^\s/:]+(?:\s|$)/m.test(serveRaw)) busyPortSet.add(443)
}

const busyPorts = [...busyPortSet].sort((a, b) => a - b)
let suggestedPort = 4450
while (busyPortSet.has(suggestedPort) && suggestedPort < 4550) suggestedPort++

const serviceRoot = existsSync('.runtime') ? '.runtime' : null
const isolation = serviceRoot ? preflightIsolation({serviceRoot}) : {
  pilotAllowed: false,
  sameUid: true,
  agentUid: process.getuid?.(),
  serviceUid: process.getuid?.(),
  issues: ['missing_runtime_dir', 'shared_uid']
}

const exampleOrigin = tailnetHost ? `https://${tailnetHost}:${suggestedPort}` : 'https://panel.example.com'
const report = {
  readOnly: true,
  platform,
  arch,
  nodeVersion: process.version,
  cacheDir: cacheDir(),
  vm: {qemu: hasQemu, accel: vmAccel},
  tailnetHost,
  iosDevices,
  busyPorts,
  suggestedPort,
  publicOrigin: tailnetHost ? exampleOrigin : null,
  isolation,
  commands: {
    startPanel: `node local/panel.js --init --vm --passkey --pair --profiles --quarantine --port=${suggestedPort} --public-origin=${exampleOrigin}`,
    startRemoteMcp: `node local/panel.js --init --vm --passkey --pair --remote-mcp --profiles --quarantine --port=${suggestedPort} --public-origin=${exampleOrigin}`,
    ...(tailnetHost ? {
      enableTailscaleServe: `tailscale serve --bg --https=${suggestedPort} http://127.0.0.1:${suggestedPort}`,
      disableTailscaleServe: `tailscale serve --https=${suggestedPort} off`
    } : {})
  }
}

console.log(JSON.stringify(report, null, 2))
