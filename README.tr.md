# Rudder (Dümen)

[English](README.md) | **Türkçe**

**Yapay zekâ ajanları için düşük token tüketimli, yalıtımlı ve telefondan yönetilebilir ortak tarayıcı.**

Rudder (Dümen); **Claude Code**, **Claude Desktop**, **Codex**, **Antigravity**, **Gemini CLI**, **OpenCode**, **Cursor** ve tüm MCP istemcilerine tek ve mikro bir tarayıcı aracı sunar (**465 B şema**, **0 görsel**). Bir sitede giriş, OTP, 2FA, Turnstile veya reCAPTCHA gerektiğinde görünür ve yalıtımlı bir tarayıcıya geçer; işlemi **sen** telefonundan WebAuthn geçiş anahtarı (Face ID / Touch ID / Android biyometri) ile tamamlarsın. Hiçbir parola, çerez veya ekran görüntüsü YZ bağlamına sızmaz.

---

## 30 Saniyede Hızlı Kurulum

**Node.js 22+** yeterlidir.

```sh
git clone https://github.com/Berke-aras/rudder-browser.git
cd rudder-browser
npm ci
npm run setup
```

`npm run setup` bilgisayarında kurulu olan YZ istemcilerini otomatik algılar ve sıfır-sırlı `--auto-start` MCP kaydını ekler. **Açık YZ uygulamalarını bir kez yeniden başlat** — artık terminal açmana veya her seferinde "İzin ver" demene gerek kalmadan tüm YZ'ler Rudder'ı ihtiyaç duydukça kendi açıp kullanır.

*(İsteğe bağlı ağsız ARM64 VM modu için `qemu-system-aarch64` kurup `sh vm/fetch.sh` çalıştırabilirsin. Hiçbir dosyayı değiştirmeden önizlemek için: `node local/setup.js --dry-run`.)*

---

## Neden Rudder? (Ölçülmüş Token Verimliliği)

`gemma4:e4b-it-qat` ile 20 gerçekçi Türkçe web sayfası × 2 mod = 40 çağrı ölçümü ([checks/k09-long-2026-12-27.json](checks/k09-long-2026-12-27.json)):

| Ölçüt | Ham Sayfa Metni | Rudder Kompakt Çıktı | Kazanım |
| --- | ---: | ---: | ---: |
| Araç şeması yükü | Klasik MCP: ~3.000–6.000+ tok | **465 B (~115 tok)** | Çok düşük sabit maliyet |
| YZ'ye giden görsel | Yaygın | **0 görsel** | Sıfır görsel token |
| Medyan girdi token (uzun sayfa) | `1.622,5` | **`239`** | **`%85,27` daha az token** |
| Medyan veri boyutu (uzun sayfa) | `4.222,5 B` | **`764 B`** | **`%81,91` küçülme** |
| Görev doğruluğu (küçük yerel model) | `13 / 20` (%65) | **`20 / 20` (%100)** | Gürültü temizlendi |
| Kısa fatura sayfaları ([k09-result-bytes.json](checks/k09-result-bytes.json)) | `1.004 B` (12/20) | **`764 B` (20/20)** | **`%23,9` küçülme** |
| Canlı telefon devralma trafiği | — | **`72–96 B` / istek, `17–23 ms`** | iOS Safari ölçümü |

---

## Nasıl Çalışır?

```text
YZ İstemcisi (Claude / Codex / Gemini / OpenCode / Cursor)
  └─ tek MCP aracı (`dumen`, 465 B, sıfır sır)
       ├─ açık salt-okunur sayfa → kompakt yapılandırılmış sonuç (DOM/görsel yok)
       └─ giriş / OTP / CAPTCHA → yalıtımlı görünür tarayıcı (`-nic none` QEMU VM)
            └─ telefonun (HTTPS + WebAuthn) → sen devralırsın → yalnız seçili alanlar döner
```

---

## Her Yerden Erişim (Tailscale Bağımlılığı Yok)

Rudder geçerli **herhangi bir HTTPS alan adıyla** çalışır — ev bilgisayarı, VPS veya Docker. Hazır kurulum örnekleri için [DEPLOY.md](DEPLOY.md):

