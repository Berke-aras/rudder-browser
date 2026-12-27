import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {documents,limit} from '../local/document.js'
import {documentDriver} from '../local/driver.js'

const read=()=>({amount:'420.00',currency:'TRY'})
const fake=()=>Buffer.from('%PDF-1.7\nsynthetic\n%%EOF\n')
function setup(t){
  let clock=0
  const now=()=>clock
  const dir=mkdtempSync(join(tmpdir(),'dumen-k13-'))
  const q=createQueue(join(dir,'queue.db'),()=>false,now)
  t.after(()=>{q.close();rmSync(dir,{recursive:true,force:true})})
  return {q,now,advance:ms=>clock+=ms}
}
async function take(q){
  const {job,rev}=q.enqueue('A','amount')
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,read)
  return {job,rev:h.rev,lock:h.lock}
}
test('K13 scope, MIME, size, content, ticket, expiry, lock revocation and single use',async t=>{
  const {q,now,advance}=setup(t)
  let attached=0,buffer
  const d=documents(q,{
    print:data=>{assert.deepEqual(data,{amount:'420.00'});buffer=fake();return buffer},
    attach:()=>{attached++;return true}
  },now)
  const ref=await take(q)
  const print={action:'print',...ref,fields:'amount'}
  assert.equal((await d.request({...print,fields:'amount,currency'})).error,'scope_denied')
  const attach={action:'attach',...ref,...await d.request(print)}
  for(const invalid of [{mime:'text/html'},{content:'QQ=='},{ticket:'x'},{job:crypto.randomUUID()},
    {lock:crypto.randomUUID()},{rev:ref.rev-1},{content:'X'.repeat(limit*2)}])
    assert.ok((await d.request({...attach,...invalid})).error)
  assert.equal(attached,0)
  assert.deepEqual(await d.request(attach),{attached:true})
  assert.ok(buffer.every(v=>v===0))
  assert.ok((await d.request(attach)).error)
  assert.equal(attached,1)
  const expired={...attach,...await d.request(print)}
  advance(60000)
  assert.ok((await d.request(expired)).error)
  assert.ok(buffer.every(v=>v===0))
  const old={...attach,...await d.request(print)}
  q.release(ref.job,ref.rev,ref.lock)
  assert.ok(buffer.every(v=>v===0))
  assert.ok((await d.request(old)).error)
})
test('K13 halt aborts print and suppresses late output',async t=>{
  const {q,now}=setup(t)
  let begin
  const started=new Promise(r=>begin=r)
  const d=documents(q,{print:(v,ticket,signal)=>new Promise(resolve=>{
    begin()
    signal.addEventListener('abort',()=>resolve(fake()))
  })},now)
  const ref=await take(q)
  const pending=d.request({action:'print',fields:'amount',...ref})
  await started
  q.halt()
  assert.deepEqual(await pending,{error:'denied'})
})
test('K13 Chrome creates an A4 PDF, operator selects it, fixed-name form accepts a copy',{timeout:30000},async t=>{
  const {q}=setup(t)
  const row=q.enqueue('A','currency')
  const {server,keys}=panel(q,read,Date.now,false,false,documentDriver)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(async()=>{await browser.close();server.closeAllConnections();server.close()})
  const page=await browser.newPage({viewport:{width:390,height:844}})
  page.setDefaultTimeout(8000)
  await page.goto(origin+'/#'+keys.operator)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await click('Devral')
  await click('Örnek faturayı önizle')
  await page.locator('summary').click()
  await click('PDF hazırla')
  const link=await page.locator('details a').getAttribute('href')
  const pdf=Buffer.from(link.split(',')[1],'base64')
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
  assert.ok(pdf.length<limit)
  const choose=buffer=>page.locator('input[type=file]').setInputFiles({name:'private-name.pdf',mimeType:'application/pdf',buffer})
  await choose(fake())
  await page.getByText(/Yalnız bu iş için/).waitFor()
  await choose(pdf)
  await page.getByText(/Dosya eşleşti/).waitFor()
  await click('Yerel deneme formuna yükle')
  await page.getByText(/yerel forma eklendi/).waitFor()
  assert.equal(q.agentPeek('A',row.job).result,undefined)
  assert.ok(!JSON.stringify(q.dashboard()).includes('private-name'))
  await click('Yalnız para birimini paylaş')
  await page.getByText('Görüntülenecek iş yok.').waitFor()
  assert.deepEqual(q.agentPeek('A',row.job).result,{currency:'TRY'})
})
