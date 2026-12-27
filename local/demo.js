// One isolated rehearsal. Never opens or modifies .runtime/panel.db.
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {panel} from './panel.js'
import {createQueue} from './queue.js'
import {connect} from './client.js'
import {approvedResult} from './result.js'
import {readPublic} from './public-driver.js'

const dir=mkdtempSync(join(tmpdir(),'dumen-demo-'))
let q,server,closed=false,expire
function close(){
  if(closed)return
  closed=true
  clearTimeout(expire)
  server?.close()
  server?.closeAllConnections()
  q?.close()
  rmSync(dir,{recursive:true,force:true})
}
for(const event of ['SIGINT','SIGTERM'])process.once(event,close)
try{
  q=createQueue(join(dir,'demo.db'),()=>false)
  const demo=panel(q,undefined,Date.now,true,false,undefined,readPublic)
  server=demo.server
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  const base='http://127.0.0.1:'+server.address().port+'/#'
  const call=connect(base+demo.keys.A)
  console.log('Dümen · Yerel prova\n\nÖrnek ajan geçici Chrome ile katalogdaki fatura bağlantısını açıyor…')
  const {job,rev}=await call(['start','public'])
  const home=await call(['open',job,String(rev)])
  const link=home.view?.links.find(([,name])=>name==='Faturam')
  if(!link)throw Error()
  const wall=await call(['open',job,String(rev),link[0]])
  if(wall.handoff!=='login')throw Error()
  console.log('Giriş gerektiği için ajan durdu. Beş dakika içinde bu Mac’te bağlantıyı aç. Paylaşma.\n')
  console.log(base+demo.keys.operator)
  console.log('\nDevral → Sanal ekranı aç → İçeride tekrar Devral → Örnek hesaba gir.')
  console.log('Yalnız 4826 ve örnek onay kutusunu kullan. Sonucu panelde seç.\nÇıkış için Ctrl+C.')
  expire=setTimeout(close,306000)
  const data=await approvedResult(call,['result',job,String(wall.rev),'300'])
  if(!closed){
    console.log(data.error?'Prova sonuç paylaşılmadan sonlandı.':'Ajanın alabildiği tek sonuç · '+JSON.stringify(data))
    if(!data.error)await new Promise(resolve=>setTimeout(resolve,1500))
  }
}catch{
  if(!closed){
    console.error('Prova başlatılamadı. Chrome, Node ve VM önbelleğini README.md ile kontrol et.')
    process.exitCode=1
  }
}finally{close()}
