import {readPublic} from '../local/public-driver.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {connect} from '../local/client.js'
import {approvedResult} from '../local/result.js'

test('K03 K10–12 paired mobile viewport → offline VM → selected field',{timeout:65000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-vm-'))
  const q=createQueue(join(dir,'queue.db'),()=>false)
  const sdk=process.env.DUMEN_SDK==='1'
  let client
  const passkey=process.env.DUMEN_KEY==='1'
  const {server,keys}=panel(q,undefined,Date.now,true,passkey,undefined,readPublic,sdk)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(async()=>{
    await client?.close()
    q.close()
    server.closeAllConnections()
    server.close()
    await browser.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const agent=role=>connect(origin+'/#'+keys[role])
  const op=await browser.newPage()
  if(sdk){
    const {standardClient}=await import('./sdk/client.js')
    client=await standardClient(server.address().port,origin+'/#'+keys.operator,op)
  }
  const a=client?.call??agent('A'),b=agent('B')
  const catalog=process.env.DUMEN_CATALOG==='1'
  let {job,rev}=await a(catalog?['start','public']:['start','amount','login'])
  if(catalog){
    const home=await a(['open',job,String(rev)])
    assert.equal(home.view.page,'home')
    const wall=await a(['open',job,String(rev),'r3'])
    assert.equal(wall.handoff,'login')
    rev=wall.rev
    assert.deepEqual(await a(['open',job,String(rev)]),{error:'scope_denied'})
  }
  const args=['result',job,String(rev),'50']
  const result=sdk?a(args):approvedResult(a,args)
  const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  if(passkey)await ctx.credentials.install()
  const phone=await ctx.newPage()
  const click=(p,name)=>p.getByRole('button',{name,exact:true}).click({timeout:8000})
  if(sdk)await click(op,'Yenile')
  else await op.goto(origin+'/#'+keys.operator)
  await click(op,'Yerel cihaz eşle')
  await phone.goto(new URL(await op.locator('#device a').getAttribute('href'),origin).href)
  await click(phone,'Eşlemeyi başlat')
  if(passkey)await click(phone,'Test geçiş anahtarı oluştur')
  await phone.getByText(/bu kodu doğrula/).waitFor()
  await click(op,'Yenile')
  await click(op,'Kod aynı, eşle')
  await click(phone,'Devral')
  const start=Date.now()
  await click(phone,'Sanal ekranı aç')
  async function wait(state){
    await phone.locator('canvas[data-state="'+state+'"]').waitFor({timeout:state==='waiting'?35000:6500})
    t.diagnostic(state+' '+(Date.now()-start)+' ms')
  }
  await wait('waiting')
  await click(phone,'Yakınlaştır')
  await click(phone,'Yakınlaştır')
  if(process.env.DUMEN_CONTROLS==='1'){
    for(const key of ['Tab','Tab','Tab','Enter'])await phone.keyboard.press(key)
    await wait('practice')
    await phone.keyboard.press('Tab')
    await phone.locator('#jobs input').fill('İğne Çöl ŞÜ')
    await click(phone,'Deneme metnini yaz')
    await wait('typed')
    await click(phone,'Sürükle')
    await tapColor(phone,[255,153,68])
    await tapColor(phone,[85,170,255])
    await wait('dragged')
    await phone.keyboard.press('End')
    await wait('scrolled')
    await phone.keyboard.press('Tab')
    await phone.keyboard.press('Enter')
    await wait('waiting')
    q.halt()
    assert.deepEqual(await result,{error:'no_result'})
    return
  }
  if(process.env.DUMEN_TOUCH==='1')await touchTest(phone,t)
  for(const [state,keys] of [['human',['Tab','Enter']],['login',['Tab','Enter']],
    ['review',['Tab','4','8','2','6','Tab','Space','Tab','Enter']]]){
    for(const k of keys)await phone.keyboard.press(k)
    await wait(state)
    assert.equal((await a(['peek',job])).state,'waiting')
    assert.equal(q.dashboard()[0].reading.waiting,true)
    if(state==='login'&&process.env.DUMEN_REVOKE==='1'){
      const cut=Date.now()
      await click(op,'Eşlemeyi kaldır')
      await phone.getByText(/Bağlantı kapandı/).waitFor({timeout:6000})
      assert.equal(await phone.locator('canvas').count(),0)
      assert.equal(q.dashboard()[0].state,'waiting')
      assert.equal(q.dashboard()[0].reading.waiting,true)
      assert.equal((await a(['peek',job])).result,undefined)
      assert.equal((await a(['open',job,String(q.peek(job).rev)])).error,'scope_denied')
      t.diagnostic('Revocation until screen blank '+(Date.now()-cut)+' ms')
      q.halt()
      assert.deepEqual(await result,{error:'no_result'})
      return
    }
    if(state==='login'&&process.env.DUMEN_LOSS==='1'){
      const cut=Date.now()
      await phone.evaluate(()=>{
        const send=window.fetch
        window.fetch=(url,options)=>url==='/api'&&JSON.parse(options.body).action==='frame'
          ?new Promise(()=>{}):send(url,options)
      })
      await phone.getByText(/Ekran kapandı/).waitFor({timeout:9000})
      assert.equal(await phone.locator('canvas').count(),0)
      assert.equal(q.dashboard()[0].state,'waiting')
      assert.equal(q.dashboard()[0].reading.waiting,true)
      assert.equal((await a(['peek',job])).result,undefined)
      t.diagnostic('Frame loss until control released '+(Date.now()-cut)+' ms')
      q.halt()
      assert.deepEqual(await result,{error:'no_result'})
      return
    }
  }
  await phone.keyboard.press('Tab')
  await phone.keyboard.press('Enter')
  await phone.getByText(/Sanal makineden · 420.00 TRY/).waitFor({timeout:6500})
  assert.equal((await a(['peek',job])).result,undefined)
  assert.equal(await phone.getByRole('button',{name:'İkisini paylaş'}).count(),catalog?1:0)
  assert.equal(await phone.getByRole('button',{name:'Yalnız para birimini paylaş'}).count(),catalog?1:0)
  await click(phone,'Yalnız tutarı paylaş')
  assert.deepEqual(await result,{amount:'420.00'})
  assert.deepEqual(await b(['peek',job]),{error:'unknown'})
  assert.equal(q.dashboard().length,0)
})

// Measure touch dispatch through the panel until the guest changes state on canvas.
// Only the two synthetic, reversible buttons are targeted.
async function touchTest(page,t){
  const times=[]
  for(let i=0;i<30;i++){
    const target=i%2?'waiting':'human'
    const point=await page.evaluate(release=>{
      const c=document.querySelector('canvas')
      c.scrollIntoView({block:'center'})
      const r=c.getBoundingClientRect()
      const p=c.getContext('2d').getImageData(0,0,1024,768).data
      const [a,b,d]=release?[38,70,74]:[146,239,210]
      for(let y=0;y<740;y++){
        let n=0
        for(let x=0;x<1024;x++){
          const j=(y*1024+x)*4
          n=p[j]===a&&p[j+1]===b&&p[j+2]===d?n+1:0
          if(n===180)return {x:r.left+(x-70)*r.width/1024,y:r.top+(y+20)*r.height/768}
        }
      }
    },i%2)
    assert.ok(point,'missing demo button at '+i)
    const start=Date.now()
    await page.touchscreen.tap(point.x,point.y)
    await page.waitForFunction(expected=>document.querySelector('canvas')?.dataset.state===expected,
      target,{timeout:2500})
    times.push(Date.now()-start)
  }
  times.sort((a,b)=>a-b)
  t.diagnostic('30/30 touch transitions, p50 '+times[14]+' ms, p95 '+times[28]+' ms, max '+times[29]+' ms')
}

async function tapColor(page,rgb){
  const point=await page.evaluate(([r,g,b])=>{
    const c=document.querySelector('canvas')
    c.scrollIntoView({block:'center'})
    const box=c.getBoundingClientRect()
    const data=c.getContext('2d').getImageData(0,0,1024,768).data
    let x=0,y=0,count=0
    for(let i=0;i<data.length;i+=4){
      if(data[i]!==r||data[i+1]!==g||data[i+2]!==b)continue
      x+=(i/4)%1024
      y+=Math.floor(i/4096)
      count++
    }
    if(count>200)return [box.left+x/count*box.width/1024,box.top+y/count*box.height/768]
  },rgb)
  assert.ok(point)
  await page.touchscreen.tap(...point)
}
