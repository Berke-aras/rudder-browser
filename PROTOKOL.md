# Dümen v1 · taslak ajan sözleşmesi

Yerel MCP stdio ve CLI aynı komut doğrulayıcısını ve panel istemcisini kullanır. İstemci desteğini kurulumda keşfet. Yetki istemciye bağlanır, iş kimliği gizli anahtar değildir. Şemada bilinmeyen alan, sürüm, taşan boyut ve eksik kapsam reddedilir.

## Beş araç

- `start(goal, origin, mode, fields, budget)` → job, state, rev. mode auto/public/account. Hesap seçimini kullanıcı yapar. Hedef HTTPS origin, sorgu ve sır içermez. İzin gereken işi beklet.
- `peek(job, rev?, region?, cursor?)` → yalnız değişen görünür roller, kısa adlar ve geçici ref. Fark yoksa unchanged. Hesap modunda yalnız izinli alanlar.
- `act(job, rev, key, steps)` → en fazla 5 sınırlı adım. Public modda navigate, click, scroll, select, fill_public, wait_for, extract. Yalnız güvenli ve doğrulanmış diziyi yerelde yürüt. Account modunda yalnız onaylı recipe kimliği. Her adımda kapsam, durum ve beklenen sonucu kontrol et. İlk sapmada dur.
- `yield_control(job, reason)` → login, otp, challenge, approval, unsupported veya user_request. Ajan yalnız bekleme kodu görür. Kapanmış çağrı sonrasında istemci olay desteklemiyorsa kullanıcı dönüşünde tek peek. Beklerken model döngüsü yok.
- `finish(job, disposition)` → done veya cancel. İzinleri kapat, geçici veriyi temizle. İnsan kilidi varken ajan işi devralamaz. Yönetim panelinin take, share, resume, revoke komutları MCP’ye sunulmaz.

Örnek yanıtlar, her satır ayrı bir olay

    {"job":"j7","state":"agent","rev":3,"items":[["r4","link","Raporlar"]]}
    {"job":"j7","state":"waiting","rev":4,"reason":"login"}
    {"job":"j7","state":"done","rev":7,"result":{"amount":"420.00","currency":"TRY"}}

## Tek sahip ve kesinti

queued → agent veya waiting → human → review → done veya yeni agent yetkisi. Her aşamadan cancelled, expired veya failed mümkün. Sonucun bilinmediği yan etkide uncertain durumuna geç ve kullanıcı uzlaştırmadan tekrar etme.

1. Devralma talebinde atomik olarak sürümü artır, komut ve gözlem girişlerini kapat. Kuyruğu boşalt, eski çıktıları at. İşlem sürüyorsa güvenli durma teyidi al. Teyit yoksa girişi açma.
2. Tek telefon kilidi ver. Ajanın geçmiş ref, abonelik, görüntü ve komutları geçersiz. Bağlantı kaybı waiting durumuna döner. İnsan kilidi kendiliğinden ajana dönmez.
3. Kullanıcı sonucu seçer veya yeni izin verir. Akışı kes, origin, hesap, amaç, alanlar ve süreyi tekrar doğrula. İnsan moduna özel tarayıcıda yalnız elle sonuç paylaşımı mümkün.
4. Her belge veya kapsam değişiminde rev yenile. key iş ve istek özetiyle bağlıdır. Aynı key aynı istekte yalnız önceki güvenli durumu döndürür. Farklı gövdeyi reddet. Yeniden başlatmada eski yetkileri geçersiz kıl.

## Token bütçesi

Başlangıç hedefi ilk görünüm 40 öğe ve 2 KiB, fark 768 bayt, iş başına 8 model çağrısı ve toplam 12 KiB araç metni. UTF-8 sınırını öğeler arasında uygula, kesilmeyi ve imleci bildir. Tüm araç şemalarını da ölç. Baytı token gibi raporlama. Model ölçümü yoksa yalnız bayt ve çağrı sayısını yaz. Gereksiz görsel gönderme. Public modda ayrıca izinli tek bölge kırpımı için ayrı görsel bütçe iste. İki değişimsiz eylemde dur. Bütçe aşımında budget_exceeded ile mevcut güvenli özeti ver.

Hatalar kısa kod döndürür. stale_ref → bir kez peek, busy → sırasını bekle, scope_denied → dur, human_required → devret, expired → yeni izin, uncertain → manuel kontrol, unavailable → kullanıcıya bildir. Ham hata metni ve otomatik profil değiştirme yok.

