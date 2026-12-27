# Dümen uygulama planı

## Temel karar

16 GB RAM hedefli yerel makine. Güncellenebilir Chromium, ayrı bir ARM64 Linux sanal makinesinde tek uygulamalı sanal ekranda çalışacak. İlk hedef bir etkin tarayıcı ve sırada bekleyen işler. Her güven alanı değişiminde temiz VM aç, kalıcı hesap diskini yalnız o hesaba bağla. Ana bilgisayarın ekranı, günlük Chrome profili, dosyaları ve anahtar zinciri paylaşılmaz. Bu öneri P0 ölçümlerine bağlı.

    Codex / Claude / Gemini / OpenCode / any MCP client → yerel MCP veya CLI → izin denetleyicisi → görev kuyruğu
    iPhone → özel ağ → HTTPS panel + cihaz doğrulaması → kontrol kilidi → VM ekranı
    VM → izinli çıkış ağ geçidi → site
    VM → sınırlandırılmış sonuç → filtre → ajan

Kontrol servisi için TypeScript, yerel kuyruk ve kısa denetim kayıtları için SQLite, otomasyon için Playwright, insan ekranı için yalnız özel ağdaki WSS üzerinden noVNC adayı. VM içi ekran sunucusu dışarı açılmaz. İlk dar denemede iOS dokunma ve klavye başarısız olursa görüntü aktarımını yeniden değerlendir. Sürümleri P0’da sabitle. Tarayıcı motoru güncellemelerini erteleme.

## Yönlendirme

1. İzinli API veya basit okuma yeterliyse tarayıcı açma. Mevcut headless işini sırf denemek için tekrar çalıştırma.
2. Yeni, herkese açık ve salt okunur işte geçici headless bağlam. Görsel etkileşim gerekirse güvenli başlangıç adresinden görünür oturum aç. Geçişte form, çerez ve ödeme durumunu taşıma. Yan etkisi belirsiz işi beklet.
3. Bilinen giriş, SSO veya kullanıcı müdahalesinde baştan görünür başla. Aynı oturumda denetimi kullanıcıya bırak. Doğrulama görülünce otomatik yeniden deneme yok.
4. Sağlayıcı otomasyon ortamını kabul etmiyorsa kullanıcı tarafından açılan, otomasyon bağlantısız ayrı standart tarayıcı sun. İş güvenle yeniden başlatılamıyorsa yalnız mevcut durumu göster. Gerekirse telefondaki resmi siteye yönlendir. Bu yolda kullanıcı sonuç girer veya işi kendisi bitirir. Oturum aktarımı ve otomatik devam vaat edilmez.

## Aşamalar ve çıkış koşulları

**P0 · En riskli varsayımlar.** Yerel sahte siteye giriş, açılır pencere ve sahte doğrulama ekle. Tek uygulamalı VM, özel sanal ekran ve tarayıcı sandbox’ını dene. Önce yerel istemciyle denetim devri, sonra onaylı test ağında telefon deneyi. Kilitli Mac, uyku, yeniden başlatma, disk ayrılması ve iOS klavyesini ayrı ölç. Başlangıç hedefleri VM için 4 GiB, 2 vCPU, tek aktif iş, sıcak açılış 5 sn, özel ağda dokunma p95 350 ms. Aşımda ikinci iş açma. Sonuçları K01–03 ile kaydet. Ağ izni beklerken yerel aşamaları sürdür.

**P1 · Denetleyici.** Önce sahte sürücüyle durum makinesi, süreli yetki, atomik devir, iptal, yeniden başlama ve belirsiz sonuç kaydı. Sonra çıkış filtresi ve profilli sürücü. K04–07. Sızıntı halinde tüm hesap modlarını kapalı tut.

**P2 · Ajanlar.** Tek çekirdeğe bağlı CLI ve MCP stdio. Araç şemaları, rol tabanlı seçim, alan çıkarma, olayla uyanma ve bütçe. Önce tek yerel istemci, ardından her desteklenen istemcide aynı K08–09 senaryosu. Araç bağlayamayan bulut istemcisine elle aktarılabilir temiz görev özeti ver. İnternete açık MCP kurma.

**P3 · Cep paneli.** İlk cihazı bilgisayar başında eşleştir. PWA’da bekleyen işler, ajanın amacı, profil takma adı, doğrulanmış alan adı, kalan süre, devral, dokunmatik kontrol, seçili sonuç, durdur. Bildirimsiz de çalışsın. İsteğe bağlı bildirim köprüsü ayrı açılıp kapanabilsin. K10–12. Ağ ve bildirim değişiklikleri ayrı onaya bağlı.

**P4 · Tam kullanım.** Sekme grupları, geri/ileri, arama, yakınlaştırma, klavye, açılır pencere, izinli iframe, sürükleme, çoklu seçim, PDF okuma/yazdırma, dosya karantinası, indirme teslimi, kullanıcı seçimiyle yükleme. Kamera, mikrofon, donanım anahtarı ve DRM için destek matrisini gerçek cihazda çıkar. Desteksizse açık hata ve resmi uygulamada tamamlama. K13–14.

**P5 · Pilot.** Yedekten temiz kurulum denemesi, tarayıcı güncelleme provası, cihaz iptali, olay müdahalesi ve K01–15 tekrarları. Açık onayla yalnız düşük riskli tek hesap. Kullanıcı onayından sonra ajanları tek tek bağla. Geri dönüşte yeni işi engelle, kilitleri iptal et, VM’yi durdur, yalnız Dümen’in ağ kuralını kaldır. Şema uyumsuzsa temiz sürüm ve yeniden giriş kullan.

## Sonraki iyileştirmeler

- Telefon bekleme kutusunda birkaç işi tek ziyarette sırayla çöz. Her hesap kendi kilidini korur.
- Tekrarlanan iş için yalnız izinli okuma adımlarını tarif olarak sakla. Alan veya sayfa yapısı değişince dur. Kayıt sırasında parola, tuş veya görüntü toplama.
- Aylık yerel raporda başarılı iş başına token, insan müdahalesi ve bekleme süresini çıkar. Pahalı tarifleri önce iyileştir.
