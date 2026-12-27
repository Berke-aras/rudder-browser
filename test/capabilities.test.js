import test from 'node:test'
import assert from 'node:assert/strict'
import {listCapabilities, requireCapability, safeOfficialOrigin} from '../local/capabilities.js'

test('K14 capability matrix reports verified features and blocks unsupported hardware cleanly', () => {
  const list = listCapabilities()
  for (const name of ['panel_passkey_faceid', 'turkish_keyboard', 'touch_drag_scroll', 'pdf_print_attach', 'quarantine_files']) {
    const res = requireCapability(name)
    assert.equal(res.ok, true, name)
    assert.equal(list[name].supported, true)
  }

  for (const name of ['camera', 'microphone', 'voice_otp', 'hardware_key', 'biometrics_in_vm', 'drm']) {
    const res = requireCapability(name, {officialOrigin: 'https://resmi.example.com'})
    assert.equal(res.ok, false, name)
    assert.equal(res.error, 'unsupported_capability')
    assert.equal(res.fallback, 'native_app')
    assert.equal(res.officialOrigin, 'https://resmi.example.com')
    assert.ok(res.message.length > 10)
  }

  assert.deepEqual(requireCapability('unknown_hw'), {ok: false, error: 'unknown_capability'})
  assert.deepEqual(requireCapability('camera', {officialOrigin: 'http://resmi.example.com'}), {ok: false, error: 'invalid_official_origin'})

  for (const bad of ['http://resmi.example.com', 'javascript:alert(1)', 'https://resmi.example.com/?x=1', 'https://resmi.example.com/a', 'https://127.0.0.1', 'https://localhost', 'https://100.64.0.1']) {
    assert.equal(safeOfficialOrigin(bad), null, bad)
  }
  assert.equal(safeOfficialOrigin('https://resmi.example.com'), 'https://resmi.example.com')
})