## Çalışan P1 alt kümesi · yerel test

`local/queue.js` yalnız güvenilir test sürecinden çağrılır. `createQueue` yeni dosyayı özel izinle oluşturur, `openQueue` mevcut kaydı açar. Tek yazıcı ve tek etkin iş vardır. `enqueue` → queued → waiting. `approve` yalnız yerel operatöre aittir. İki dakikalık izin bellekte tutulur ve tek örnek eyleme bağlanır. Bekleme sırası `list` ile en çok 50 açık iş olarak okunur. `peek` durum, iş kimliği ve sürüm döndürür.

`act({job, rev, permit, key, recipe})` için yalnız demo.send ve demo.archive tanımlı. Her iş tek etkiyle sınırlı. İstek kimliği iş, sürüm ve eylemle eşleştirilir. Kayıtlı anahtarla aynı çağrı yalnız durumu okuyabilir. Doğrudan kuyruk çağrıları yalnız güvenilir süreç içindir. Yerel panel aşağıdaki sınırı uygular.

Gönderimden önce sending kalıcılaşır. Sürücü yalnız true dönerse done. Diğer sonuçlar ve kesintide kalan sending için uncertain. Sıradaki işi açmadan önce operatör bağımsız doğrulama yapar. `resolve` için confirmed_sent işi tamamlar, confirmed_absent iptal eder. Belirsizlik sürüyorsa bekle. Yeniden işlem için ayrı iş ve açık onay gerekir. `cancel` gönderimden önce geçerli. Yeniden açılışta önceki izinler düşer. Kayıt kaybolursa boş kuyrukla devam etme. Mevcut dosyayı geri getir ve durumu kontrol et.

### Yerel panel sınırı

local/panel.js yalnız 127.0.0.1 üzerinde çalışır. POST /api aynı Origin, Host, JSON ve çalıştırmaya özel Bearer anahtarı ister. Rol anahtardan çıkarılır. İş sahibi owners tablosunda kalır. A ve B yalnız kendi işlerinde list, enqueue, observe, act kullanır. list ilk 50 kayıtta açık işleri önceler. Yetki sırasında izin ve eylem yalnız ilgili ajana verilir. observe geçerli sürüm ve izinle yalnız eylem adını ve durum özetini verir. Kayıtlı tekrar anahtarları ajan bazında ayrılır.

Operatör list, take, release, approve, cancel, resolve kullanır. take aynı işlemde sürümü artırır, ajan iznini düşürür, yalnız kazanana kilit verir. İnsan devri diskte waiting, bellekte iki dakikalık kilittir. Bırakma veya süre bitimi yeni onay gerektirir. Süre bir sonraki erişimde denetlenir. Gönderim sürerken devralma yasaktır. Yeniden başlatma kilitleri ve izinleri siler. Operatör ve ajan kimlikleri deneme rolleridir. İstemcinin önceden aldığı durum geri silinmez.

## P2 · Çalışan CLI alt kümesi

`node local/cli.js` tek çağrıda standart girdiden bir yerel A veya B bağlantısı alır. Argümanlar yalnız komut ve gizli olmayan alanları taşır. Çıktı tek JSON satırıdır. Hata çıkış kodu 1. POST /agent yalnız ajan rollerini kabul eder. Yönetim bağlantısı hem CLI hem sunucuda reddedilir. A ve B yine panelin deneme rolleridir. Bu bağlantılar gerçek servis kimliği yerine kullanılamaz.

- `start` yeni sentetik iş açar. Yanıt kaybolursa körlemesine tekrarlama.
- `list [CURSOR]` eski işten yeniye, yalnız kendi işlerini döndürür. Cursor varsa sonraki sayfa için kullan. En çok 40 satır ve satır sonu dahil 2048 UTF-8 baytı.
- `peek JOB [REV]` değişmeyen sürüm için yalnız unchanged döndürür. İzin verilmişse recipe görünür. Ham izin, ekran ve sayfa verisi dönmez.
- `act JOB REV RECIPE` yalnız demo.send veya demo.archive içindir. Her işte tek etki olduğundan tekrar anahtarı iş kimliğidir. Aynı sürüm ve işlem tekrarında önceki durum döner. İzin kontrolü kuyrukta yapılır.
- `yield JOB REV` yetkiyi düşürür ve işi waiting durumuna getirir. İnsan kilidini kendiliğinden açmaz.
- `cancel JOB REV` kendi queued, waiting veya agent işini kapatır. İnsan kilidi ve gönderim sırasında reddedilir.

