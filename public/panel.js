import {addDocument} from './document.js'
import {showScreen} from './screen.js'
let key=location.hash.slice(1)
history.replaceState(null,'','/')
const el=id=>document.getElementById(id)
const states={waiting:'Onay bekliyor',queued:'Sırada',human:'Operatörde',agent:'Yetki verildi',
  uncertain:'Sonuç belirsiz',sending:'Gönderiliyor',done:'Tamamlandı',cancelled:'İptal edildi'}
const locks=new Map()
async function api(body,path='/api'){
  const res=await fetch(path,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body)})
  return res.json()
}
async function verify(ref={}){
  try{
    const options=await api({action:'options',...ref},'/proof')
    if(options.error)return options
    const credential=ref.job?
      await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey)}):
      await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey)})
    if(closed||!credential)return {error:'denied'}
    return await api({action:'verify',...ref,response:credential.toJSON()},'/proof')
  }catch{return {error:'denied'}}
}
let hidePreview,revision,watching=false,lastJobs=[]
function render({role,jobs,invoice,device,stopped,vm,files,clients,stats,profiles,auditSummary,isolation},review){
  lastJobs=jobs
  const admin=role==='operator'
  if(admin)management(device,stopped)
  const panel=el('clients')
  panel.replaceChildren()
  for(const {code,approved,seconds} of clients??[]){
    const item=document.createElement('section')
    const title=document.createElement('h2')
    title.textContent='MCP · '+code
    const note=document.createElement('p')
    countdown(note,seconds,approved?'Okuma izni etkin':'İstemcide aynı kodu görüyorsan onayla')
    item.append(title,note)
    function choose(label,action){
      const button=document.createElement('button')
      button.textContent=label
      button.onclick=()=>run({action,code})
      item.append(button)
    }
    if(!approved)choose('Okuma izni ver','allowClient')
    choose(approved?'İstemciyi ayır':'Reddet','dropClient')
    panel.append(item)
  }
  const profBox=el('profiles')
  if(profBox){
    profBox.replaceChildren()
    if(admin&&profiles?.length){
      for(const {accountId,sizeBytes,active} of profiles){
        const item=document.createElement('section')
        const title=document.createElement('h2')
        title.textContent='Profil · '+accountId
        const note=document.createElement('p')
        note.textContent=sizeBytes+' B'+(active?' · kullanımda':'')
        const btn=document.createElement('button')
        btn.textContent='Hesabı unut'
        btn.onclick=()=>{if(confirm(accountId+' profili ve anahtarı kalıcı silinsin mi?'))run({action:'profileForget',account:accountId})}
        item.append(title,note,btn)
        profBox.append(item)
      }
    }
  }
  el('halt').hidden=(!admin&&!phone)||!!stopped
  el('role').textContent=admin?'OPERATÖR':phone?'CEP PANELİ':'AJAN '+role
  el('add').hidden=admin||phone
  const overview=el('overview')
  overview.hidden=false
  const n=jobs.filter(j=>j.state==='queued').length
  const extra=admin&&stats?.states?.done?`　${stats.states.done} bitti · medyan ${stats.reads.medianBytes} B`:''
  const auditNote=admin&&auditSummary?.total?` · 7g denetim ${auditSummary.total}`:''
  const isoNote=admin&&isolation&&!isolation.pilotAllowed?' · Sınır: aynı kullanıcı hesabı (gerçek hesap kapalı)':''
  overview.textContent=(admin||phone?'Açık işler':'İşlerim')+' · '+jobs.length+(jobs.length===50?'+':'')+(n?'　'+n+' sırada':'')+extra+auditNote+isoNote
  el('jobs').classList.toggle('empty',!jobs.length)
  for(const job of locks.keys())if(!jobs.some(j=>j.job===job&&j.state==='human'))locks.delete(job)
  el('jobs').textContent=jobs.length?'':'Görüntülenecek iş yok.'
  for(const {job,rev,state,owner,permit,recipe,reading,seconds,scope,page,steps} of jobs){
    const card=document.createElement('section')
    card.dataset.state=state
    const title=document.createElement('h2')
    title.textContent=(owner?'Ajan '+owner+' · ':'')+states[state]
    const id=document.createElement('p')
    id.className='meta'
    id.textContent=job.slice(0,8)+' · sürüm '+rev
    card.append(title,id)
    function button(text,action,args={}){
      const b=document.createElement('button')
      b.textContent=text
      b.onclick=()=>run({action,job,rev,...args})
      card.append(b)
    }
    if(admin||phone){
      const target=document.createElement('small')
      target.textContent=vm?'ÖRNEK FATURA · AĞSIZ VM · 127.0.0.1':'ÖRNEK İŞ · site.test · GEÇİCİ PROFİL'
      if(page)target.textContent='KATALOG · site.test · '+page+' · '+steps+'/8'
      card.append(target)
      if(scope){
        const purpose=document.createElement('p')
        const reasons={login:'Giriş',otp:'Tek kullanımlık kod',challenge:'Elle doğrulama',
          unsupported:'Otomasyon desteklenmiyor',user:'Kullanıcı isteği'}
        const fields={amount:'yalnız tutar',currency:'yalnız para birimi',both:'tutar ve para birimi'}
        purpose.textContent='Ajanın bildirdiği neden · '+reasons[scope.reason]+' · İstenen bilgi · '+fields[scope.fields]
        card.append(purpose)
      }
      if(seconds){
        const left=document.createElement('p')
        card.append(left)
        countdown(left,seconds,'Yetki')
      }
      const info=document.createElement('p')
      info.className='reading'
      info.textContent=(reading.waiting?'Ajan değişiklik bekliyor · ':'')+
        reading.calls+' okuma · '+reading.bytes+' / '+reading.limit+' bayt'
      card.append(info)
      if(!page&&['waiting','agent'].includes(state)) button('Devral','take')
      if(state==='human'&&locks.has(job)){
        const lock=locks.get(job)
        if(invoice&&review?.job===job&&review.rev===rev){
          const {amount,currency}=review.preview
          const note=document.createElement('p')
          note.className='review'
          note.textContent=(vm?'Sanal makineden · ':'Örnek fatura · site.test · ')+amount+' '+currency+
            ' · Seçtiğin bilgi iki dakika boyunca yalnızca Ajan '+owner+' için okunabilir.'
          card.append(note)
          if(scope?.fields!=='currency')button('Yalnız tutarı paylaş','share',{lock,fields:'amount'})
          if(scope?.fields!=='amount')button('Yalnız para birimini paylaş','share',{lock,fields:'currency'})
          if(!scope||scope.fields==='both')button('İkisini paylaş','share',{lock,fields:'amount,currency'})
          if(files)addDocument(card,api,{job,rev,lock},scope?.fields==='amount'||scope?.fields==='currency'?scope.fields:'amount,currency')
          hidePreview=setTimeout(()=>run(),30000)
        }else if(vm){
          button('Sanal ekranı aç','screen',{lock})
        }else if(invoice)button('Örnek faturayı önizle','preview',{lock})
        button('Süreyi uzat (+2 dk)','extend',{lock})
        button('Kontrolü bırak','release',{lock})
      }
      if(admin&&!vm&&!scope&&!page&&state==='waiting'){
        button('Gönderime izin ver','approve',{recipe:'demo.send'})
        button('Arşivlemeye izin ver','approve',{recipe:'demo.archive'})
      }
      if(admin&&['queued','waiting','agent'].includes(state))button('İptal et','cancel')
      if(admin&&state==='uncertain'){
        button('Kontrol ettim, gerçekleşti','resolve',{decision:'confirmed_sent'})
        button('Kontrol ettim, gerçekleşmedi','resolve',{decision:'confirmed_absent'})
      }
    }else if(permit){
      button(recipe==='demo.send'?'Örnek gönderimi yap':'Örneği arşivle','act',{permit,recipe,key:crypto.randomUUID()})
    }
    el('jobs').append(card)
  }
}
let busy=false,hideScreen
async function run(command){
  if(busy||closed)return
  busy=true
  clearTimeout(hidePreview)
  let review
  el('jobs').classList.remove('empty')
  el('jobs').replaceChildren()
  el('notice').textContent=''
  try{
    if(command){
      if(command.action==='screen')el('notice').textContent='Ağsız tarayıcı hazırlanıyor…'
      const result=passkey&&command.action==='take'?
        await verify({job:command.job,rev:command.rev}):await api(command)
      if(!closed)el('notice').textContent=''
      if(closed)return
      if(result.invite)invitation=(result.origin||(result.passkey?'http://localhost:'+location.port:''))+'/#'+result.invite
      if(result.screen){
        const {job,rev,lock}=command
        const ref={job,rev,lock}
        const jobMeta=lastJobs.find(j=>j.job===job)
        const viewer=showScreen(el('jobs'),api,{...ref,screen:result.screen},{
          origin:'Ağsız VM · 127.0.0.1',
          reason:jobMeta?.scope?.reason,
          fields:jobMeta?.scope?.fields
        })
        hideScreen=viewer.close
        const outcome=await viewer.done
        hideScreen=undefined
        if(closed)return
        if(outcome?.preview)review={...ref,preview:outcome.preview}
        else{
          await api({...ref,action:'release'})
          locks.delete(job)
          el('notice').textContent='Ekran kapandı. Devam etmek için yeniden devral.'
        }
      }
      if(result.preview)review={...command,preview:result.preview}
      if(!result.error&&['release','share'].includes(command.action))locks.delete(command.job)
      if(result.lock)locks.set(result.job,result.lock)
      if(command.action==='extend'&&!result.error)el('notice').textContent='Kontrol süresi uzatıldı · '+result.seconds+' sn'
      if(command.action==='share'&&!result.error)el('notice').textContent='Seçtiğin bilgi iş sahibine açıldı.'
      if(result.error)el('notice').textContent='İşlem reddedildi · '+result.error
    }
    const data=await api({action:'list'})
    if(closed)return
    if(data.error)throw Error()
    revision=data.generation
    render(data,review)
    if(data.role==='operator'&&!watching){
      watching=true
      setTimeout(sync,2500)
    }
  }catch{if(phone)return end();el('notice').textContent='Erişim yok. Yerel bağlantıyı kontrol et.'}
  finally{busy=false}
}
// Only refresh on transitions. Never replace an active preview or live screen.
async function sync(){
  try{
    if(!busy&&!document.hidden&&!locks.size){
      const state=await api({action:'sync'})
      if(state.error)throw Error()
      if(state.generation!==revision&&!busy&&!locks.size)await run()
    }
  }catch{
    el('notice').textContent='Otomatik yenileme kesildi. Bağlantıyı kontrol et.'
    watching=false
    return
  }
  setTimeout(sync,2500)
}
el('refresh').onclick=()=>run()
el('add').onclick=()=>run({action:'enqueue'})

