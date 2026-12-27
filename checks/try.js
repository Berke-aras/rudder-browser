import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import {chromium} from 'playwright'
test('K15 clean launcher starts a single waiting job and removes the endpoint',{timeout:25000},async t=>{
  const proc=spawn('./Dümen.command',[],{stdio:['ignore','pipe','pipe']})
  const code=new Promise(r=>proc.once('close',r))
  let output=''
  const ready=new Promise(resolve=>proc.stdout.on('data',bytes=>{
    output+=bytes
    const url=output.match(/http:\/\/127\.0\.0\.1:\d+\/#[-0-9a-f]{36}/)?.[0]
    if(url)resolve(url)
  }))
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
  t.after(async()=>{if(proc.exitCode===null)proc.kill();await browser.close()})
  const link=await Promise.race([ready,code.then(()=>null)])
  assert.ok(link)
  assert.ok(!output.includes('#A-')&&!output.includes('#B-'))
  const page=await browser.newPage({viewport:{width:390,height:844}})
  await page.goto(link)
  await page.getByText(/Ajan A · Onay bekliyor/).waitFor({timeout:4000})
  await page.getByRole('button',{name:'İptal et',exact:true}).click()
  assert.equal(await code,0)
  assert.ok(output.includes('paylaşılmadan'))
  await assert.rejects(fetch(new URL(link).origin))
})
