# iPhone Laboratuvar & Canlı Geçiş Kılavuzu

Bu dosya tamamen salt-okunur ortam denetiminden (`npm run check:env`) üretilen güvenli kurulum ve test adımlarını içerir. **Mevcut çalışan servis portlarınıza dokunmayın.**

## 1. Salt-Okunur Denetim

```sh
npm run check:env
```

Denetim çıktısı platform, mimari, `DUMEN_CACHE_DIR`, QEMU hızlandırıcısını (`hvf`/`kvm`/`tcg`), izolasyon durumunu ve varsa Tailscale bilgilerini gösterir. Hiçbir sistem ayarını değiştirmez.

## 2. Geçici Tailscale Serve + Dümen Paneli (Yalnız Test Süresince)

> Gerçek hesap açmadan önce **yalnız sentetik test akışı** kullanın. Mevcut geliştirme Mac'inde ajan ve servis aynı UID altında olduğu için `isolation.pilotAllowed` değeri `false` döner.

1. Paneli sabit loopback portunda ve Tailscale HTTPS `publicOrigin` ile başlatın:

```sh
node local/panel.js --init --db=.runtime/iphone-lab.db --vm --passkey --profiles --quarantine --seed \
  --port=4450 \
  --public-origin=https://panel.example.com
```

> Not: `--db=.runtime/iphone-lab.db` ana `.runtime/panel.db` dosyasını korur; `--seed` hazır 1 sentetik `waiting` VM işi ekler. Panelde **Yerel cihaz eşle → Bağlantıyı kopyala** düğmesi doğrudan `https://panel.example.com/#pair-...` bağlantısını kopyalar.

2. Tailnet-only HTTPS eşlemesini açın (Funnel açmayın):

```sh
tailscale serve --bg --https=4450 http://127.0.0.1:4450
```

3. Operatör bağlantısını açıp **Yerel cihaz eşle** düğmesine basın; oluşan `https://panel.example.com/#pair-...` adresini telefonda Safari/Chrome ile açın.

4. Test bitince **hemen kapatın**:

```sh
tailscale serve --https=4450 off
```

Paneli `Ctrl+C` ile durdurun. `tailscale serve status` çıktısında `4450` görünmemeli, diğer portlar aynen kalmalıdır.

## 3. Fiziksel iPhone Test Matrisi (K02 / K10 / K11 / K14)

- **K10 (Eşleme & Passkey)**: Face ID / kullanıcı doğrulaması ile `rp.id = panel.example.com` kaydı, iki ekranda aynı kod doğrulaması, eski davet reddi, iptal sonrası anında kesilme.
- **K02 (Dokunma & Türkçe Klavye)**: 30 ardışık dokunma (p95 hedefi ≤ 350 ms), `İğne Çöl ŞÜ` Türkçe girişi, çift dokunuşla sürükleme, yakınlaştırma, yatay görünüm ve açılır pencereden dönüş.
- **K11 (Ağ Geçişi & Uyku)**: Wi-Fi ↔ mobil veri geçişi, ekran kilidi ve Safari arka plana alma; 12 sn içinde kilidin düşmesi ve görüntünün kapanması.
- **K14 (Donanım Matrisi)**: Kamera, mikrofon, fiziksel güvenlik anahtarı, biyometri ve DRM desteğini ayrı ayrı `PASS / FAIL / BLOCKED` olarak kaydedin.

## 4. Ayrı Servis Hesabı Geçiş Planı (K15 · Canlı Pilot Önkoşulu)

Gerçek hesap pilotundan önce panel ve profil kasasını oturum açılmayan ayrı bir macOS servis hesabında (`_dumen`) çalıştırın:

```sh
sudo sh scripts/service-account.sh --install
sh scripts/service-account.sh --verify
npm run check:service
```

Geri almak için: `sudo sh scripts/service-account.sh --uninstall`.

1. `/var/dumen` (`0700`, `_dumen:wheel`) altında `profiles`, `keys`, `quarantine` dizinleri oluşturulur.
2. Ajan/MCP istemcilerini kullanıcı UID'siyle `node local/mcp-launch.js` üzerinden bağlayın (`node local/mcp-clients.js` ile yerel veya `--remote=https://panel.example.com` ile uzak şablonlar üretilir).
3. Geri dönüşte önce **Tümünü durdur**, ardından `tailscale serve --https=4450 off` çalıştırın; diğer Serve/launchd servislerine dokunmayın.