const phone=key.startsWith('pair-')
const passkey=phone&&(location.hostname==='localhost'||(location.protocol==='https:'&&location.hostname.includes('.')&&!/^(\d+\.){3}\d+$/.test(location.hostname)&&!location.hostname.startsWith('[')))
let invitation,closed=false,connected=false,heartbeat,deadline
const device=el('device')
function control(label,fn){
  const b=document.createElement('button')
  b.textContent=label
  b.onclick=fn
  device.append(b)
}
function message(text){
  const p=document.createElement('p')
  p.textContent=text
  device.append(p)
  return p
}
function countdown(node,seconds,label){
  node.dataset.until=Date.now()+seconds*1000
  node.dataset.label=label
  node.textContent=label+' · '+seconds+' sn'
}
setInterval(()=>{
  for(const node of document.querySelectorAll('[data-until]')){
    const n=Math.ceil((Number(node.dataset.until)-Date.now())/1000)
    node.textContent=node.dataset.label+' · '+Math.max(0,n)+' sn'
    if(n<=0){
      delete node.dataset.until
      if(!phone||connected)run()
    }
  }
},500)
function management(state,stopped){
  device.replaceChildren()
  if(stopped){
    message('Kuyruk durdu. İptal edilen işler yeniden başlamaz.')
    control('Yeni işlere izin ver',()=>run({action:'resume'}))
    return
  }
  if(state.phase==='off'){
    invitation=undefined
    control('Yerel cihaz eşle',()=>run({action:'invite'}))
    return
  }
  if(state.phase==='invited'){
    countdown(message(''),state.seconds,'Davet')
    if(invitation){
      const a=document.createElement('a')
      a.href=invitation
      a.target='_blank'
      a.rel='noopener noreferrer'
      a.textContent='Cep panelini yeni pencerede aç'
      device.append(a)
      control('Bağlantıyı kopyala',async()=>{
        try{await navigator.clipboard.writeText(invitation);el('notice').textContent='Davet bağlantısı kopyalandı.'}
        catch{el('notice').textContent='Kopyalanamadı · '+invitation}
      })
    }
    message('İkinci pencerede eşlemeyi başlat. Ardından burada Yenile’ye dokun.')
  }else if(state.phase==='register'){
    message('Cep paneli geçiş anahtarı kaydını bekliyor.')
  }else if(state.phase==='pending'){
    countdown(message(''),state.seconds,'Onay süresi')
    message('İki ekrandaki kodu karşılaştır · '+state.code)
    control('Kod aynı, eşle',()=>run({action:'confirm',code:state.code}))
  }else countdown(message(''),state.seconds,'Cep paneli bağlı')
  control('Eşlemeyi kaldır',()=>run({action:'revoke'}))
}
function end(reason='Bağlantı kapandı. Mac üzerinden yeniden eşle.'){
  if(closed)return
  closed=true
  hideScreen?.()
  clearTimeout(heartbeat)
  clearTimeout(deadline)
  clearTimeout(hidePreview)
  locks.clear()
  key=''
  document.querySelector('main').textContent=reason
}
function disconnect(){
  if(closed)return
  if(key.startsWith('phone-'))api({action:'disconnect'}).catch(()=>{})
  end()
}
async function pulse(){
  if(closed)return
  try{
    const status=await api({action:'pulse'})
    if(closed)return
    if(status.error) return end()
    clearTimeout(deadline)
    deadline=setTimeout(end,10000)
    if(connected&&status.generation!==revision&&!locks.size&&!busy)run()
    if(!connected&&status.phase==='connected'){
      connected=true
      device.replaceChildren()
      countdown(message(''),status.seconds,'Bağlı')
      control('Bağlantıyı kapat',disconnect)
      el('refresh').hidden=false
      run()
    }
    heartbeat=setTimeout(pulse,3000)
  }catch{end()}
}
el('halt').onclick=async()=>{
  if(!confirm('Bekleyen tüm işleri iptal edip yeni işleri engelle? Başlamış gönderim geri alınamayabilir.'))return
  try{
    const result=await api({action:'halt'})
    if(!result.stopped)throw Error()
    if(phone)return end('Kuyruk durduruldu.')
    hideScreen?.()
    locks.clear()
    run()
  }catch{if(!closed)el('notice').textContent='Durdurma doğrulanamadı. Mac üzerinden kontrol et.'}
}
if(phone){
  el('refresh').hidden=true
  if(passkey)message('Bu yerel prova localhost için bir geçiş anahtarı oluşturur. Yalnızca test cihazında kullan. Sunucu kaydı geçicidir.')
  control('Eşlemeyi başlat',async()=>{
    device.replaceChildren()
    try{
      const result=await api({action:'claim'})
      if(closed)return
      if(!result.key)return end('Davet geçersiz veya süresi dolmuş.')
      key=result.key
      deadline=setTimeout(end,10000)
      pulse()
      const showCode=code=>{
        device.replaceChildren()
        message('Mac ekranında bu kodu doğrula · '+code)
        control('Vazgeç',disconnect)
      }
      if(result.phase==='register'){
        control('Test geçiş anahtarı oluştur',async()=>{
          device.replaceChildren()
          const answer=await verify()
          if(closed)return
          if(answer.phase!=='pending')return disconnect()
          showCode(answer.code)
        })
        control('Vazgeç',disconnect)
      }else showCode(result.code)
    }catch{end()}
  })
  addEventListener('pagehide',disconnect)
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&connected)disconnect()})
}else run()