Girdi bütçesi, iş başına toplam model maliyeti, modele özgü token ölçümü ve gerçek sayfa alanı çıkarma açık. wait veya ready sırasında CLI süreci açık kalır.

## P2 · Yerel MCP stdio alt kümesi

MCP 2025-11-25 için initialize, notifications/initialized, ping, tools/list ve tools/call. İstemci dönen sürümü desteklemiyorsa bağlantıyı kapatır. Tek araç `dumen`. Örnek tools/call parametreleri `{"name":"dumen","arguments":{"args":["list"]}}`. Komutlar CLI bölümündeki sırayı kullanır. REV dahil her öğe dizgedir. Sonuç content[0].text içinde CLI JSON verisidir. Komut hataları isError ile belirtilir. Yönetim aracı yoktur.

Her satır en çok 8192 bayt, aşılırsa süreç kapanır. 2048 baytlık CLI sınırı MCP zarfını kapsamaz. Bekleme dışındaki çağrılar sırayla işlenir. Yanıtı JSON-RPC id ile eşleştir. Bağlantıyı kapatmak sıradaki işi iptal etmez. Yanıt kaybolursa önce list ve peek ile durumu kontrol et. FD 3 kapatılana kadar başlatma bekler. Yalnız boru veya soketten en çok 120 baytlık tek yerel ajan bağlantısı kabul edilir. MCP dinleme portu açılmaz. Ayrı panelin yerel HTTP bağlantısı kullanılmaya devam eder.

## P2 · Operatör onaylı yerel fatura

Operatör /api üzerinden take sonrasında preview(job,rev,lock) çağırır. Ayrı geçici Chrome sabit site.test/task örneğini okur. Geç gelen yanıt için kilit ve sürüm yeniden denetlenir. Aynı kilitte önizleme sabittir. share(job,rev,lock,fields) için yalnız `amount`, `currency` veya `amount,currency` kabul edilir. İstek değer taşımaz. Tutar en çok dokuz tam basamak ve iki ondalık basamak içerir. Para birimi bu örnekte yalnız TRY olabilir. Serbest metin veya fazladan alan reddedilir.

Paylaşım işi done yapar ve sıradakini açar. Sonuç yalnız iş sahibinin peek yanıtına eklenir. Aynı rev ile peek yine unchanged verir. Sonucu yeniden okumak için rev gönderme. İki dakika sonra veya süreç kapanınca değerler kullanılamaz. Bu süre iş durumunu veya rev değerini değiştirmez. Listeler, SQLite ve işlem tekrarları sonuç alanlarını taşımaz. Ajan araçlarında preview ve share yoktur.

## K09 · Yerel bekleme ve okuma sınırı

- `wait JOB REV [SANİYE]` sürüm farklıysa hemen, aynıysa ilk değişimde iş, durum ve sürüm döndürür. Aynı sürümde süre dolarsa veya iş bitmişse unchanged gelir.
- `ready JOB REV [SANİYE]` agent, done, cancelled veya uncertain durumunu bekler. Bu durumlardan birindeyse hemen yanıtlar. Aradaki queued, waiting, insan devri ve sending geçişlerinde yanıt vermez. Zaman aşımında pending gelir. Her iki komutta gelecekteki sürüm stale_ref döndürür.
- Süre 1–300 saniye, varsayılan 300. A veya B başına en fazla bir bekleme. Fazlası busy. Yalnız sahibi dinleyebilir. Paketler tarif, kilit, ekran ve sonuç taşımaz. Bir bekleme yalnız bir yanıt üretir. Bağlantı kopunca tekrar kurulmaz. İşin son durumu peek ile alınır.
- Panel SQLite işlemini kaydettikten sonra ilgili beklemeyi uyarır. Zamanlayıcı yalnız bekleme sınırı ve varsa yetki süresi için kurulur. MCP sırasında ping ve diğer istekler çalışabilir. notifications/cancelled içindeki requestId, standart girdinin kapanması veya HTTP bağlantısının kopması beklemeyi kaldırır. İş iptal edilmez.
- Başarılı peek, wait ve ready için iş başına ortak 12 KiB. Tek satır JSON ve bir satır sonunun UTF-8 boyutu sayılır. SQLite yalnız okuma sayısı ve toplam baytı saklar. Kalan alan yanıtı karşılamazsa budget_exceeded ile güvenli durum özeti döner. Listeler, eylemler, reddedilen yanıtlar, araç şemaları ve MCP zarfı bu sayacın dışındadır. Bu sayaç model çağrılarını ve toplam token maliyetini göstermez.

