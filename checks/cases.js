// Fixed examples. Expected results are independent of browser extraction.
export const cases=[
  ['Kırtasiye','125.50',{amount:'125.50'}],
  ['Kitap','89.90',{currency:'TRY'}],
  ['Ulaşım kartı','420.00',{amount:'420.00',currency:'TRY'}],
  ['İade sonrası bakiye','0.00',{amount:'0.00'}],
  ['Yuvarlama farkı','0.01',{amount:'0.01',currency:'TRY'}],
  ['Kargo','43.05',{currency:'TRY'}],
  ['Müze bileti','210.00',{amount:'210.00'}],
  ['Alan adı yenileme','950.09',{amount:'950.09',currency:'TRY'}],
  ['Aylık abonelik','149.99',{currency:'TRY'}],
  ['Atölye kaydı','2500.00',{amount:'2500.00'}],
  ['Ortak ofis','12345.67',{amount:'12345.67',currency:'TRY'}],
  ['Ekipman kiralama','100000.00',{amount:'100000.00'}],
  ['İnternet','699.90',{currency:'TRY'}],
  ['Çeviri','404.04',{amount:'404.04',currency:'TRY'}],
  ['Sunucu barındırma','999999999.99',{amount:'999999999.99'}],
  ['Yemek','76.80',{currency:'TRY'}],
  ['Etkinlik','1199.50',{amount:'1199.50',currency:'TRY'}],
  ['Yazılım lisansı','8000.08',{amount:'8000.08'}],
  ['Elektrik','507.30',{currency:'TRY'}],
  ['Konaklama','10200.00',{amount:'10200.00',currency:'TRY'}]
]

export function fixture(index){
  const [name,amount]=cases[index]
  const heading='<h1>'+name+' · Örnek fatura '+(index+1)+'</h1>'
  const total='<p>Ödenecek tutar: <b id="amount">'+amount+'</b> <span id="currency">TRY</span></p>'
  const nav='<nav>Hesabım · Faturalar · Siparişler · Ödeme yöntemleri · Yardım</nav>'
  const actions='<footer>PDF indir · Yazdır · Destek talebi aç · Faturalara dön</footer>'
  const other='<p>Önceki ödeme: 310.00 TRY · Kart limiti: 800.00 TRY</p>'
  const history='<h2>Ödeme geçmişi</h2><ul><li>Mart · 245.90 TRY · ödendi</li><li>Nisan · 380.50 TRY · ödendi</li><li>Mayıs · 515.00 TRY · ödendi</li></ul>'
  const terms='<p>Ödeme talimatı açıksa son ödeme tarihinde otomatik tahsilat yapılır. İtiraz için fatura numaranızla destek ekibine başvurun.</p>'
  const layouts=[
    heading+total,
    nav+heading+total+actions,
    nav+heading+other+total+actions,
    nav+heading+total+history+actions,
    nav+heading+history+other+total+terms+actions
  ]
  return '<!doctype html><html lang="tr"><meta charset="utf-8"><body>'+layouts[index%5]+'</body></html>'
}