- **Ev PC + Cloudflare Tunnel** (modemde port açmadan)
- **VPS + Caddy** (otomatik Let's Encrypt TLS)
- **Docker Compose** (`--profile caddy` veya `--profile tunnel`)
- **Tailscale / WireGuard** (isteğe bağlı özel ağ)

Uzak sunucudaki Rudder'a kendi bilgisayarındaki YZ'leri bağlamak için:

```sh
node local/setup.js --remote=https://panel.example.com
```

*(Uzak HTTPS MCP istemcileri her zaman operatör onayı ister; `--auto-approve-local` yalnız `127.0.0.1` yerel bağlantılar için geçerlidir.)*

---

## Güvenlik Tasarımı

- **CAPTCHA atlatma veya otomatik çözüm yok:** İnsan doğrulaması her zaman telefonuna devredilir.
- **Ağsız ARM64 QEMU VM (`-nic none`):** Sunucu tarafı çıkış denetimi (`local/vm-egress.js`, `local/https-egress.js`); localhost, özel LAN, metadata, CGNAT aralıkları ve DNS rebinding'i engeller.
- **Şifreli profil kasası (`local/profile.js`):** Hesap bazlı AES-256-GCM (`DUMNPROF` v1), ayrı `0600` anahtarlar, parola/autofill/sync zorunlu kapalı, `forget()` ile güvenli silme.
- **Fail-closed dosya karantinası (`local/quarantine.js`):** İçerik baytı doğrulaması (aktif PDF, arşiv, çalıştırılabilir, HTML/SVG, EICAR reddi), SHA-256 kontrolü, 24 saat TTL, opsiyonel ClamAV uyumlu tarayıcı köprüsü (`local/scanner.js`).
- **Evrensel HTTPS + WebAuthn (`local/origin.js`, `local/passkey.js`):** Geçerli her HTTPS alan adı, HSTS, rate-limit (`/claim`, `/proof`, `/connect`). Sabit operatör/ajan anahtarları public origin'den **asla** kabul edilmez.
- **Acil durdurma (`halt`):** Otomatik onayı ezer, aktif tünelleri ve çalışma dizinlerini kapatıp kuyruğu durdurur.
- **Ayrı OS servis hesabı (`scripts/service-account.sh`):** macOS (`dscl`) ve Linux (`useradd`) `_dumen` yardımcısı + macOS `sandbox-exec` doğrulaması.

---

## Doğrulama Komutları

| Komut | Ne doğrular? |
| --- | --- |
| `npm test` | Tüm birim, güvenlik, sızıntı, çıkış filtresi, profil, karantina, origin, kurulum ve uzak MCP testleri |
| `npm run check:mcp-clients` | Resmî MCP SDK eşleme ve `--auto-start` otomatik başlatma testi |
| `npm run check:isolation` | macOS `sandbox-exec` sınırı ve ortak UID kapısı |
| `npm run check:service` | `_dumen` OS servis hesabı yalıtım kontrolü (macOS & Linux) |
| `npm run check:env` | Salt-okunur platform, cache, QEMU/KVM/HVF ve izolasyon denetimi |
| `npm run check:view` | Gerçek ağsız ARM64 QEMU açılış ve ilk kare testi (Apple Silicon <5 sn hedefi) |
| `npm run check:vm-egress` | Uçtan uca VM çıkış denetimi ve kill-switch laboratuvarı |
| `npm run check:vm-profile` | Ağsız ARM64 Chromium içinde 4 oturumlu şifreli profil kalıcılık ve silme testi |
| `npm run check:release` | Temiz çevrimdışı arşiv kurulumu + tüm testler + SDK + birebir `k09-result-bytes.json` kontrolü |

---

## Belgeler

- [README.md](README.md) — English overview & quick start
- [DEPLOY.md](DEPLOY.md) — Evrensel HTTPS dağıtımı (Cloudflare Tunnel, Caddy, Docker, Tailscale, Uzak MCP)
- [GUVENLIK.md](GUVENLIK.md) — Güvenlik modeli ve değişmezler
- [PROTOKOL.md](PROTOKOL.md) — API, eşleme ve MCP protokol özeti
- [KABUL.md](KABUL.md) — Kabul ölçütleri ve doğrulama kayıtları
- [IPHONE-LAB.md](IPHONE-LAB.md) — Fiziksel mobil cihaz passkey ve devralma test kılavuzu

## Lisans

[MIT](LICENSE)