## K09 · Karşılaştırma ve elle aktarım

`result JOB [REV [SANİYE]]` CLI ve MCP içindeki ortak kısayoldur. REV varsa ready, sonra durum done ise peek çağrılır. REV yoksa tek peek yapılır. İzinli alanlar yeniden doğrulanır. CLI üzerinden model bağlantısı açılmaz. Okuma sınırları korunur. Yeni bir sunucu yetkisi veya MCP aracı eklenmez.

checks/cases.js beş düzende toplam yirmi sabit örnek içerir. Her görevde aynı fatura iki yoldan işlenir. Tam metin Chrome body.innerText üzerinden gelir. Kısa metin, sürücüdeki ortak alan okuması, yerel kuyruk, test operatörünün alan seçimi ve peek üzerinden gelir. İlk ölçümde UUID sabitti. Yeni ölçümde result yalnızca onaylı alanları verir. Testteki tam metin yalnız sentetik veriler içindir. Kullanıcı sayfasını modele gönderme yolu açılmaz.

Her iki metne aynı görev talimatı, gerçek araç şeması ve MCP içerik zarfı eklenir. Görsel sayısı sıfırdır. Yöntem sırası sırayla tersine çevrilir. JSON nesnesinin anahtar kümesi ve dizge değerleri beklenenlerle birebir eşleşmelidir. Ek alan hatadır. Girdi azalması 100 × (1 − kısa medyan / tam medyan) şeklinde hesaplanır. Sayımlar tek sonuç okumasına aittir. Oturum açma, çok adımlı gezinme ve istemcinin kendi sistem talimatları bu ölçümün dışındadır.

## P3 · Yerel eşleme ve ekran

- Yalnız 127.0.0.1 üzerinde çalışan POST /api. Operatör invite çağrısıyla tek etkin davet oluşturabilir. İki dakika içinde ikinci pencere bağlantı parçasını temizler ve ancak düğmeye dokunulunca claim yapar. Tek kullanım atomiktir. İkinci pencere pending aşamasında yalnız pulse veya disconnect yapabilir. Operatör list yanıtındaki kodu ekrandakiyle karşılaştırıp confirm(code) yapar. Kod tek başına yetki vermez.
- Bağlı panel list, take, release, screen, frame, input, share, halt ve Chrome modunda preview yapabilir. Ajan komutu, eşleme yönetimi, yeni iş, tarif onayı, belirsiz sonuç kararı ve yeniden açma yetkisi yoktur. Oturum toplam on dakika. Üç saniyede bir pulse, sunucuda on iki saniye sınır. Operatör revoke ile kapatır. Eşleme yenilenince eski anahtar ve kilit geçmez.
- --vm ile screen(job,rev,lock) geçici VM başlatır. Panel sadece kendisine dönen screen kimliğini kullanır. İlk görüntü tam, sonrakiler değişen 32 piksellik bloklar. Sıra, boyut ve blok haritası doğrulanır. Bozuk veri, atlanan kare veya zaman aşımında ekran kapanır. Aktif girişte daha hızlı yenileme yapılır. Ekran anahtarı ve dahili port, ajan arayüzüne çıkmaz.
- VM içindeki /agent yalnız yapay sayfaya aittir. İç onaydan sonra sanal makine örnek tutar ve TRY değerini seri kanaldan ana panele iletir. Ana panelin ayrı share adımı yoksa kuyruktaki ajan hiçbir sonuç almaz. VM modunda otomatik gönderim ve arşiv tarifleri kapalı.
- halt bekleyen, yetkili ve sıradaki işleri tek işlemde iptal eder. Aktif izin, devralma, ekran, eşleme ve bellekteki paylaşımlar kaldırılır. Başlamış sürücüye durdurma sinyali gider. Başarı doğrulanamazsa uncertain kalır. SQLite halt kaydı yeniden başlatmada da geçerlidir. Yalnız operatör resume yapabilir. Belirsiz sonuçlar elle çözülmeden sıradaki işe geçilmez.

