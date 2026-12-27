import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createQueue,openQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'

async function fixture(t,driver=()=>true,now=Date.now,readInvoice){
  const dir=mkdtempSync(join(tmpdir(),'dumen-panel-'))
  const file=join(dir,'panel.db')
  let stop
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true})})
  async function start(){
    if(stop) await stop()
    const queue=(stop?openQueue:createQueue)(file,driver,now)
    const {server,keys}=panel(queue,readInvoice,now)
    await new Promise(r=>server.listen(0,'127.0.0.1',r))
    stop=async()=>{await new Promise(r=>server.close(r));queue.close()}
    const url='http://127.0.0.1:'+server.address().port
    async function call(role,body,origin=url){
      const res=await fetch(url+'/api',{method:'POST',headers:{Origin:origin,
        Authorization:'Bearer '+(keys[role]??role),'Content-Type':'application/json'},body:JSON.stringify(body)})
      assert.equal(res.headers.get('cache-control'),'no-store')
      return res.json()
    }
    return {dir,url,keys,call,start,list:async role=>(await call(role,{action:'list'})).jobs}
  }
  return start()
}
const ref=(action,{job,rev},extra={})=>({action,job,rev,...extra})
async function allow(f){
  const row=await f.call('A',{action:'enqueue'})
  const result=await f.call('operator',ref('approve',row,{recipe:'demo.send'}))
  assert.equal(result.permit,undefined)
  const [agent]=await f.list('A')
  assert.ok(agent.permit)
  return ref('act',agent,{permit:agent.permit,key:crypto.randomUUID(),recipe:agent.recipe})
}

test('K04 takeover revokes both paths, exclusive lock, expiry and restart',async t=>{
  let now=0
  const f=await fixture(t,()=>true,()=>now)
  const req=await allow(f)
  const watch=ref('observe',req,{permit:req.permit})
  assert.equal((await f.call('A',watch)).recipe,'demo.send')
  const take=()=>f.call('operator',ref('take',req))
  const results=await Promise.all([take(),take()])
  assert.equal(results.filter(x=>x.lock).length,1)
  const human=results.find(x=>x.lock)
  assert.equal((await f.list('operator'))[0].lock,undefined)
  assert.equal((await f.list('A'))[0].permit,undefined)
  for(const body of [req,watch])assert.equal((await f.call('A',body)).error,'stale_ref')
  assert.equal((await f.call('operator',ref('release',human,{lock:'wrong'}))).error,'denied')
  assert.equal((await f.call('operator',ref('approve',human,{recipe:'demo.send'}))).error,'busy')
  now=120000
  assert.equal((await f.call('operator',ref('release',human,{lock:human.lock}))).error,'stale_ref')
  await f.call('operator',ref('approve',(await f.list('A'))[0],{recipe:'demo.send'}))
  const [fresh]=await f.list('A')
  assert.notEqual(fresh.permit,req.permit)
  assert.equal((await f.call('A',{...req,rev:fresh.rev})).error,'scope_denied')
  const restored=await f.start()
  assert.equal((await restored.call(f.keys.A,{action:'list'})).error,'denied')
  assert.equal((await restored.call('A',{...req,rev:fresh.rev,permit:fresh.permit})).error,'stale_ref')
  assert.equal((await restored.list('A'))[0].state,'waiting')
  assert.deepEqual(await restored.list('B'),[])
})

