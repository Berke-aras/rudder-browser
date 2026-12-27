import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {createAuditLog,safeBrief} from '../local/metrics.js'

test('K09 queue stats expose only aggregate counts with no content or identifiers',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-met-'))
  const q=createQueue(join(dir,'q.db'),()=>true)
  const {server,keys}=panel(q,async()=>({amount:'150.00',currency:'TRY'}))
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  t.after(()=>{q.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})})

  const j1=q.enqueue('A','amount','login')
  const h=q.take(j1.job,j1.rev)
  await q.preview(j1.job,h.rev,h.lock,async()=>({amount:'150.00',currency:'TRY'}))
  q.share(j1.job,h.rev,h.lock,'amount')
  q.agentPeek('A',j1.job)
  const j2=q.enqueue('A','both','challenge')
  q.agentStop('A',j2.job,j2.rev,true)

  const stats=q.stats()
  assert.equal(stats.jobs,2)
  assert.equal(stats.states.done,1)
  assert.equal(stats.states.cancelled,1)
  assert.equal(stats.reasons.login,1)
  assert.equal(stats.reasons.challenge,1)
  assert.equal(stats.reads.jobs,1)
  assert.equal(stats.reads.totalCalls,1)
  assert.ok(stats.reads.totalBytes>0)
  assert.equal(stats.reads.medianBytes,stats.reads.totalBytes)
  const serialized=JSON.stringify(stats)
  assert.ok(!serialized.includes('150.00'))
  assert.ok(!serialized.includes(j1.job))

  // Stats API available to operator only, denied to agents
  const opStats=await fetch(origin+'/api',{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+keys.operator,'Content-Type':'application/json'},body:JSON.stringify({action:'stats'})})
  assert.equal(opStats.status,200)
  assert.equal((await opStats.json()).jobs,2)
  const agStats=await fetch(origin+'/api',{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+keys.A,'Content-Type':'application/json'},body:JSON.stringify({action:'stats'})})
  assert.equal(agStats.status,409)
})

test('K09 safeBrief rejects secrets, URLs, extra fields and invalid shapes',()=>{
  const job='11111111-2222-3333-4444-555555555555'
  const brief=safeBrief({job,rev:3,state:'done',scope:{fields:'amount',reason:'login'},result:{amount:'420.00'}})
  assert.equal(brief,'Dümen görevi 11111111 · durum=done · sürüm=3 · neden=login · alan=amount · sonuç={"amount":"420.00"}')
  assert.equal(safeBrief({job:'bad',rev:1,state:'waiting'}),null)
  assert.equal(safeBrief({job,rev:0,state:'waiting'}),null)
  assert.equal(safeBrief({job,rev:1,state:'waiting',result:{amount:'420.00',token:'secret'}}),null)
  assert.equal(safeBrief({job,rev:1,state:'waiting',result:{url:'https://evil.test'}}),null)
  assert.equal(safeBrief({job,rev:1,state:'waiting',scope:{fields:'all',reason:'login'}}),null)
  assert.equal(safeBrief({job,rev:1,state:'waiting',result:{currency:'USD'}}),null)
})

test('createAuditLog enforces strict zero-secret schema and 7-day retention',()=>{
  let clock=1700000000000
  const log=createAuditLog({now:()=>clock})
  const job='11111111-2222-3333-4444-555555555555'
  const base={job,client:'A',state:'done',durationMs:120,errorClass:null,bytes:764}
  assert.deepEqual(log.record(base),{ok:true})

  // Extra fields, free text errorClass, URL/canary, negative counts rejected.
  assert.deepEqual(log.record({...base,secret:'CANARY'}),{error:'schema'})
  assert.deepEqual(log.record({...base,errorClass:'https://evil.test CANARY'}),{error:'schema'})
  assert.deepEqual(log.record({...base,client:'root'}),{error:'schema'})
  assert.deepEqual(log.record({...base,durationMs:-1}),{error:'schema'})

  clock+=1000
  assert.deepEqual(log.record({...base,client:'operator',state:'cancelled',durationMs:240,errorClass:'stale_ref',bytes:20}),{ok:true})
  assert.deepEqual(log.summary(),{
    total:2,
    errorClasses:{stale_ref:1},
    medianDurationMs:180,
    medianBytes:392
  })

  // Advance past 7 days -> oldest entry purged.
  clock+=7*24*60*60*1000-500
  assert.equal(log.sweep().removed,1)
  assert.equal(log.entries().length,1)
  clock+=2000
  assert.equal(log.entries().length,0)
})