- `start [amount|currency|both [login|otp|challenge|unsupported|user]]` verilen alanları SQLite üzerinde sabitler. Neden verilmezse user. Tek alan istendiğinde o alan dışında paylaşım reddedilir. Bu işler onaylı yazma tarifine çevrilemez. Geriye uyumlu çıplak start eski sentetik tarifi açar. --vm altında tüm tarif onayları kapalıdır.
- --passkey seçilirse telefon provası yalnız localhost üzerinden, Mac ve ajan arayüzleri 127.0.0.1 üzerinden erişilir. /proof seçenekleri ve doğrulama yanıtı tek oturuma aittir. Önce kayıt, sonra iki ekranlı onay. Her devralma iş ve sürüme bağlı 60 saniyelik yeni doğrulama ister. Yanıt tek denemeliktir. /api take bu rolde reddedilir. Açık anahtar, sayaç ve bekleyen doğrulama bellekte kalır. WebAuthn için kullanıcı doğrulaması gerekir.

## Katalog · sınırlı okuma ve girişe geçiş

--catalog açıkken start public genel okuma işi oluşturur. open JOB REV ilk görünümü alır, açık bir başvuru olmadan geçişe izin verilmez. open JOB REV rN yalnız son sayfada sunulan rolü uygular. Bağlantı başarıyla izlenirse rev artar. Aynı işte en çok sekiz tarayıcı okuması ve ortak 12 KiB okuma sınırı vardır. Daha eski ref, başka iş sahibi, izinli olmayan bağlantı ve sayfa değişikliği reddedilir. Her adım geçici ve ayrı Chrome süreci, sabit yerel HTTP filtresi ve kapalı JavaScript ile çalışır. Başarısız adım da okumaya sayılır. finish yalnız kamuya açık örneği bitirir.

Yanıtta view.page ve view.links ile varsa doğrulanmış price veya days yer alır. Serbest site metni, URL veya DOM taşınmaz. Fatura adımında handoff=login gelir. Genel erişim kapatılır, aynı iş insan onaylı iki alanlı okuma kapsamına alınır. Yalnız kullanıcının seçimi ajana açılır. Oturum veya çerez taşınmaz. Bu geçiş yalnız sabit örnek site için tanımlıdır.

## MCP · operatör onaylı stdio istemcileri

--pair yalnız yerel süreçte isteğe bağlıdır. POST /connect begin sonucu tek süreçte tutulan anahtar ve ayrı bir karşılaştırma kodudur. Onay öncesi POST /agent sadece pair_required verir. Operatör kodu eşleştirir, sunucuda allowClient veya dropClient yapar. En fazla dört bekleyen, toplam sekiz bağlantı, 120 saniye onay, 30 dakika bağlantı ve 50 iş sınırı uygulanır. Ajan anahtarı /api, /proof, /file veya görüntü için geçmez. Çıplak start bu modda iki alanlı okumadır. act ve yield kapalıdır. A/B sabit test rollerinin sahiplikleri devralınmaz.

Her yeni istemci farklı bir sahip olur. Normal kapanış /connect close ile erişimi geri alır. Ani süreç kaybında ana süreç süre sonuna kadar oturumu açık sayabilir. Ayırma beklemeyi, tarayıcı okumasını ve tamamlanmamış işleri iptal eder. Durdurma tüm bağlantıları düşürür. Şema 2 yeniden başlarken kimliği geri dönemeyecek MCP işlerini iptal eder. Belirsiz gönderimler otomatik bitirilmez.

- **Yerel uzatma ve özet (K01/K09/K12)**: İnsan kilidi sahibi (operatör veya eşli telefon) `extend(job, rev, lock)` ile mevcut kilidi 2 dakika daha uzatabilir; devralmadan itibaren mutlak tavan 10 dakikadır. Ajan arayüzüne ve MCP'ye açılmaz. Operatör `stats` ile sıfır-sırlı toplam/medyan okuma ve durum sayaçlarını alır (`local/metrics.js`). Araç bağlayamayan bulut YZ istemcisine elle aktarım için `safeBrief` yalnız kısa ID, durum, sürüm, kapsam ve onaylı alanları üretir.
- **Doğrulama duvarı (`challenge`)**: `--catalog` içinde `basic` sayfasındaki `Doğrulama` (`r2`) bağlantısı sentetik `challenge` duvarına çıkar; otomatik yeniden deneme yapılmadan tek yönlü insan devrine (`scope.reason='challenge'`) geçer.

