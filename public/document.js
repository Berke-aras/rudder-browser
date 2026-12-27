// Keeps the chosen file local until it matches this preview's exact generated PDF.
export function addDocument(card,api,ref,fields){
  const details=document.createElement('details')
  const summary=document.createElement('summary')
  summary.textContent='Örnek PDF indir ve yüklemeyi dene'
  const note=document.createElement('p')
  note.textContent='Dosya yalnız sana verilir. Yalnızca bu işten indirdiğin örneği seç. Başka dosya gönderilmez.'
  const make=document.createElement('button')
  make.textContent='PDF hazırla'
  const area=document.createElement('div')
  details.append(summary,note,make,area)
  card.append(details)
  make.onclick=async()=>{
    make.disabled=true
    area.textContent='Belge hazırlanıyor…'
    try{
      const pdf=await api({action:'print',...ref,fields})
      if(!card.isConnected)return
      if(!pdf.ticket||pdf.mime!=='application/pdf')throw Error()
      const link=document.createElement('a')
      link.download='dumen-ornek.pdf'
      link.href='data:application/pdf;base64,'+pdf.content
      link.textContent='Örnek PDF’yi indir'
      const label=document.createElement('label')
      label.textContent='Aynı PDF’yi seç'
      const picker=document.createElement('input')
      picker.type='file'
      picker.accept='application/pdf'
      label.append(picker)
      const status=document.createElement('p')
      status.role='status'
      const submit=document.createElement('button')
      submit.textContent='Yerel deneme formuna yükle'
      submit.disabled=true
      area.replaceChildren(link,label,status,submit)
      let verified
      picker.onchange=async()=>{
        submit.disabled=true
        verified=undefined
        const file=picker.files[0]
        status.textContent='Yalnız bu iş için hazırlanan PDF kabul edilir.'
        if(!file||file.type!==pdf.mime||file.size>192*1024)return
        try{
          const bytes=new Uint8Array(await file.arrayBuffer())
          if(file!==picker.files[0])return
          const expected=atob(pdf.content)
          if(bytes.length!==expected.length||!bytes.every((v,i)=>v===expected.charCodeAt(i)))return
          verified=file
          submit.disabled=false
          status.textContent='Dosya eşleşti. Yerel formda orijinal ad kullanılmayacak.'
        }catch{status.textContent='Dosya okunamadı.'}
      }
      submit.onclick=async()=>{
        if(!verified||verified!==picker.files[0])return
        submit.disabled=picker.disabled=true
        try{
          const result=await api({action:'attach',...ref,ticket:pdf.ticket,mime:pdf.mime,content:pdf.content},'/file')
          if(!result.attached)throw Error()
          area.textContent='Örnek PDF yerel forma eklendi. Ajan dosyayı alamaz.'
        }catch{area.textContent='Dosya eklenemedi veya süre doldu.'}
        make.disabled=false
      }
    }catch{
      area.textContent='Belge hazırlanamadı. Kontrol süresini doğrula.'
      make.disabled=false
    }
  }
}
