import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {installClients} from '../local/setup.js'

test('setup configures all 7 detected clients without overwriting existing settings and validates remote URLs', t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'rudder-setup-'))
  t.after(() => rmSync(home, {recursive: true, force: true}))

  // Reject insecure remote URLs before touching any file.
  assert.throws(() => installClients({homeDir: home, remoteUrl: 'http://bad.example.com'}), /invalid_public_origin/)

  // Seed all 7 client configs with pre-existing user settings.
  const files = {
    claudeCode: path.join(home, '.claude.json'),
    claudeDesktop: path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
    codex: path.join(home, '.codex', 'config.toml'),
    antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    geminiCli: path.join(home, '.gemini', 'settings.json'),
    opencode: path.join(home, '.config', 'opencode', 'opencode.json'),
    cursor: path.join(home, '.cursor', 'mcp.json')
  }
  for (const fp of Object.values(files)) mkdirSync(path.dirname(fp), {recursive: true})
  writeFileSync(files.claudeCode, JSON.stringify({theme: 'dark', mcpServers: {other: {command: 'x'}}}))
  writeFileSync(files.claudeDesktop, JSON.stringify({preferences: {a: 1}}))
  writeFileSync(files.codex, '[mcp_servers.other]\ncommand = "x"\n')
  writeFileSync(files.antigravity, '')
  writeFileSync(files.geminiCli, JSON.stringify({selectedAuthType: 'oauth'}))
  writeFileSync(files.opencode, JSON.stringify({provider: {local: {}}}))
  writeFileSync(files.cursor, JSON.stringify({mcpServers: {foo: {command: 'bar'}}}))

  // Dry-run must not modify files.
  const dry = installClients({homeDir: home, platform: 'darwin', repoDir: '/opt/rudder', nodeBin: '/usr/bin/node', dryRun: true})
  assert.equal(dry.installed.length, 7)
  assert.equal(JSON.parse(readFileSync(files.claudeCode, 'utf8')).mcpServers.dumen, undefined)

  // Real install writes all 7 cleanly and preserves existing keys.
  const res = installClients({homeDir: home, platform: 'darwin', repoDir: '/opt/rudder', nodeBin: '/usr/bin/node', autoStart: true})
  assert.equal(res.mode, 'auto-start')
  assert.equal(res.installed.length, 7)

  const expectedArgs = ['/opt/rudder/local/mcp-launch.js', '--auto-start']
  const cc = JSON.parse(readFileSync(files.claudeCode, 'utf8'))
  assert.equal(cc.theme, 'dark')
  assert.deepEqual(cc.mcpServers.other, {command: 'x'})
  assert.deepEqual(cc.mcpServers.dumen, {command: '/usr/bin/node', args: expectedArgs})

  const cd = JSON.parse(readFileSync(files.claudeDesktop, 'utf8'))
  assert.deepEqual(cd.preferences, {a: 1})
  assert.deepEqual(cd.mcpServers.dumen.args, expectedArgs)

  const oc = JSON.parse(readFileSync(files.opencode, 'utf8'))
  assert.deepEqual(oc.provider, {local: {}})
  assert.deepEqual(oc.mcp.servers.dumen, {type: 'local', command: ['/usr/bin/node', ...expectedArgs]})

  const codex = readFileSync(files.codex, 'utf8')
  assert.ok(codex.includes('[mcp_servers.other]'))
  assert.ok(codex.includes('[mcp_servers.dumen]'))
  assert.ok(codex.includes('--auto-start'))

  // Re-running with --remote updates Codex cleanly in place (no duplicate header).
  const rem = installClients({homeDir: home, platform: 'darwin', repoDir: '/opt/rudder', nodeBin: '/usr/bin/node', remoteUrl: 'https://panel.example.com'})
  assert.equal(rem.mode, 'remote')
  const codex2 = readFileSync(files.codex, 'utf8')
  assert.equal(codex2.match(/\[mcp_servers\.dumen\]/g).length, 1)
  assert.ok(codex2.includes('--remote=https://panel.example.com'))
  assert.equal(codex2.includes('--auto-start'), false)
})