test('K05 role boundaries, untrusted fields and driver failure stay private',async t=>{
  const secret=crypto.randomUUID()
  const f=await fixture(t,()=>{throw Error(secret)})
  const req=await allow(f)
  assert.deepEqual(await f.list('B'),[])
  for(const role of ['invalid','B','A']){
    const wrong=await f.call(role,{action:'list'},'https://example.invalid')
    assert.deepEqual(wrong,{error:'denied'})
  }
  for(const field of ['password','text','url','filename','owner','role']){
    assert.deepEqual(await f.call('A',{...req,[field]:secret}),{error:'schema'})
  }
  assert.deepEqual(await f.call('B',req),{error:'unknown'})
  assert.deepEqual(await f.call('B',ref('observe',req,{permit:req.permit})),{error:'unknown'})
  assert.deepEqual(await f.call('operator',req),{error:'denied'})
  assert.deepEqual(await f.call('A',ref('take',req)),{error:'denied'})
  const uncertain=await f.call('A',req)
  assert.equal(uncertain.state,'uncertain')
  assert.deepEqual(await f.call('B',req),{error:'unknown'})
  const resolve=ref('resolve',uncertain,{decision:'confirmed_absent'})
  assert.deepEqual(await f.call('A',resolve),{error:'denied'})
  assert.equal((await f.call('operator',resolve)).state,'cancelled')
  for(const role of ['A','B','operator'])
    assert.ok(!JSON.stringify([uncertain,await f.list(role)]).includes(secret))
  for(const path of readdirSync(f.dir))
    assert.ok(!readFileSync(join(f.dir,path)).includes(secret))
})
test('K04 cannot take during pending effect',async t=>{
  let release,started
  const ready=new Promise(r=>started=r)
  const f=await fixture(t,()=>new Promise(r=>{release=r;started()}))
  const req=await allow(f)
  const pending=f.call('A',req)
  await ready
  const [row]=await f.list('operator')
  const response=await f.call('operator',ref('take',row))
  release(true)
  assert.equal((await pending).state,'done')
  assert.equal(response.error,'invalid_transition')
})
test('K04 Chrome panel, three roles and manual handoff',{timeout:25000},async t=>{
  const f=await fixture(t)
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(()=>browser.close())
  async function open(role){
    const p=await browser.newPage({viewport:{width:390,height:844}})
    p.setDefaultTimeout(4000)
    await p.goto(f.url+'/#'+f.keys[role])
    await p.locator('#role').getByText(role==='operator'?'OPERATÖR':'AJAN '+role).waitFor()
    assert.equal(p.url(),f.url+'/')
    return p
  }
  const click=(p,name)=>p.getByRole('button',{name,exact:true}).click()
  const a=await open('A')
  await click(a,'Örnek iş ekle')
  await a.getByText('Onay bekliyor').waitFor()
  const b=await open('B')
  await b.getByText('Görüntülenecek iş yok.').waitFor()
  const op=await open('operator')
  await click(op,'Gönderime izin ver')
  await op.getByText(/Yetki verildi/).waitFor()
  await click(a,'Yenile')
  await a.getByText('Örnek gönderimi yap').waitFor()
  await click(op,'Devral')
  await op.getByText(/Operatörde/).waitFor()
  await click(a,'Örnek gönderimi yap')
  await a.getByText(/stale_ref/).waitFor()
  await click(op,'Kontrolü bırak')
  await click(op,'Arşivlemeye izin ver')
  await op.getByText(/Yetki verildi/).waitFor()
  await click(a,'Yenile')
  await click(a,'Örneği arşivle')
  await a.getByText('Tamamlandı').waitFor()
})

test('K06 panel approvals launch separate filtered Chrome sessions',{timeout:30000},async t=>{
  const {runDemo}=await import('../local/driver.js')
  const f=await fixture(t,runDemo)
  const first=await allow(f)
  const second=await f.call('B',{action:'enqueue'})
  assert.equal(second.state,'queued')
  assert.equal((await f.call('A',first)).state,'done')
  const [next]=await f.list('B')
  await f.call('operator',ref('approve',next,{recipe:'demo.archive'}))
  const [approved]=await f.list('B')
  const secondAct=ref('act',approved,{permit:approved.permit,recipe:approved.recipe,key:crypto.randomUUID()})
  assert.equal((await f.call('B',secondAct)).state,'done')
  assert.deepEqual(await f.list('A'),[{job:first.job,state:'done',rev:first.rev+2}])
})

