import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createTask} from '../controller.js'
import {demo} from '../server.js'

const a = crypto.randomUUID(), b = crypto.randomUUID()
test('K04 single owner, stale references, cancellation',()=>{
  const t = createTask()
  assert.equal(t.handle('take',a,1).state,'human')
  assert.equal(t.handle('take',b,1).error,'stale_ref')
  assert.equal(t.handle('verify',b,2).error,'busy')
  assert.equal(t.handle('share',a,2).error,'invalid_transition')
  assert.equal(t.handle('cancel',a,2).state,'cancelled')
  assert.equal(t.handle('take',b,3).error,'invalid_transition')
  assert.equal(t.agent().result,undefined)
})
test('K11 expired lease cannot share or resume automatically',()=>{
  let time = 0
  const t = createTask(()=>time)
  t.handle('take',a,1)
  t.handle('verify',a,2)
  time = 120000
  assert.equal(t.handle('share',a,3).error,'stale_ref')
  assert.equal(t.agent().state,'waiting')
  assert.equal(t.handle('take',b,4).state,'human')
  time = 600000
  assert.equal(t.agent().state,'expired')
})
test('K12 release revokes old owner',()=>{
  const t = createTask()
  t.handle('take',a,1)
  t.handle('release',a,2)
  t.handle('take',b,3)
  assert.equal(t.handle('verify',a,4).error,'busy')
})
async function setup(t) {
  const {server,key} = demo()
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  return {base,key}
}
test('K10 reject untrusted origin, missing key and extra fields',async t=>{
  const {base,key}=await setup(t)
  const post=async(origin,auth,extra={})=>(await fetch(base+'/control',{method:'POST',
    headers:{origin,authorization:'Bearer '+auth,'content-type':'application/json'},
    body:JSON.stringify({client:a,action:'take',rev:1,...extra})})).status
  assert.equal(await post('https://example.invalid',key),403)
  assert.equal(await post(base,'invalid'),403)
  assert.equal(await post(base,key,{password:'synthetic'}),400)
  assert.equal(await post(base,key,{x:'x'.repeat(513)}),413)
})
test('K03 K05 K12 synthetic popup, review, explicit release of two fields',async t=>{
  const {base,key}=await setup(t)
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:390,height:844}})
  page.setDefaultTimeout(5000)
  const agent=async()=> (await fetch(base+'/agent')).json()
  const click=(p,name)=>p.getByRole('button',{name}).click()
  await page.goto(base+'/#'+key)
  await click(page,'Devral')
  await page.getByText('Kontrol sende').waitFor()
  assert.equal(page.url(),base+'/')
  const other=await browser.newPage()
  await other.goto(base+'/#'+key)
  await other.getByText('Başka bir pencere devraldı').waitFor({timeout:5000})
  const opened=page.waitForEvent('popup')
  await click(page,'Örnek hesaba gir')
  const login=await opened
  login.setDefaultTimeout(5000)
  await click(login,'Girişi tamamla')
  await login.getByRole('alert').getByText(/kontrol et/).waitFor()
  await login.getByLabel('Deneme kodu').fill('4826')
  await login.getByRole('checkbox').check()
  assert.deepEqual(await agent(),{state:'waiting'})
  await click(login,'Girişi tamamla')
  await page.getByText('420.00 TRY').waitFor()
  assert.deepEqual(await agent(),{state:'waiting'})
  await click(page,'Sonucu paylaş')
  await page.getByText('Sonuç paylaşıldı').waitFor()
  assert.deepEqual(await agent(),{state:'done',rev:4,result:{amount:'420.00',currency:'TRY'}})
})
