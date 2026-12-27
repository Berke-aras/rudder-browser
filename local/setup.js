import {chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {parsePublicOrigin} from './origin.js'

// One-command zero-secret MCP installer for installed AI clients.
// Uses only Node.js built-ins and touches only clients that already exist on this machine.
function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath)
  mkdirSync(dir, {recursive: true})
  const tmp = path.join(dir, `.rudder-tmp-${process.pid}-${Date.now()}`)
  const mode = existsSync(filePath) ? (statSync(filePath).mode & 0o777) : 0o600
  writeFileSync(tmp, content, 'utf8')
  chmodSync(tmp, mode)
  renameSync(tmp, filePath)
}

function readJson(filePath) {
  if (!existsSync(filePath)) return {}
  const raw = readFileSync(filePath, 'utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

function upsertJsonServer(filePath, keyPath, value, dryRun) {
  const data = readJson(filePath)
  let cur = data
  for (let i = 0; i < keyPath.length - 1; i++) {
    const k = keyPath[i]
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {}
    cur = cur[k]
  }
  cur[keyPath[keyPath.length - 1]] = value
  if (!dryRun) atomicWrite(filePath, JSON.stringify(data, null, 2) + '\n')
}

function upsertCodexToml(filePath, nodeBin, args, dryRun) {
  const raw = existsSync(filePath) ? readFileSync(filePath, 'utf8') : ''
  const block = `[mcp_servers.dumen]\ncommand = ${JSON.stringify(nodeBin)}\nargs = [${args.map(a => JSON.stringify(a)).join(', ')}]\n`
  const sectionRe = /(?:^|\n)\[mcp_servers\.dumen\][\s\S]*?(?=\n\[|\s*$)/
  let next
  if (sectionRe.test(raw)) {
    next = raw.replace(sectionRe, m => (m.startsWith('\n') ? '\n' : '') + block.trimEnd())
    if (!next.endsWith('\n')) next += '\n'
  } else {
    next = raw.replace(/\s*$/, '') + (raw.trim() ? '\n\n' : '') + block
  }
  if (!dryRun) atomicWrite(filePath, next)
}

export function clientTargets(homeDir = os.homedir(), platform = process.platform) {
  const claudeDesktopPath = platform === 'darwin'
    ? path.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json')
  return [
    {id: 'claude-code', name: 'Claude Code', file: path.join(homeDir, '.claude.json'), kind: 'json', keyPath: ['mcpServers', 'dumen']},
    {id: 'claude-desktop', name: 'Claude Desktop', file: claudeDesktopPath, kind: 'json', keyPath: ['mcpServers', 'dumen']},
    {id: 'codex', name: 'Codex', file: path.join(homeDir, '.codex', 'config.toml'), kind: 'toml'},
    {id: 'antigravity', name: 'Antigravity', file: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), kind: 'json', keyPath: ['mcpServers', 'dumen']},
    {id: 'gemini-cli', name: 'Gemini CLI', file: path.join(homeDir, '.gemini', 'settings.json'), kind: 'json', keyPath: ['mcpServers', 'dumen']},
    {id: 'opencode', name: 'OpenCode', file: path.join(homeDir, '.config', 'opencode', 'opencode.json'), kind: 'opencode'},
    {id: 'cursor', name: 'Cursor', file: path.join(homeDir, '.cursor', 'mcp.json'), kind: 'json', keyPath: ['mcpServers', 'dumen']}
  ]
}

export function installClients({
  homeDir = os.homedir(),
  platform = process.platform,
  repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  nodeBin = process.execPath,
  autoStart = true,
  remoteUrl = null,
  dryRun = false
} = {}) {
  const launcher = path.join(repoDir, 'local', 'mcp-launch.js')
  const args = [launcher]
  let useAutoStart = !!autoStart
  let remote = null
  if (remoteUrl !== null && remoteUrl !== undefined && remoteUrl !== '') {
    const parsed = parsePublicOrigin(remoteUrl)
    if (!parsed) throw Error('invalid_public_origin')
    remote = parsed.origin
    useAutoStart = false
    args.push('--remote=' + remote)
  } else if (useAutoStart) {
    args.push('--auto-start')
  }

  const installed = []
  const skipped = []
  for (const target of clientTargets(homeDir, platform)) {
    const present = existsSync(target.file) || (target.id !== 'claude-code' && existsSync(path.dirname(target.file)))
    if (!present) {
      skipped.push({id: target.id, name: target.name, reason: 'not_installed'})
      continue
    }
    if (target.kind === 'json') {
      upsertJsonServer(target.file, target.keyPath, {command: nodeBin, args: [...args]}, dryRun)
    } else if (target.kind === 'opencode') {
      upsertJsonServer(target.file, ['mcp', 'servers', 'dumen'], {type: 'local', command: [nodeBin, ...args]}, dryRun)
    } else if (target.kind === 'toml') {
      upsertCodexToml(target.file, nodeBin, args, dryRun)
    }
    installed.push({id: target.id, name: target.name, file: target.file})
  }
  return {launcher, mode: remote ? 'remote' : (useAutoStart ? 'auto-start' : 'manual'), remote, dryRun, installed, skipped}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log([
      'Rudder (Dümen) · One-command MCP setup / Tek komutlu MCP kurulumu',
      'Usage: node local/setup.js [--manual] [--remote=https://panel.example.com] [--dry-run]',
      '  (default)  Local mode with --auto-start (AI boots the panel on demand)',
      '  --manual   Local mode without --auto-start (requires starting panel manually)',
      '  --remote=  Remote HTTPS panel URL (requires operator approval on server)',
      '  --dry-run  Preview detected clients without modifying any files'
    ].join('\n'))
    process.exit(0)
  }
  let remoteUrl = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--remote=')) remoteUrl = argv[i].slice('--remote='.length)
    else if (argv[i] === '--remote' && i + 1 < argv.length) remoteUrl = argv[++i]
  }
  const result = installClients({
    autoStart: !argv.includes('--manual'),
    remoteUrl,
    dryRun: argv.includes('--dry-run')
  })
  const label = result.dryRun ? 'Preview (dry-run)' : 'Configured'
  console.log(`Rudder (Dümen) · ${label} · mode=${result.mode}`)
  for (const row of result.installed) console.log(`  [OK] ${row.name} -> ${row.file}`)
  if (!result.installed.length) console.log('  (No supported AI client config directories detected.)')
  if (result.skipped.length) console.log('  Skipped (not installed): ' + result.skipped.map(s => s.name).join(', '))
  console.log('\nRestart your AI clients once so they load the `dumen` MCP tool.')
  console.log('İstemcilerin `dumen` aracını görmesi için açık olan YZ uygulamalarını bir kez yeniden başlat.')
}
