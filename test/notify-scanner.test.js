import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createNotifier} from '../local/notify.js'
import {createQuarantine} from '../local/quarantine.js'
import {createLocalScanner} from '../local/scanner.js'

const MIN_PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'ascii')

test('createLocalScanner integrates fail-closed with createQuarantine', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-scan-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const stub = path.join(dir, 'stub.js')
  writeFileSync(stub, `
    const mode = process.argv[2]
    process.stdin.resume()
    process.stdin.on('end', () => {
      if (mode === 'clean') process.exit(0)
      if (mode === 'dirty') process.exit(1)
      if (mode === 'error') process.exit(2)
      setTimeout(() => process.exit(0), 5000)
    })
  `)

  const missing = createLocalScanner({command: ''})
  assert.equal(typeof missing.available, 'boolean')

  const job = randomUUID()
  const qClean = createQuarantine(path.join(dir, 'q1'), {
    scanner: createLocalScanner({command: process.execPath, args: [stub, 'clean']}).scan
  })
  const ok = await qClean.intake({job, buffer: MIN_PDF})
  assert.equal(ok.scanMode, 'external+rules')

  const qDirty = createQuarantine(path.join(dir, 'q2'), {
    scanner: createLocalScanner({command: process.execPath, args: [stub, 'dirty']}).scan
  })
  assert.deepEqual(await qDirty.intake({job, buffer: MIN_PDF}), {error: 'malware_detected'})

  const qErr = createQuarantine(path.join(dir, 'q3'), {
    scanner: createLocalScanner({command: process.execPath, args: [stub, 'error']}).scan
  })
  assert.deepEqual(await qErr.intake({job, buffer: MIN_PDF}), {error: 'scan_unavailable'})

  const slow = createLocalScanner({command: process.execPath, args: [stub, 'slow'], timeoutMs: 80})
  await assert.rejects(() => slow.scan(MIN_PDF), /scanner_timeout/)
})

test('createNotifier enforces clean public HTTPS URL, opt-in toggle, zero-secret schema, dedupe and rate limit', async () => {
  for (const bad of ['http://panel.example.com', 'https://127.0.0.1', 'https://localhost', 'https://a.local', 'https://panel.example.com/?action=approve', 'https://panel.example.com/path', 'https://panel.example.com/#tok']) {
    assert.throws(() => createNotifier({panelUrl: bad}), /invalid_panel_url/)
  }

  let clock = 1700000000000
  const sent = []
  const notifier = createNotifier({
    enabled: false,
    panelUrl: 'https://panel.example.com:4450',
    send: async msg => sent.push(msg),
    now: () => clock,
    maxPerMinute: 2
  })
  const j1 = randomUUID()
  assert.deepEqual(await notifier.notify({job: j1, reason: 'login'}), {skipped: 'disabled'})
  assert.equal(sent.length, 0)

  notifier.setEnabled(true)
  assert.deepEqual(await notifier.notify({job: j1, reason: 'login', secret: 'CANARY'}), {error: 'schema'})
  assert.deepEqual(await notifier.notify({job: j1, reason: 'CANARY'}), {error: 'schema'})

  const r1 = await notifier.notify({job: j1, reason: 'login'})
  assert.equal(r1.sent, true)
  assert.equal(sent[0].url, 'https://panel.example.com:4450')
  assert.ok(!sent[0].message.includes('CANARY'))
  assert.ok(!sent[0].message.includes('#'))
  assert.deepEqual(await notifier.notify({job: j1, reason: 'login'}), {skipped: 'duplicate'})

  assert.equal((await notifier.notify({job: randomUUID(), reason: 'otp'})).sent, true)
  assert.deepEqual(await notifier.notify({job: randomUUID(), reason: 'challenge'}), {skipped: 'rate_limited'})

  clock += 60_001
  assert.equal((await notifier.notify({job: randomUUID(), reason: 'challenge'})).sent, true)
})
