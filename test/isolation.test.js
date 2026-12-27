import test from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {buildAgentSandboxProfile, canonicalPath, preflightIsolation} from '../local/isolation.js'

function makeTemp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-iso-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  return dir
}

test('preflightIsolation enforces separate UID, strict 0700/0600 modes, and rejects symlinks', t => {
  const base = makeTemp(t)
  const svc = path.join(base, 'svc')
  mkdirSync(svc, {mode: 0o700})
  chmodSync(svc, 0o700)
  writeFileSync(path.join(svc, 'panel.db'), 'db', {mode: 0o600})
  writeFileSync(path.join(svc, 'hesap.key'), 'key', {mode: 0o600})
  writeFileSync(path.join(svc, 'hesap.enc'), 'enc', {mode: 0o600})

  // Same UID must block pilot (K15 fail-closed).
  const same = preflightIsolation({serviceRoot: svc, agentUid: 501, serviceUid: 501})
  assert.equal(same.pilotAllowed, false)
  assert.equal(same.sameUid, true)
  assert.ok(same.issues.includes('shared_uid'))

  // Separate UID + strict permissions passes.
  const ok = preflightIsolation({serviceRoot: svc, agentUid: 502, serviceUid: 501})
  assert.equal(ok.pilotAllowed, true)
  assert.deepEqual(ok.issues, [])

  // Loose file mode blocks pilot.
  chmodSync(path.join(svc, 'hesap.key'), 0o644)
  const looseFile = preflightIsolation({serviceRoot: svc, agentUid: 502, serviceUid: 501})
  assert.equal(looseFile.pilotAllowed, false)
  assert.ok(looseFile.issues.some(x => x.startsWith('loose_file_mode:')))
  chmodSync(path.join(svc, 'hesap.key'), 0o600)

  // Loose dir mode blocks pilot.
  chmodSync(svc, 0o755)
  const looseDir = preflightIsolation({serviceRoot: svc, agentUid: 502, serviceUid: 501})
  assert.equal(looseDir.pilotAllowed, false)
  assert.ok(looseDir.issues.some(x => x.startsWith('loose_dir_mode:')))
  chmodSync(svc, 0o700)

  // Symlink serviceRoot blocks pilot.
  const link = path.join(base, 'svc-link')
  symlinkSync(svc, link)
  const sym = preflightIsolation({serviceRoot: link, agentUid: 502, serviceUid: 501})
  assert.equal(sym.pilotAllowed, false)
  assert.ok(sym.issues.some(x => x.startsWith('unsafe_dir:')))
})

test('buildAgentSandboxProfile blocks path injection and emits canonical deny rules', t => {
  const base = makeTemp(t)
  const svc = path.join(base, 'svc')
  mkdirSync(svc, {mode: 0o700})

  assert.throws(() => canonicalPath('foo\n(allow default)'), /invalid_path/)
  assert.throws(() => buildAgentSandboxProfile({serviceRoot: 'foo"bar'}), /invalid_path/)
  assert.throws(() => buildAgentSandboxProfile({serviceRoot: svc, allowLoopbackPort: 99999}), /invalid_port/)

  const profile = buildAgentSandboxProfile({serviceRoot: svc, allowLoopbackPort: 12345})
  const canon = canonicalPath(svc)
  assert.ok(profile.includes(`(deny file-read* file-write* (subpath "${canon}"))`))
  assert.ok(profile.includes('(allow network-outbound (remote ip "localhost:12345"))'))
  assert.ok(profile.includes('(deny network-inbound)'))
})
