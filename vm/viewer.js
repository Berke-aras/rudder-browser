const $=s=>document.querySelector(s)
const canvas=$('canvas'), ctx=canvas.getContext('2d'), image=ctx.createImageData(1024,768)
const secret=location.hash.slice(1), abort=new AbortController()
history.replaceState(null,'','/')
let lease, live=false, stream, queue=Promise.resolve()
function close(){
  live=false
  abort.abort()
  image.data.fill(0)
  ctx.clearRect(0,0,1024,768)
  delete canvas.dataset.state
  $('#stop').disabled=true
  $('nav').replaceChildren()
  $('#status').textContent='Ekran kapalı. Yeni oturum için terminalden tekrar başlat.'
}
async function post(path,key=lease){
  const r=await fetch('/'+path,{method:'POST',headers:{Authorization:'Bearer '+key},signal:abort.signal})
  if(!r.ok) throw Error()
  return r
}
function input(path){
  if(!live)return
  queue=queue.then(async()=>{
    await post(path)
    await new Promise(resolve=>setTimeout(resolve,55))
  }).catch(close)
}
canvas.onclick=e=>{
  const r=canvas.getBoundingClientRect()
  input('point/'+Math.floor((e.clientX-r.left)*1024/r.width)+'/'+Math.floor((e.clientY-r.top)*768/r.height))
}
const keys={Enter:'Return',' ':'space',Tab:'Tab',Backspace:'BackSpace'}
addEventListener('keydown',e=>{
  if(!live||e.ctrlKey||e.metaKey||e.altKey)return
  if(e.key==='Escape')return close()
  const key=keys[e.key]||(/^[0-9]$/.test(e.key)&&e.key)
  if(key){e.preventDefault();input('key/'+key)}
})
$('#stop').onclick=close
addEventListener('pagehide',close)
$('#take').onclick=async()=>{
  $('#take').disabled=true
  try{
    stream=(await post('take',secret)).body.getReader()
    let token=''
    while(token.length<37){
      const {done,value}=await stream.read()
      if(done)throw Error()
      token+=new TextDecoder().decode(value)
    }
    lease=token.trim()
    stream.read().then(close,close)
    live=true
    $('#stop').disabled=false
    $('#status').textContent='Kontrol sende · Ekrana tıkla veya Tab ve Enter kullan. Esc oturumu kapatır.'
    for(const key of ['Tab','Return','space','BackSpace',...'1234567890']){
      const b=document.createElement('button')
      b.textContent=({Return:'Enter',space:'Boşluk',BackSpace:'Sil'})[key]||key
      b.onclick=()=>input('key/'+key)
      $('nav').append(b)
    }
    while(live){
      const r=await post('frame')
      const reader=r.body.pipeThrough(new DecompressionStream('gzip')).getReader()
      const pixels=image.data
      let n=0
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        pixels.set(value,n)
        n+=value.length
      }
      if(n!==pixels.length||!live)throw Error()
      for(let i=0;i<n;i+=4){
        const blue=pixels[i]
        pixels[i]=pixels[i+2]
        pixels[i+2]=blue
        pixels[i+3]=255
      }
      ctx.putImageData(image,0,0)
      canvas.dataset.state=r.headers.get('X-Demo')
      await new Promise(resolve=>setTimeout(resolve,150))
    }
  }catch{close()}
}
