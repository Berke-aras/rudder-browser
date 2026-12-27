const $ = id => document.getElementById(id)
if ($('confirm')) {
  $('confirm').onclick = () => {
    if ($('code').value !== '4826' || !$('manual').checked || !opener) {
      document.querySelector('[role=alert]').textContent = 'Örnek kodu ve onay kutusunu kontrol et.'
      return
    }
    opener.postMessage('demo-complete',location.origin)
    window.close()
  }
} else {
  const inPanel=location.hash.endsWith('.panel')
  const key = location.hash.slice(1).replace(/\.panel$/,'')
  history.replaceState(null,'','/')
  const client = crypto.randomUUID()
  let rev = 0, popup, timer
  function show(title,note,actions=[]) {
    $('state').textContent = title
    $('note').textContent = note
    $('buttons').replaceChildren()
    for (const [text,action] of actions) {
      const b = document.createElement('button')
      b.textContent = text
      b.onclick = () => {
        if (action === 'practice') {
          window.open('/practice.html','_blank','width=500,height=700')
          return
        }
        if (action === 'login') {
          popup = window.open('/login.html','_blank','width=460,height=690')
          if (!popup) $('note').textContent = 'Açılır pencereye izin verip tekrar dene.'
        } else request(action)
      }
      $('buttons').append(b)
    }
  }
  const cancel = ['İşi iptal et','cancel']
  async function request(action) {
    clearTimeout(timer)
    $('buttons').replaceChildren()
    if (action !== 'verify') popup?.close()
    popup = null
    try {
      const response = await fetch('/control',{method:'POST',
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({action,client,rev})})
      if (response.status === 409 && action !== 'view') return request('view')
      if (!response.ok) throw Error()
      const data = await response.json()
      rev = data.rev
      if (['human','review'].includes(data.state)) timer = setTimeout(()=>request('view'),120100)
      document.title = 'DUMEN '+data.state
      switch(data.state) {
        case 'waiting': return show('Giriş bekleniyor','Ajan duraklatıldı. Yalnızca tutar ve para birimi paylaşılabilir.',[['Devral','take'],cancel,['Kontrolleri dene','practice']])
        case 'human': return show('Kontrol sende','İki dakika içinde deneme hesabını aç. Ajan bekliyor.',[['Örnek hesaba gir','login'],['Kontrolü bırak','release'],cancel])
        case 'review': return show(inPanel?'Panelde kontrol et':'Paylaşılacak sonuç',
          data.result.amount+' '+data.result.currency+(inPanel?' · Ajan bekliyor. Paylaşacağın alanı sonraki adımda seç.':''),
          [[inPanel?'Önizlemeye geç':'Sonucu paylaş','share'],cancel])
        case 'busy': return show('Başka bir pencere devraldı','İş şu anda kilitli.',[['Tekrar kontrol et','view']])
        case 'done': return inPanel?show('Önizleme hazır','Ajan hâlâ bekliyor. Seçimini panelde yap.'):
          show('Sonuç paylaşıldı','Ajana yalnızca tutar ve para birimi gönderildi.')
        case 'expired': return show('Süre doldu','Yeni prova için sunucuyu yeniden başlat.')
        case 'cancelled': return show('İş iptal edildi','Sonuç paylaşılmadı.')
      }
    } catch { show('Bağlantı kurulamadı','Terminaldeki güncel bağlantıyı aç.') }
  }
  addEventListener('message',e=>{
    if (popup && e.source === popup && e.origin === location.origin && e.data === 'demo-complete') request('verify')
  })
  request('view')
}
