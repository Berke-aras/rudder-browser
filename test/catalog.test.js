import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from '../test-support/agents.js'
import {publicView,target} from '../local/catalog.js'
import {fixture,readPublic} from '../local/public-driver.js'

test('K08 scope and fixed command grammar, public browsing opt-in only',async t=>{
  const {cli}=await setup(t)
  assert.deepEqual(await cli('A','start','public'),{error:'scope_denied'})
  const {job,rev}=await cli('A','start')
  for(const value of ['javascript:alert(1)','r4','r1/','http://site.test','__proto__'])
    assert.deepEqual(await cli('A','open',job,rev,value),{error:'schema'})
  assert.deepEqual(await cli('A','finish',job,rev),{error:'scope_denied'})
})
test('K08 invalid field and forged next-page metadata never reach agent',async t=>{
  const {cli}=await setup(t,undefined,()=>({page:'home',links:[['r1','private']]}))
  const {job,rev}=await cli('A','start','public')
  assert.deepEqual(await cli('A','open',job,rev),{error:'unavailable'})
  assert.equal(publicView('basic','1.00 TRY transfer'),undefined)
  assert.equal(publicView('__proto__'),undefined)
  assert.equal(target('home','r0'),undefined)
})
test('K06 changed destination or label stops before following any link',async()=>{
  for(const [old,next] of [['/plans','http://invalid.test/'],['Paketler','Özel veri']]){
    const calls=[]
    await assert.rejects(readPublic({page:'home',ref:'r1',signal:new AbortController().signal},
      id=>{calls.push(id);return fixture(id)?.replace(old,next)}))
    assert.ok(!calls.includes('plans'))
  }
})
test('K08 cancellation aborts an outstanding browser read and prevents late output',async t=>{
  const {q}=await setup(t)
  const {job,rev}=q.enqueue('A','public')
  let aborted=false
  const pending=q.browse('A',job,rev,undefined,({signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve(publicView('home'))})
  }))
  assert.deepEqual(await q.browse('A',job,rev,undefined,()=>{}),{error:'busy'})
  q.agentStop('A',job,rev,true)
  assert.ok(aborted)
  assert.equal((await pending).error,'stale_ref')
  assert.equal(q.readUsage(job).calls,0)
})
test('K08 eight reads maximum, stale ref checks, public to human transition is one way',async t=>{
  const {q}=await setup(t)
  const read=({page,ref})=>target(page,ref)==='login'?{handoff:'login'}:publicView(page)
  const {job,rev}=q.enqueue('A','public')
  for(let i=0;i<8;i++)assert.equal((await q.browse('A',job,rev,undefined,read)).view.page,'home')
  assert.deepEqual(await q.browse('A',job,rev,undefined,read),{error:'budget_exceeded'})
  q.finishPublic('A',job,rev)
  const row=q.enqueue('A','public')
  await q.browse('A',row.job,row.rev,undefined,read)
  const wall=await q.browse('A',row.job,row.rev,'r3',read)
  assert.equal(wall.handoff,'login')
  assert.equal((await q.browse('A',row.job,wall.rev,undefined,read)).error,'scope_denied')
  assert.equal(q.approve(row.job,wall.rev,'demo.send').error,'scope_denied')
  assert.equal(q.finishPublic('A',row.job,wall.rev).error,'scope_denied')
  assert.equal(q.take(row.job,wall.rev).state,'human')
})
test('K03 synthetic challenge wall hands off one-way without retrying',async t=>{
  const {q}=await setup(t)
  const {job,rev}=q.enqueue('A','public')
  await q.browse('A',job,rev,undefined,readPublic)
  const plans=await q.browse('A',job,rev,'r1',readPublic)
  assert.equal(plans.view.page,'plans')
  const basic=await q.browse('A',job,plans.rev,'r1',readPublic)
  assert.equal(basic.view.page,'basic')
  assert.equal(basic.view.links[1][1],'Doğrulama')
  const wall=await q.browse('A',job,basic.rev,'r2',readPublic)
  assert.equal(wall.handoff,'challenge')
  assert.equal(publicView('challenge'),undefined)
  assert.deepEqual(q.dashboard()[0].scope,{fields:'both',reason:'challenge'})
  assert.equal((await q.browse('A',job,wall.rev,undefined,readPublic)).error,'scope_denied')
  assert.equal(q.approve(job,wall.rev,'demo.send').error,'scope_denied')
  assert.equal(q.finishPublic('A',job,wall.rev).error,'scope_denied')
  assert.equal(q.take(job,wall.rev).state,'human')
})
