import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createQuarantine, DEFAULT_TTL_MS} from '../local/quarantine.js'

const MIN_PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'ascii')
// Minimal valid 1x1 PNG (67 bytes).
const MIN_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
)
// Minimal JPEG SOI..EOI (>=12 bytes).
const MIN_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9])
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii')

function makeTemp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-q-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  return dir
}

test('quarantine accepts safe PDF/PNG/JPEG/TXT/CSV with strict permissions and exact release', async t => {
  const root = makeTemp(t)
  const q = createQuarantine(root)
  const job = randomUUID()
  const samples = [
    {buf: MIN_PDF, claimed: 'application/pdf', expected: 'application/pdf'},
    {buf: MIN_PNG, claimed: 'image/png', expected: 'image/png'},
    {buf: MIN_JPEG, claimed: 'image/jpeg', expected: 'image/jpeg'},
    {buf: Buffer.from('Merhaba dünya\n', 'utf8'), claimed: '', expected: 'text/plain'},
    {buf: Buffer.from('tutar,birim\n420.00,TRY\n', 'utf8'), claimed: 'text/csv', expected: 'text/csv'}
  ]

  for (const s of samples) {
    const meta = await q.intake({job, direction: 'download', claimedMime: s.claimed, buffer: s.buf})
    assert.equal(meta.error, undefined)
    assert.equal(meta.mime, s.expected)
    assert.equal(meta.scanMode, 'local-rules-only')
    const filePath = path.join(root, job, `${meta.fileId}.bin`)
    assert.equal(lstatSync(filePath).mode & 0o777, 0o600)
    const rel = q.release({job, fileId: meta.fileId, expectedSha256: meta.sha256})
    assert.equal(rel.error, undefined)
    assert.ok(rel.content.equals(s.buf))
  }
  assert.equal(q.list(job).length, 5)
})

test('quarantine rejects active PDFs, archives, executables, HTML/SVG, EICAR, and spoofing', async t => {
  const root = makeTemp(t)
  const q = createQuarantine(root)
  const job = randomUUID()

  for (const token of ['/JavaScript', '/Launch', '/OpenAction', '/EmbeddedFile']) {
    const badPdf = Buffer.from(`%PDF-1.4\n1 0 obj<<${token}(x)>>endobj\n%%EOF\n`, 'ascii')
    assert.deepEqual(await q.intake({job, claimedMime: 'application/pdf', buffer: badPdf}), {error: 'active_content_denied'})
  }

  const denied = [
    {buf: Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]), claimed: 'application/pdf', err: 'archive_denied'},
    {buf: Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2]), claimed: 'text/plain', err: 'archive_denied'},
    {buf: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), claimed: 'application/pdf', err: 'executable_denied'},
    {buf: Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]), claimed: 'image/png', err: 'executable_denied'},
    {buf: Buffer.from('#!/bin/sh\necho hi\n'), claimed: 'text/plain', err: 'executable_denied'},
    {buf: Buffer.from('<html><script>alert(1)</script></html>'), claimed: 'text/plain', err: 'active_content_denied'},
    {buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), claimed: 'text/plain', err: 'active_content_denied'},
    {buf: EICAR, claimed: 'text/plain', err: 'malware_detected'}
  ]
  for (const d of denied) {
    assert.deepEqual(await q.intake({job, claimedMime: d.claimed, buffer: d.buf}), {error: d.err})
  }
  assert.equal(q.list(job).length, 0)
})

test('quarantine enforces scanner fail-closed, size limit, job isolation, tampering, and 24h TTL', async t => {
  const root = makeTemp(t)
  let clock = 1700000000000
  const jobA = randomUUID()
  const jobB = randomUUID()

  // External scanner: error -> fail-closed; dirty -> malware_detected; clean -> external+rules.
  const qErr = createQuarantine(path.join(root, 'err'), {scanner: async () => { throw Error('down') }})
  assert.deepEqual(await qErr.intake({job: jobA, buffer: MIN_PDF}), {error: 'scan_unavailable'})

  const qDirty = createQuarantine(path.join(root, 'dirty'), {scanner: async () => ({clean: false})})
  assert.deepEqual(await qDirty.intake({job: jobA, buffer: MIN_PDF}), {error: 'malware_detected'})

  const q = createQuarantine(path.join(root, 'main'), {
    now: () => clock,
    maxBytes: 100,
    scanner: async () => ({clean: true})
  })
  assert.deepEqual(await q.intake({job: jobA, buffer: Buffer.alloc(101, 0x41)}), {error: 'size_limit'})

  const a1 = await q.intake({job: jobA, buffer: MIN_PDF})
  assert.equal(a1.scanMode, 'external+rules')
  const b1 = await q.intake({job: jobB, buffer: MIN_PNG})

  // Cross-job access denied.
  assert.deepEqual(q.release({job: jobB, fileId: a1.fileId}), {error: 'wrong_job'})

  // Tampering detected and file removed.
  const a1Path = path.join(root, 'main', jobA, `${a1.fileId}.bin`)
  writeFileSync(a1Path, Buffer.from('corrupted!'), {mode: 0o600})
  assert.deepEqual(q.release({job: jobA, fileId: a1.fileId}), {error: 'tampered'})
  assert.equal(existsSync(a1Path), false)

  // TTL expiry wipes files on release / sweepExpired.
  clock += DEFAULT_TTL_MS
  assert.deepEqual(q.release({job: jobB, fileId: b1.fileId}), {error: 'expired'})
  assert.equal(q.sweepExpired().purged, 0)

  // purgeJob isolates A from B, clear wipes everything.
  const a2 = await q.intake({job: jobA, buffer: MIN_PDF})
  const b2 = await q.intake({job: jobB, buffer: MIN_PNG})
  assert.equal(q.purgeJob(jobA).purged, 1)
  assert.equal(q.list(jobA).length, 0)
  assert.equal(q.list(jobB).length, 1)
  assert.equal(q.clear().purged, 1)
  assert.equal(readdirSync(path.join(root, 'main')).length, 0)
  assert.equal(a2.error, undefined)
  assert.equal(b2.error, undefined)
})