test('K05 invoice preview is bound to a live operator lock and exact fields',async t=>{
  let now=0,resolve
  const pending=new Promise(r=>resolve=r)
  const f=await fixture(t,()=>true,()=>now,()=>pending)
  const row=await f.call('A',{action:'enqueue'})
  const op=body=>f.call('operator',body)
  const human=await op(ref('take',row))
  const preview=ref('preview',human,{lock:human.lock})
  const share=ref('share',human,{lock:human.lock,fields:'currency'})
  for(const cmd of [preview,share])assert.deepEqual(await f.call('A',cmd),{error:'denied'})
  assert.deepEqual(await op(share),{error:'denied'})
  const reading=op(preview)
  const released=await op(ref('release',human,{lock:human.lock}))
  resolve({amount:'420.00',currency:'TRY'})
  assert.deepEqual(await reading,{error:'stale_ref'})
  const next=await op(ref('take',released))
  const lock=next.lock
  assert.deepEqual(await op(ref('preview',next,{lock})),{preview:{amount:'420.00',currency:'TRY'}})
  assert.deepEqual(await op(ref('share',next,{lock,fields:'note'})),{error:'schema'})
  assert.deepEqual(await op(ref('share',next,{lock:human.lock,fields:'amount'})),{error:'denied'})
  now=120000
  assert.deepEqual(await op(ref('share',next,{lock,fields:'amount'})),{error:'stale_ref'})
  for(const role of ['A','B','operator'])assert.ok(!JSON.stringify(await f.list(role)).includes('420.00'))
})

test('K05 invalid invoice values fail closed',async t=>{
  const data={amount:'420.00',currency:'TRY'}
  const invalid=[{...data,note:'private'},{...data,amount:420},{...data,amount:'420.00 send'},
    {...data,currency:'arbitrary'},{currency:'TRY'}]
  const f=await fixture(t,()=>true,Date.now,()=>invalid.shift())
  const row=await f.call('A',{action:'enqueue'})
  const human=await f.call('operator',ref('take',row))
  for(let i=0;i<5;i++)assert.deepEqual(await f.call('operator',ref('preview',human,{lock:human.lock})),{error:'unavailable'})
})

test('K08 mobile panel previews and shares only currency',{timeout:30000},async t=>{
  const {readInvoice}=await import('../local/driver.js')
  const {connect}=await import('../local/client.js')
  const f=await fixture(t,()=>true,Date.now,readInvoice)
  const a=connect(f.url+'/#'+f.keys.A)
  const {job}=await a(['start'])
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:390,height:844}})
  page.setDefaultTimeout(12000)
  await page.goto(f.url+'/#'+f.keys.operator)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await click('Devral')
  await click('Örnek faturayı önizle')
  await page.getByText(/420\.00 TRY/).waitFor()
  assert.equal((await a(['peek',job])).result,undefined)
  await click('Yalnız para birimini paylaş')
  await page.getByText('Görüntülenecek iş yok.').waitFor()
  assert.deepEqual((await a(['peek',job])).result,{currency:'TRY'})
})

test('K09 operator sees wait status and byte counts without exposing them to agents',async t=>{
  const {connect}=await import('../local/client.js')
  const f=await fixture(t)
  const a=connect(f.url+'/#'+f.keys.A)
  const row=await a(['start'])
  const {job,rev}=row
  assert.deepEqual(await a(['peek',job,String(rev)]),{unchanged:true})
  const [op]=await f.list('operator')
  assert.deepEqual(op.reading,{calls:1,bytes:19,limit:12288,waiting:false})
  assert.deepEqual(await f.list('A'),[row])
  assert.deepEqual(await f.list('B'),[])
})

