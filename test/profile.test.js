import test from 'node:test'
import assert from 'node:assert/strict'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createProfileVault} from '../local/profile.js'

function makeTemp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-profile-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  return dir
}

test('profile vault seals with AES-256-GCM, isolates accounts, wipes workDir', t => {
  const base = makeTemp(t)
  const keyDir = path.join(base, 'vault-keys')
  let clock = 1700000000000
  const vault = createProfileVault(path.join(base, 'profiles'), {keyDir, now: () => clock})
  const canary = 'DUMEN-CANARY-PROFILE-ALPHA-9f8e7d6c'

  const hA = vault.acquire('hesap-a', 'job-1')
  assert.equal(hA.error, undefined)
  assert.equal(hA.existed, false)
  assert.equal(lstatSync(hA.workDir).mode & 0o777, 0o700)
  writeFileSync(path.join(hA.workDir, 'Default', 'Cookies.txt'), canary, 'utf8')

  const committed = vault.commit(hA)
  assert.equal(committed.ok, true)
  assert.equal(committed.updatedAt, clock)
  assert.equal(existsSync(hA.workDir), false)

  // Verify strict permissions on directories and sealed files.
  for (const d of [vault.dirs.rootDir, vault.dirs.blobsDir, vault.dirs.workRoot, keyDir]) {
    assert.equal(lstatSync(d).mode & 0o777, 0o700)
  }
  const blobFile = path.join(vault.dirs.blobsDir, 'hesap-a.enc')
  const keyFile = path.join(keyDir, 'hesap-a.key')
  assert.equal(lstatSync(blobFile).mode & 0o777, 0o600)
  assert.equal(lstatSync(keyFile).mode & 0o777, 0o600)

  // Raw ciphertext must never contain the canary.
  assert.equal(readFileSync(blobFile).includes(Buffer.from(canary)), false)

  // List exposes metadata only, never key material.
  const listed = vault.list()
  assert.deepEqual(listed.map(x => ({accountId: x.accountId, active: x.active})), [{accountId: 'hesap-a', active: false}])
  assert.equal(Object.hasOwn(listed[0], 'key'), false)

  // Account B cannot see account A's data.
  const hB = vault.acquire('hesap-b', 'job-2')
  assert.equal(hB.existed, false)
  assert.equal(existsSync(path.join(hB.workDir, 'Default', 'Cookies.txt')), false)
  assert.equal(vault.commit(hB).ok, true)

  // Re-acquiring account A restores the sealed content.
  clock += 5000
  const hA2 = vault.acquire('hesap-a', 'job-3')
  assert.equal(hA2.existed, true)
  assert.equal(readFileSync(path.join(hA2.workDir, 'Default', 'Cookies.txt'), 'utf8'), canary)
  assert.equal(vault.discard(hA2).ok, true)
  assert.equal(existsSync(hA2.workDir), false)
})

test('profile vault rejects tampered blobs, wrong keys, concurrent locks, and invalid names', t => {
  const base = makeTemp(t)
  const vault = createProfileVault(path.join(base, 'profiles'))

  for (const bad of ['../x', 'A', 'foo/bar', 'a', '-bad', 'has space']) {
    assert.deepEqual(vault.acquire(bad, 'job-1'), {error: 'invalid_account'})
  }

  const hA = vault.acquire('hesap-a', 'job-1')
  assert.deepEqual(vault.acquire('hesap-a', 'job-2'), {error: 'busy'})
  writeFileSync(path.join(hA.workDir, 'state.txt'), 'alpha-secret')
  assert.equal(vault.commit(hA).ok, true)

  const hB = vault.acquire('hesap-b', 'job-3')
  writeFileSync(path.join(hB.workDir, 'state.txt'), 'beta-secret')
  assert.equal(vault.commit(hB).ok, true)

  // Wrong key (copy B's key over A's key) must fail closed.
  const keyA = path.join(vault.dirs.keysDir, 'hesap-a.key')
  const keyB = path.join(vault.dirs.keysDir, 'hesap-b.key')
  const savedKeyA = readFileSync(keyA)
  copyFileSync(keyB, keyA)
  assert.deepEqual(vault.acquire('hesap-a', 'job-4'), {error: 'tampered'})
  writeFileSync(keyA, savedKeyA, {mode: 0o600})

  // Flip 1 byte in ciphertext -> tampered & no leftover workDir.
  const blobA = path.join(vault.dirs.blobsDir, 'hesap-a.enc')
  const buf = readFileSync(blobA)
  buf[buf.length - 1] ^= 0xff
  writeFileSync(blobA, buf, {mode: 0o600})
  assert.deepEqual(vault.acquire('hesap-a', 'job-5'), {error: 'tampered'})
})

