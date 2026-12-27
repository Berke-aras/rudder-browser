import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createProfileVault} from '../local/profile.js'
import {runProfileVmSession} from '../local/vm-profile.js'

test('K05/P5 encrypted profile persists in real NIC-less ARM64 QEMU Chromium and wipes on forget', {timeout: 180_000}, async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dumen-vmp-'))
  const vault = createProfileVault(path.join(dir, 'profiles'), {
    keyDir: path.join(dir, 'keys'),
    maxBytes: 24 * 1024 * 1024,
    maxFiles: 1024
  })
  t.after(() => {
    vault.close()
    rmSync(dir, {recursive: true, force: true})
  })
  const canary = 'CANARY-VM-ALPHA-77'

  // 1. Account A writes localStorage inside NIC-less ARM64 Chromium.
  const s1 = await runProfileVmSession({vault, accountId: 'hesap-a', ownerJob: 'job-1', action: 'write', value: canary})
  assert.equal(s1.ok, true, JSON.stringify(s1))
  assert.equal(s1.probe.stored, canary)
  assert.equal(s1.probe.vdbDenied, true)
  assert.equal(s1.probe.passwordManagerEnabled, false)
  assert.equal(s1.probe.syncRequested, false)

  // Raw encrypted blob on host disk must not contain plaintext canary.
  const rawBlob = readFileSync(path.join(vault.dirs.blobsDir, 'hesap-a.enc'))
  assert.equal(rawBlob.includes(Buffer.from(canary)), false)

  // 2. Account B sees null (zero cross-account leakage).
  const s2 = await runProfileVmSession({vault, accountId: 'hesap-b', ownerJob: 'job-2', action: 'read'})
  assert.equal(s2.ok, true, JSON.stringify(s2))
  assert.equal(s2.probe.stored, null)

  // 3. Re-opening Account A restores exact Chromium localStorage state.
  const s3 = await runProfileVmSession({vault, accountId: 'hesap-a', ownerJob: 'job-3', action: 'read'})
  assert.equal(s3.ok, true, JSON.stringify(s3))
  assert.equal(s3.probe.stored, canary)
  assert.equal(s3.probe.passwordManagerEnabled, false)
  assert.equal(s3.probe.syncRequested, false)

  // 4. Forgetting Account A wipes encrypted profile & key; next boot is clean.
  assert.equal(vault.forget('hesap-a').forgotten, true)
  const s4 = await runProfileVmSession({vault, accountId: 'hesap-a', ownerJob: 'job-4', action: 'read'})
  assert.equal(s4.ok, true, JSON.stringify(s4))
  assert.equal(s4.probe.stored, null)
})