## Yerel belge aktarımı

Sadece --chrome çalıştırmasında, etkin insan kilidi ve önizleme sonrası print çağrısı izinli alanların A4 örneğini üretir. Yalnız tek belge RAM'de en çok 60 saniye ve 192 KiB tutulur. Arayüz önizlemeyi 30 saniye sonra kapatır. POST /file attach için aynı iş, sürüm, kilit, bilet, MIME ve orijinal baytlarla birebir eşlik gerekir. Orijinal dosya adı ve yolu kabul edilmez. Sentetik sayfada yalnız ornek.pdf adlı kopya dosya alanına yerleştirilir. Ağ üzerinden form gönderimi yapılmaz. Yeni PDF, süre sonu, kapatma, paylaşım veya devralmanın bitmesiyle önceki belge geçersizleşir.

## Yerel yardımcı modül sözleşmeleri

- **Profil kasası (`local/profile.js`)**: `acquire(accountId, ownerJob)` tek yazar kilidiyle geçici `0700` çalışma dizini açar; `commit(handle)` AES-256-GCM ile şifreleyip dizini sıfırlar ve siler; `discard(handle)` kaydetmeden siler; `forget(accountId, {force})` anahtar ve blob'u rastgele+sıfır yazıp siler; `halt()` tüm aktif dizinleri kapatır.
- **İzolasyon denetimi (`local/isolation.js`)**: `preflightIsolation({serviceRoot, keyDir, agentUid, serviceUid})` K15 için `{pilotAllowed, sameUid, issues}` döndürür; `buildAgentSandboxProfile` ve `runSandboxedAgent` macOS Seatbelt profilini üretip uygular.
- **Karantina (`local/quarantine.js`)**: `intake({job, direction, claimedMime, buffer})` yalnız içerik imzası ve opsiyonel harici tarayıcı onayından geçen dosyayı `0600` saklar; `release({job, fileId, expectedSha256})` iş kimliği, 24 saat TTL ve SHA-256 doğrular; `purgeJob`, `sweepExpired`, `clear` temizlik sağlar.
- **Denetim kaydı (`local/metrics.js`)**: `createAuditLog()` yalnız `{job, client, state, durationMs, errorClass, bytes}` alanlı kayıtları 7 gün saklar ve serbest metni reddeder.
- **Panel ek uç noktaları (`local/panel.js`)**: `POST /api` üzerinde `audit` (yalnız operatör), `profileList` (operatör/eşli telefon), `profileForget` (yalnız operatör), `quarantineList`/`quarantinePurge`/`quarantineRelease` (kilitli operatör); `POST /quarantine` üzerinde yalnız `quarantineIntake` (kilitli operatör, base64 içerik). `--public-origin` herhangi bir geçerli `https://alan-adi[:port]` kabul eder (HTTP, IP, `localhost`, `.local`, `.internal` reddedilir), HSTS başlığı ekler ve `/proof` WebAuthn `rpID` değerini bu alan adına bağlar. `--remote-mcp` bayrağı yalnız `--pair` ve `--public-origin` ile açılır ve uzak MCP istemcilerinin `/connect` ile `/agent` kullanmasına izin verir (sabit operatör/ajan anahtarları public origin'den her zaman `403` reddedilir).
- **HTTPS egress (`local/egress-policy.js`, `local/https-egress.js`)**: `grantTemporary(host, {ttlMs, reason, ownerJob})`, `revokeJob(ownerJob)`, `halt()`, `authorizeHost(host, port, resolve)`. Yalnız `CONNECT host:port`; düz HTTP `405`, yasak IP/host/port `403`, `halt` `503`.
- **Bildirim (`local/notify.js`)**: `notify({job, reason})` yalnız UUID ve sabit neden kabul eder; `enabled: false` iken gönderim yapmaz.
- **K14 ve K08 yardımcıları**: `requireCapability(name, {officialOrigin})` desteklenmeyen yetenekte `{ok:false, error:'unsupported_capability', fallback:'native_app'}` döner. `local/panel.js --pair` aktif portu `.runtime/mcp-port` (`0600`) içinde tutar ve kapanışta siler; `local/mcp-launch.js` bu dosyayı okuyup `local/mcp.js --pair <port>` devreder.
