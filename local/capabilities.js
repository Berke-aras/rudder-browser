import {isIP} from 'node:net'
import {isForbiddenIp} from './egress.js'

// K14 capability matrix: explicit supported vs unsupported hardware features.
// Unsupported capabilities inside the isolated VM never fake success; they direct the user to the native app.
export const CAPABILITY_MATRIX = Object.freeze({
  panel_passkey_faceid: Object.freeze({
    supported: true,
    verifiedOn: 'iOS Safari (Face ID)',
    note: 'HTTPS üzerinde Safari Face ID WebAuthn doğrulandı.'
  }),
  turkish_keyboard: Object.freeze({
    supported: true,
    verifiedOn: 'iOS Safari (Face ID)',
    note: 'Türkçe metin ve kısayol girişi doğrulandı.'
  }),
  touch_drag_scroll: Object.freeze({
    supported: true,
    verifiedOn: 'iOS Safari (Face ID)',
    note: 'Dokunma, sürükleme ve kaydırma doğrulandı (p95 107–148 ms).'
  }),
  pdf_print_attach: Object.freeze({
    supported: true,
    verifiedOn: 'local-chrome',
    note: 'İzinli alanlardan sentetik A4 PDF üretim ve birebir ekleme doğrulandı.'
  }),
  quarantine_files: Object.freeze({
    supported: true,
    verifiedOn: 'local-rules',
    note: 'İçerik baytı doğrulaması, EICAR/arşiv/çalıştırılabilir reddi ve 24s TTL doğrulandı.'
  }),
  camera: Object.freeze({
    supported: false,
    reason: 'no_vm_passthrough',
    fallback: 'native_app',
    message: 'Ağsız VM kameraya erişmez. İşlemi cihazdaki resmi uygulamada tamamla.'
  }),
  microphone: Object.freeze({
    supported: false,
    reason: 'no_vm_audio',
    fallback: 'native_app',
    message: 'Ağsız VM mikrofona erişmez. İşlemi cihazdaki resmi uygulamada tamamla.'
  }),
  voice_otp: Object.freeze({
    supported: false,
    reason: 'no_vm_audio',
    fallback: 'native_app',
    message: 'Sesli doğrulama VM içinde kapalıdır. Kodu telefonundan dinleyip elle gir veya resmi uygulamada tamamla.'
  }),
  hardware_key: Object.freeze({
    supported: false,
    reason: 'no_usb_passthrough',
    fallback: 'native_app',
    message: 'USB/NFC donanım güvenlik anahtarı VM içine aktarılmaz. Resmi uygulamada tamamla.'
  }),
  biometrics_in_vm: Object.freeze({
    supported: false,
    reason: 'isolated_vm',
    fallback: 'native_app',
    message: 'Site içi cihaz biyometrisi VM içinde çalışmaz (yalnız panel kilidi Face ID kullanır). Resmi uygulamada tamamla.'
  }),
  drm: Object.freeze({
    supported: false,
    reason: 'no_widevine_cdm',
    fallback: 'native_app',
    message: 'DRM korumalı içerik açık kaynak Chromium VM içinde desteklenmez. Resmi uygulamada aç.'
  })
})

export function safeOfficialOrigin(raw) {
  if (typeof raw !== 'string' || !raw) return null
  let u
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search !== '' || u.hash !== '' ||
      u.username !== '' || u.password !== '') {
    return null
  }
  const host = u.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null
  if (isIP(host) && isForbiddenIp(host)) return null
  return u.origin
}

export function requireCapability(name, {officialOrigin} = {}) {
  if (typeof name !== 'string' || !Object.hasOwn(CAPABILITY_MATRIX, name)) {
    return {ok: false, error: 'unknown_capability'}
  }
  let cleanOrigin
  if (officialOrigin !== undefined) {
    cleanOrigin = safeOfficialOrigin(officialOrigin)
    if (!cleanOrigin) return {ok: false, error: 'invalid_official_origin'}
  }
  const entry = CAPABILITY_MATRIX[name]
  if (entry.supported) {
    return {ok: true, capability: name, ...entry}
  }
  return {
    ok: false,
    error: 'unsupported_capability',
    capability: name,
    reason: entry.reason,
    fallback: entry.fallback,
    message: entry.message,
    ...(cleanOrigin ? {officialOrigin: cleanOrigin} : {})
  }
}

export function listCapabilities() {
  return Object.fromEntries(Object.entries(CAPABILITY_MATRIX).map(([k, v]) => [k, {...v}]))
}
