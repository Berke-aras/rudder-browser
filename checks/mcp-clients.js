import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync,execFileSync} from 'node:child_process'
import {existsSync, lstatSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Client} from './sdk/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'
import {StdioClientTransport} from './sdk/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {readPublic} from '../local/public-driver.js'
import {clientConfigs} from '../local/mcp-clients.js'

test('K08 mcp-launch fails closed when offline, connects official SDK when live, and cleans portFile', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-mcpl-'))
  const portFile = path.join(dir, 'mcp-port')
  t.after(() => rmSync(dir, {recursive: true, force: true}))

  // 1. Fail-closed when port file is missing (never auto-starts a panel).
  const offline = spawnSync(process.execPath, ['local/mcp-launch.js'], {
    env: {...process.env, DUMEN_PORT_FILE: portFile},
    encoding: 'utf8'
  })
  assert.equal(offline.status, 1)
  assert.ok(offline.stderr.includes('panel_offline'))

  // 2. Client config generator emits zero-secret configs pointing to mcp-launch.js (local & remote).
  const cfg = clientConfigs(process.cwd())
  assert.ok(cfg.codexToml.includes('mcp-launch.js'))
  assert.ok(cfg.claudeJson.mcpServers.dumen.args[0].endsWith('mcp-launch.js'))
  assert.ok(cfg.geminiJson.mcpServers.dumen.args[0].endsWith('mcp-launch.js'))

  const remoteCfg = clientConfigs(process.cwd(), {remoteUrl: 'https://panel.example.com:4450'})
  assert.equal(remoteCfg.remote, 'https://panel.example.com:4450')
  assert.ok(remoteCfg.codexToml.includes('--remote=https://panel.example.com:4450'))
  assert.equal(remoteCfg.claudeJson.mcpServers.dumen.args[1], '--remote=https://panel.example.com:4450')
  assert.throws(() => clientConfigs(process.cwd(), {remoteUrl: 'http://panel.example.com'}), /invalid_public_origin/)

  const badRemote = spawnSync(process.execPath, ['local/mcp-launch.js', '--remote=http://bad.example.com'], {
    encoding: 'utf8'
  })
  assert.equal(badRemote.status, 1)
  assert.ok(badRemote.stderr.includes('invalid_remote_url'))

  // 3. Start panel with pair:true + portFile, connect official MCP SDK through mcp-launch.js.
  const q = createQueue(path.join(dir, 'q.db'), () => true)
  const {server, keys} = panel(q, undefined, Date.now, false, false, undefined, readPublic, true, {portFile})
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const origin = 'http://127.0.0.1:' + server.address().port
  assert.equal(existsSync(portFile), true)
  assert.equal(lstatSync(portFile).mode & 0o777, 0o600)

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['local/mcp-launch.js'],
    env: {DUMEN_PORT_FILE: portFile}
  })
  const client = new Client({name: 'dumen-launcher-check', version: '1.0.0'})
  const call = async args => {
    const res = await client.callTool({name: 'dumen', arguments: {args}})
    return JSON.parse(res.content[0].text)
  }
  const op = async body => (await fetch(origin + '/api', {
    method: 'POST',
    headers: {Origin: origin, Authorization: 'Bearer ' + keys.operator, 'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  })).json()

  try {
    await client.connect(transport)
    const waiting = await call(['list'])
    assert.equal(waiting.error, 'pair_required')
    const allow = await op({action: 'allowClient', code: waiting.code})
    assert.equal(allow.approved, true)

    const started = await call(['start', 'public'])
    assert.ok(started.job)
    const opened = await call(['open', started.job, String(started.rev)])
    assert.ok(opened.view?.links?.length)
    const done = await call(['finish', started.job, String(opened.rev)])
    assert.equal(done.state, 'done')
  } finally {
    await client.close().catch(() => {})
    server.closeAllConnections()
    await new Promise(r => server.close(r))
    q.close()
  }
  assert.equal(existsSync(portFile), false)
})

test('K08 mcp-launch --auto-start starts panel on demand and auto-approves loopback', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-auto-'))
  const portFile = path.join(dir, 'mcp-port')
  const dbPath = path.join(dir, 'panel.db')
  t.after(() => {
    try {
      const port = readFileSync(portFile, 'utf8').trim()
      if (/^\d{4,5}$/.test(port)) {
        const pid = execFileSync('lsof', ['-tiTCP:' + port, '-sTCP:LISTEN'], {encoding: 'utf8'}).trim().split('\n')[0]
        if (pid) process.kill(Number(pid), 'SIGTERM')
      }
    } catch {}
    rmSync(dir, {recursive: true, force: true})
  })

  const cfg = clientConfigs(process.cwd(), {autoStart: true})
  assert.equal(cfg.autoStart, true)
  assert.equal(cfg.claudeJson.mcpServers.dumen.args[1], '--auto-start')
  assert.throws(() => clientConfigs(process.cwd(), {remoteUrl: 'https://panel.example.com', autoStart: true}), /auto_start_local_only/)

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['local/mcp-launch.js', '--auto-start'],
    env: {
      DUMEN_PORT_FILE: portFile,
      DUMEN_DB_PATH: dbPath,
      DUMEN_AUTO_START_MODE: 'chrome'
    }
  })
  const client = new Client({name: 'dumen-autostart-check', version: '1.0.0'})
  try {
    await client.connect(transport)
    const res = await client.callTool({name: 'dumen', arguments: {args: ['list']}})
    const data = JSON.parse(res.content[0].text)
    assert.ok(Array.isArray(data.items), JSON.stringify(data))
  } finally {
    await client.close().catch(() => {})
  }
  assert.equal(existsSync(portFile), true)
})