test('K12 extend is allowed for lock owner and paired phone, denied to agents',async t=>{
  let now=1000
  const f=await fixture(t,()=>true,()=>now)
  const row=await f.call('A',{action:'enqueue'})
  const key=await pair(f)
  const human=await f.call(key,ref('take',row))
  assert.ok(human.lock)
  assert.deepEqual(await f.call('A',ref('extend',human,{lock:human.lock})),{error:'denied'})
  assert.deepEqual(await f.call(key,ref('extend',human,{lock:'bad'})),{error:'denied'})
  for(let i=0;i<9;i++){
    now+=10000
    assert.equal((await f.call(key,{action:'pulse'})).phase,'connected')
  }
  const extended=await f.call(key,ref('extend',human,{lock:human.lock}))
  assert.equal(extended.state,'human')
  assert.equal(extended.seconds,120)
  const rel=await f.call('operator',ref('release',human,{lock:human.lock}))
  assert.equal(rel.state,'waiting')
  assert.equal((await f.call(key,ref('extend',human,{lock:human.lock}))).error,'stale_ref')
  assert.equal((await f.call('operator',ref('extend',rel,{lock:human.lock}))).error,'denied')
})

async function pair(f){
  const {invite}=await f.call('operator',{action:'invite'})
  const {key,code}=await f.call(invite,{action:'claim'})
  assert.equal((await f.call('operator',{action:'confirm',code})).phase,'connected')
  return key
}
test('K10 single-use invitation, two screens, origin, scope and restart',async t=>{
  let now=0
  const f=await fixture(t,()=>true,()=>now)
  const op=action=>f.call('operator',{action})
  for(const action of ['invite','halt','resume','revoke','pulse'])
    assert.deepEqual(await f.call('A',{action}),{error:'denied'})
  const stale=await op('invite')
  now=120000
  assert.equal((await f.call(stale.invite,{action:'claim'})).error,'denied')
  const {invite}=await op('invite')
  assert.equal((await f.call(invite,{action:'claim'},'https://example.invalid')).error,'denied')
  const claims=await Promise.all([1,2].map(()=>f.call(invite,{action:'claim'})))
  assert.equal(claims.filter(x=>x.error==='denied').length,1)
  const {key,code}=claims.find(x=>x.key)
  assert.ok(key&&code)
  assert.equal((await f.call(key,{action:'list'})).error,'denied')
  assert.equal((await f.call('operator',{action:'confirm',code:'wrong'})).error,'denied')
  assert.equal((await op('list')).device.code,code)
  assert.equal((await f.call('operator',{action:'confirm',code})).phase,'connected')
  assert.equal((await f.call(key,{action:'list'})).role,'phone')
  for(const action of ['invite','resume','enqueue','revoke'])
    assert.equal((await f.call(key,{action})).error,'denied')
  const row=await f.call('A',{action:'enqueue'})
  assert.equal((await f.call(key,ref('approve',row,{recipe:'demo.send'}))).error,'denied')
  const res=await fetch(f.url+'/agent',{method:'POST',headers:{Origin:f.url,Authorization:'Bearer '+key,
    'Content-Type':'application/json'},body:'["start"]'})
  assert.equal(res.status,403)
  const restored=await f.start()
  assert.equal((await restored.call(key,{action:'list'})).error,'denied')
})
test('K11 pulse loss or revocation drops lock, pending preview and late commands',async t=>{
  let now=0,start
  const f=await fixture(t,()=>true,()=>now,signal=>new Promise(resolve=>{
    start()
    signal.addEventListener('abort',()=>resolve({amount:'420.00',currency:'TRY'}))
  }))
  await f.call('A',{action:'enqueue'})
  for(const mode of ['loss','revoke','disconnect']){
    const key=await pair(f)
    const [row]=await f.list(key)
    const h=await f.call(key,ref('take',row))
    const started=new Promise(r=>start=r)
    const pending=f.call(key,ref('preview',h,{lock:h.lock}))
    await started
    if(mode==='loss')now+=12000
    if(mode==='revoke')await f.call('operator',{action:'revoke'})
    if(mode==='disconnect')await f.call(key,{action:'disconnect'})
    assert.equal((await f.call(key,{action:'pulse'})).error,'denied')
    assert.deepEqual(await pending,{error:'denied'})
    assert.equal((await f.list('operator'))[0].state,'waiting')
    assert.equal((await f.call(key,ref('share',h,{lock:h.lock,fields:'amount'}))).error,'denied')
  }
})
test('K12 limited session can stop queue, only operator may reopen',async t=>{
  const f=await fixture(t)
  const key=await pair(f)
  const row=await f.call('A',{action:'enqueue'})
  await f.call(key,ref('take',row))
  assert.deepEqual(await f.call(key,{action:'halt'}),{stopped:true,cancelled:1,inFlight:false})
  assert.equal((await f.call(key,{action:'list'})).error,'denied')
  const g=await f.start()
  assert.equal((await g.call('A',{action:'enqueue'})).error,'stopped')
  assert.equal((await g.call('operator',{action:'invite'})).error,'stopped')
  assert.equal((await g.call('operator',{action:'resume'})).stopped,false)
  assert.equal((await g.call('A',{action:'enqueue'})).state,'waiting')
})
test('K10 mobile Chrome rehearsal, explicit claim and confirmation, selected result',{timeout:25000},async t=>{
  const f=await fixture(t,()=>true,Date.now,()=>({amount:'420.00',currency:'TRY'}))
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(()=>browser.close())
  const op=await browser.newPage()
  const phone=await browser.newPage({viewport:{width:390,height:844}})
  for(const page of [op,phone])page.setDefaultTimeout(7000)
  const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
  await f.call('A',{action:'enqueue'})
  await op.goto(f.url+'/#'+f.keys.operator)
  await click(op,'Yerel cihaz eşle')
  const href=await op.locator('#device a').getAttribute('href')
  await phone.goto(f.url+href)
  await phone.getByText('Eşlemeyi başlat').waitFor()
  assert.equal(phone.url(),f.url+'/')
  assert.equal((await f.call('operator',{action:'list'})).device.phase,'invited')
  await click(phone,'Eşlemeyi başlat')
  await phone.getByText(/bu kodu doğrula/).waitFor()
  await click(op,'Yenile')
  await click(op,'Kod aynı, eşle')
  await click(phone,'Devral')
  await click(phone,'Örnek faturayı önizle')
  await click(phone,'Yalnız tutarı paylaş')
  await phone.getByText('Görüntülenecek iş yok.').waitFor()
  assert.equal((await f.list('A'))[0].state,'done')
  await click(op,'Eşlemeyi kaldır')
  await phone.getByText(/Bağlantı kapandı/).waitFor()
  assert.equal(await phone.locator('button').count(),0)
})

