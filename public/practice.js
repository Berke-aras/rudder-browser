const el=id=>document.getElementById(id)
el('sample').oninput=()=>{
  const ok=el('sample').value==='İğne Çöl ŞÜ'
  el('typing').textContent=ok?'Türkçe giriş tamamlandı':'Yazıyı kontrol et'
  document.title=ok?'DUMEN typed':'DUMEN practice'
}
const source=el('source')
source.onpointerdown=e=>{
  source.setPointerCapture(e.pointerId)
  source.onpointermove=event=>source.style.transform='translate('+(event.clientX-e.clientX)+'px,'+(event.clientY-e.clientY)+'px)'
  source.onpointerup=event=>{
    source.onpointermove=null
    source.style.transform=''
    const r=el('target').getBoundingClientRect()
    if(event.clientX>=r.left&&event.clientX<r.right&&event.clientY>=r.top&&event.clientY<r.bottom){
      document.title='DUMEN dragged'
      el('drag').textContent='Sürükleme tamamlandı'
    }
  }
}
addEventListener('scroll',()=>{
  if(el('end').getBoundingClientRect().bottom<=innerHeight)document.title='DUMEN scrolled'
})
el('close').onclick=()=>window.close()
