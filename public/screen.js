import {validText,keys} from './controls.js'
import {maxFrame,applyFrame,unindex} from './tiles.js'
// Mounted inside the authorized panel. No inner viewer URL or VM lease in the DOM.
export function showScreen(root,api,ref,meta={}){
  const canvas=document.createElement('canvas')
  canvas.width=1024
  canvas.height=768
  const ctx=canvas.getContext('2d')
  const image=ctx.createImageData(1024,768)
  const delta=new Uint8Array(maxFrame)
  const unpacked=new Uint8Array(maxFrame)
  const status=document.createElement('p')
  status.textContent='Yalnızca örnek giriş. Sonucu önce bu panelde kontrol edeceksin.'
  const nav=document.createElement('nav')
  const text=document.createElement('input')
  text.placeholder='Yalnız deneme metni · en çok 40 karakter'
  text.autocomplete='off'
  text.autocapitalize='off'
  text.spellcheck=false
  text.maxLength=40
  const viewport=document.createElement('div')
  viewport.className='viewport'
  viewport.append(canvas)
  const bar=document.createElement('div')
  bar.className='screenbar'
  const source=document.createElement('b')
  const reasons={login:'Giriş',otp:'OTP',challenge:'Doğrulama',unsupported:'Elle',user:'Kullanıcı'}
  const fields={amount:'tutar',currency:'para birimi',both:'tutar+para birimi'}
  const detail=[meta.origin||'Ağsız VM · 127.0.0.1']
  if(meta.reason&&reasons[meta.reason])detail.push(reasons[meta.reason])
  if(meta.fields&&fields[meta.fields])detail.push(fields[meta.fields])
  source.textContent=detail.join(' · ')
  const extend=document.createElement('button')
  extend.textContent='Süreyi uzat'
  extend.onclick=async()=>{
    try{
      const r=await api({job:ref.job,rev:ref.rev,lock:ref.lock,action:'extend'})
      if(closed)return
      status.textContent=r.error?'Süre uzatılamadı · '+r.error:'Kontrol süresi uzatıldı · '+r.seconds+' sn'
    }catch{if(!closed)status.textContent='Süre uzatılamadı.'}
  }
  const exit=document.createElement('button')
  exit.textContent='Ekranı kapat'
  exit.onclick=()=>close()
  bar.append(source,extend,exit)
  document.body.classList.add('live')
  root.replaceChildren(bar,viewport,status,nav,text)
  viewport.scrollIntoView({block:'center'})
  let resolve,closed=false,watch,wake,activeUntil=0,queue=Promise.resolve(),backlog=0
  const done=new Promise(r=>resolve=r)
  function close(value){
    if(closed)return
    closed=true
    clearTimeout(watch)
    text.value=''
    image.data.fill(0)
    delta.fill(0)
    unpacked.fill(0)
    ctx.clearRect(0,0,1024,768)
    document.body.classList.remove('live')
    root.replaceChildren()
    removeEventListener('keydown',keyboard)
    removeEventListener('pagehide',hide)
    document.removeEventListener('visibilitychange',visibility)
    resolve(value)
  }
  const hide=()=>close()
  const visibility=()=>{if(document.hidden)close()}
  const input=path=>{
    if(closed||backlog>=16)return
    backlog++
    queue=queue.then(async()=>{
      if(closed)return
      const r=await api({...ref,action:'input',input:path})
      if(!r.sent)throw Error()
      activeUntil=Date.now()+450
      // Allow the guest to repaint once instead of requesting its old hover frame.
      if(wake){
        const request=wake
        setTimeout(()=>{if(request===wake)request()},36)
      }
      await new Promise(r=>setTimeout(r,60))
      backlog--
    }).catch(hide)
  }
  function keyboard(e){
    if(e.target===text){
      if(e.key==='Enter'){e.preventDefault();sendText()}
      return
    }
    if(e.ctrlKey||e.altKey||e.metaKey||e.repeat)return
    if(e.key==='Escape')return close()
    const key=({Enter:'Return',Backspace:'BackSpace',Tab:'Tab',' ':'space'})[e.key]||
      ({ArrowLeft:'Left',ArrowRight:'Right',ArrowDown:'Down',ArrowUp:'Up',PageUp:'Page_Up',PageDown:'Page_Down'})[e.key]||
      (keys.includes(e.key)&&e.key)
    if(key){e.preventDefault();input('key/'+key)}
  }
  addEventListener('keydown',keyboard)
  addEventListener('pagehide',hide)
  document.addEventListener('visibilitychange',visibility)
  let mode='point',from
  canvas.onclick=e=>{
    const r=canvas.getBoundingClientRect()
    const x=Math.floor((e.clientX-r.left)*1024/r.width)
    const y=Math.floor((e.clientY-r.top)*768/r.height)
    if(x<0||x>=1024||y<0||y>=768)return
    const at=x+'/'+y
    if(mode==='drag'&&!from){
      from=at
      status.textContent='Bırakılacak yeri seç.'
      return
    }
    input(mode+'/'+(from?from+'/':'')+at)
    from=undefined
    mode='point'
    status.textContent='Kontrol sende.'
  }
  function button(label,fn){
    const b=document.createElement('button')
    b.textContent=label
    b.onclick=fn
    nav.append(b)
  }
  for(const key of ['Tab','Return','space','BackSpace',...'1234567890'])
    button(({Return:'Enter',space:'Boşluk',BackSpace:'Sil'})[key]||key,()=>input('key/'+key))
  button('Yakınlaştır',()=>nav.querySelector('[aria-pressed]').setAttribute('aria-pressed',String(viewport.classList.toggle('zoom'))))
  nav.lastElementChild.setAttribute('aria-pressed','false')
  button('Yukarı',()=>input('scroll/240/320/up'))
  button('Aşağı',()=>input('scroll/240/320/down'))
  button('Sağ tık',()=>{mode='right';from=undefined;status.textContent='Sağ tık için bir yer seç.'})
  button('Sürükle',()=>{mode='drag';from=undefined;status.textContent='Önce alınacak öğeyi seç.'})
  button('Normal dokun',()=>{mode='point';from=undefined;status.textContent='Kontrol sende.'})
  button('Esc tuşu',()=>input('key/Escape'))

  function sendText(){
    const value=text.value
    if(!validText(value)){
      status.textContent='Türkçe harf, sayı, boşluk veya temel noktalama kullan. Gerçek bilgi girme.'
      return
    }
    text.value=''
    text.blur()
    input('text/'+value)
  }
  const send=document.createElement('button')
  send.textContent='Deneme metnini yaz'
  send.onclick=sendText
  root.append(send)
  async function frames(){
    let sequence=0
    while(!closed){
      watch=setTimeout(hide,5000)
      const r=await api({...ref,action:'frame'})
      if(closed)return
      if(r.preview)return close(r)
      if(!r.pixels)throw Error()
      const bytes=Uint8Array.from(atob(r.pixels),c=>c.charCodeAt(0))
      const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
      let n=0
      while(true){
        const {done,value}=await reader.read()
        if(closed)return
        if(done)break
        delta.set(value,n)
        n+=value.length
      }
      if(r.sequence!==sequence)throw Error()
      applyFrame(image.data,unindex(delta.subarray(0,n),unpacked),sequence++===0)
      ctx.putImageData(image,0,0)
      canvas.dataset.state=r.state
      clearTimeout(watch)
      await new Promise(r=>{
        const timer=setTimeout(r,Date.now()<activeUntil?12:180)
        wake=()=>{clearTimeout(timer);r()}
      })
      wake=undefined
    }
  }
  frames().catch(hide)
  return {close,done}
}