test('K11 connected screen discovers jobs without refresh and preserves current preview',{timeout:25000},async t=>{
  const f=await fixture(t,()=>true,Date.now,()=>({amount:'100.00',currency:'TRY'}))
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(()=>browser.close())
  const op=await browser.newPage()
  const phone=await browser.newPage({viewport:{width:360,height:740}})
  for(const page of [op,phone])page.setDefaultTimeout(8000)
  const click=(p,name)=>p.getByRole('button',{name,exact:true}).click()
  await op.goto(f.url+'/#'+f.keys.operator)
  await click(op,'Yerel cihaz eşle')
  await phone.goto(f.url+await op.locator('#device a').getAttribute('href'))
  await click(phone,'Eşlemeyi başlat')
  await phone.getByText(/bu kodu doğrula/).waitFor()
  await click(op,'Kod aynı, eşle')
  await phone.getByText('Görüntülenecek iş yok.').waitFor()
  await f.call('A',{action:'enqueue'})
  await click(phone,'Devral')
  await click(phone,'Örnek faturayı önizle')
  await phone.getByText(/100\.00 TRY/).waitFor()
  await f.call('B',{action:'enqueue'})
  await op.getByText(/Ajan B · Sırada/).waitFor()
  await click(phone,'Yalnız tutarı paylaş')
  await phone.getByText(/Ajan B · Onay bekliyor/).waitFor()
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})
