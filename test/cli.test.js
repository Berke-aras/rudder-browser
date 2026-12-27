import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from '../test-support/agents.js'
import {compactPage} from '../local/agent.js'

test('K08 two CLI processes, takeover, role denial, scoped replay',async t=>{
  const {cli,q,operator,effects,sizes}=await setup(t)
  assert.equal(await operator(),403)
  assert.deepEqual(await cli('operator','start'),{error:'denied'})
  const {job,rev}=await cli('A','start')
  assert.deepEqual(await cli('B','peek',job),{error:'unknown'})
  assert.deepEqual(await cli('B','list'),{items:[]})
  assert.deepEqual(await cli('A','peek',job,rev),{unchanged:true})
  const first=q.approve(job,rev,'demo.send')
  const old=await cli('A','peek',job,rev)
  assert.equal(old.recipe,'demo.send')
  const human=q.take(job,first.rev)
  assert.deepEqual(await cli('A','act',job,old.rev,old.recipe),{error:'stale_ref'})
  assert.deepEqual(await cli('A','cancel',job,human.rev),{error:'busy'})
  const released=q.release(job,human.rev,human.lock)
  const next=q.approve(job,released.rev,'demo.archive')
  assert.deepEqual(await cli('A','act',job,next.rev,'demo.send'),{error:'scope_denied'})
  const act=role=>cli(role,'act',job,next.rev,'demo.archive')
  assert.deepEqual(await act('B'),{error:'unknown'})
  assert.equal((await act('A')).state,'done')
  assert.equal((await act('A')).state,'done')
  assert.equal(effects(),1)
  t.diagnostic('start, unchanged, approved peek, done (UTF-8 bytes): '+[sizes[1],sizes[4],sizes[5],sizes.at(-1)].join(', '))
})

test('K08 yield, cancel, schema and owner cursor',async t=>{
  const {cli,q}=await setup(t)
  const {job,rev}=await cli('B','start')
  const grant=q.approve(job,rev,'demo.send')
  const waiting=await cli('B','yield',job,grant.rev)
  assert.equal(waiting.state,'waiting')
  assert.equal((await cli('B','cancel',job,waiting.rev)).state,'cancelled')
  assert.equal((await cli('A','list',job)).error,'unknown')
  assert.equal((await cli('A','approve',job,1)).error,'schema')
  assert.equal((await cli('B','peek',job,'01')).error,'schema')
})

test('K09 list stays within 2048 bytes and paginates without drops',async t=>{
  const {cli,q,sizes}=await setup(t)
  const expected=Array.from({length:55},()=>q.enqueue('A').job)
  const seen=[]
  let cursor
  do{
    const page=await cli('A','list',...cursor?[cursor]:[])
    assert.ok(page.items.length>0&&page.items.length<=40)
    seen.push(...page.items.map(r=>r.job))
    cursor=page.cursor
    assert.ok(seen.length<=55)
  }while(cursor)
  assert.deepEqual(seen,expected)
  t.diagnostic('55 rows, UTF-8 bytes by page: '+sizes.join(', '))
  const rows=[{job:'ş',text:'İstanbul 🔒'}]
  const exact=Buffer.byteLength(JSON.stringify({items:rows})+'\n')
  assert.deepEqual(compactPage(rows,exact),{items:rows})
  assert.deepEqual(compactPage(rows,exact-1),{error:'budget_exceeded'})
})

test('K08 real CLI to panel to temporary Chrome and back',{timeout:25000},async t=>{
  const {runDemo}=await import('../local/driver.js')
  const {cli,q}=await setup(t,runDemo)
  const {job,rev}=await cli('A','start')
  q.approve(job,rev,'demo.archive')
  const row=await cli('A','peek',job)
  const result=await cli('A','act',job,row.rev,row.recipe)
  assert.equal(result.state,'done')
  assert.deepEqual(await cli('A','peek',job),result)
  assert.deepEqual(await cli('B','peek',job),{error:'unknown'})
})

test('K09 manual handoff only prints approved values, no UUID or metadata',async t=>{
  const {cli,q}=await setup(t)
  const {job,rev}=q.enqueue('A')
  assert.deepEqual(await cli('A','result',job),{error:'no_result'})
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'420.00',currency:'TRY'}))
  assert.deepEqual(await cli('A','result',job),{error:'no_result'})
  q.share(job,h.rev,h.lock,'amount')
  assert.deepEqual(await cli('A','result',job,rev,1),{amount:'420.00'})
  assert.deepEqual(await cli('A','result',job),{amount:'420.00'})
  assert.deepEqual(await cli('B','result',job),{error:'unknown'})
  assert.deepEqual(await cli('A','result',job,'note'),{error:'schema'})
  const next=q.enqueue('A')
  q.cancel(next.job,next.rev)
  assert.deepEqual(await cli('A','result',next.job,next.rev),{error:'no_result'})
})
