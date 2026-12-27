import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'

test('K10 localhost virtual WebAuthn registration and fresh assertion per take',{timeout:30000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-key-'))
  const q=createQueue(join(dir,'queue.db'),()=>false)
  const row=q.enqueue('A','amount','login')
  const {server,keys}=panel(q,undefined,Date.now,false,true)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  const mobile='http://localhost:'+server.address().port
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(async()=>{
    await browser.close()
    server.closeAllConnections()
    server.close()
    q.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const op=await browser.newPage()
  const ctx=await browser.newContext({viewport:{width:390,height:844}})
  await ctx.credentials.install()
  const phone=await ctx.newPage()
  const click=(page,name)=>page.getByRole('button',{name,exact:true}).click({timeout:7000})
  await op.goto(origin+'/#'+keys.operator)
  await click(op,'Yerel cihaz eşle')
  const link=await op.locator('#device a').getAttribute('href')
  assert.ok(link.startsWith(mobile+'/#pair-'))
  await phone.goto(link)
  await phone.evaluate(()=>{
    const send=window.fetch
    window.fetch=async(path,options)=>{
      const body=JSON.parse(options.body)
      if(body.action==='pulse')window.auth=options.headers
      if(path==='/proof'&&body.action==='verify')window.lastProof=options
      return send(path,options)
    }
  })
  await click(phone,'Eşlemeyi başlat')
  await click(phone,'Test geçiş anahtarı oluştur')
  await phone.getByText(/bu kodu doğrula/).waitFor({timeout:6000})
  const replay=()=>phone.evaluate(async()=> (await fetch('/proof',window.lastProof)).status)
  assert.equal(await replay(),409)
  await click(op,'Yenile')
  await click(op,'Kod aynı, eşle')
  await phone.getByText('Devral',{exact:true}).waitFor({timeout:7000})
  const bypass=await phone.evaluate(async({job,rev})=>{
    const res=await fetch('/api',{method:'POST',headers:window.auth,body:JSON.stringify({action:'take',job,rev})})
    return res.status
  },row)
  assert.equal(bypass,409)
  assert.equal(q.dashboard()[0].state,'waiting')
  await click(phone,'Devral')
  await phone.getByText('Kontrolü bırak').waitFor({timeout:6000})
  assert.equal(q.dashboard()[0].state,'human')
  await click(phone,'Kontrolü bırak')
  await phone.getByText('Devral',{exact:true}).waitFor()
  assert.equal(await replay(),409)
  assert.equal(q.dashboard()[0].state,'waiting')
  await click(phone,'Devral')
  await phone.getByText('Kontrolü bırak').waitFor({timeout:6000})
  await click(op,'Eşlemeyi kaldır')
  await op.getByText('Yerel cihaz eşle',{exact:true}).waitFor()
  assert.equal(await replay(),403)
  assert.equal(q.dashboard()[0].state,'waiting')
})