test('profile vault enforces safe browser prefs, blocks symlinks, forgets cleanly, and halts', t => {
  const base = makeTemp(t)
  const vault = createProfileVault(path.join(base, 'profiles'))

  // Browser prefs forced false both on acquire and commit.
  const h = vault.acquire('hesap-prefs', 'job-1')
  const prefsPath = path.join(h.workDir, 'Default', 'Preferences')
  writeFileSync(prefsPath, JSON.stringify({
    credentials_enable_service: true,
    credentials_enable_autosignin: true,
    profile: {password_manager_enabled: true, name: 'Test'},
    sync: {requested: true},
    autofill: {profile_enabled: true, credit_card_enabled: true}
  }))
  assert.equal(vault.commit(h).ok, true)

  const h2 = vault.acquire('hesap-prefs', 'job-2')
  const prefs = JSON.parse(readFileSync(path.join(h2.workDir, 'Default', 'Preferences'), 'utf8'))
  assert.equal(prefs.credentials_enable_service, false)
  assert.equal(prefs.credentials_enable_autosignin, false)
  assert.equal(prefs.profile.password_manager_enabled, false)
  assert.equal(prefs.profile.name, 'Test')
  assert.equal(prefs.sync.requested, false)
  assert.equal(prefs.autofill.profile_enabled, false)
  assert.equal(prefs.autofill.credit_card_enabled, false)

  // Symlink inside workDir is rejected and discarded.
  const outside = path.join(base, 'outside.txt')
  writeFileSync(outside, 'secret')
  mkdirSync(path.join(h2.workDir, 'sub'), {recursive: true})
  symlinkSync(outside, path.join(h2.workDir, 'sub', 'link'))
  assert.deepEqual(vault.commit(h2), {error: 'unsafe_content'})
  assert.equal(existsSync(h2.workDir), false)

  // Forget deletes blob and key; busy blocks non-forced forget.
  const h3 = vault.acquire('hesap-prefs', 'job-3')
  assert.deepEqual(vault.forget('hesap-prefs'), {error: 'busy'})
  assert.equal(vault.discard(h3).ok, true)
  assert.deepEqual(vault.forget('hesap-prefs'), {forgotten: true, accountId: 'hesap-prefs'})
  assert.equal(existsSync(path.join(vault.dirs.blobsDir, 'hesap-prefs.enc')), false)
  assert.equal(existsSync(path.join(vault.dirs.keysDir, 'hesap-prefs.key')), false)
  const hFresh = vault.acquire('hesap-prefs', 'job-4')
  assert.equal(hFresh.existed, false)

  // Halt wipes active workDir and rejects new acquires until resume.
  assert.equal(vault.halt().halted, true)
  assert.equal(existsSync(hFresh.workDir), false)
  assert.deepEqual(vault.acquire('hesap-prefs', 'job-5'), {error: 'stopped'})
  assert.equal(vault.resume().halted, false)
  const hAfter = vault.acquire('hesap-prefs', 'job-6')
  assert.equal(hAfter.existed, false)
  vault.close()
  assert.equal(existsSync(hAfter.workDir), false)
})
