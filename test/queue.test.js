import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,renameSync,rmSync,readFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createQueue,openQueue} from '../local/queue.js'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'dumen-'))
  const file=join(dir,'jobs.db')
  const effects=join(dir,'effects')
  const queues=[]
  t.after(()=>{
    for(const q of queues)q.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {file,effects,open:(...args)=>{
    const q=(existsSync(file)?openQueue:createQueue)(file,...args)
    queues.push(q)
    return q
  }}
}
function authorized(q,row){
  const {job,rev,permit}=q.approve(row.job,row.rev,'demo.send')
  return {job,rev,permit,key:crypto.randomUUID(),recipe:'demo.send'}
}

test('K04 single writer, FIFO, expired and revoked approvals',async t=>{
  const {open}=fixture(t)
  let clock=0
  const q=open(()=>true,()=>clock)
  const first=q.enqueue(), second=q.enqueue()
  assert.throws(()=>open(()=>true),/unavailable/)
  assert.equal(q.approve(second.job,second.rev,'demo.send').error,'invalid_transition')
  const req=authorized(q,first)
  assert.equal((await q.act({...req,permit:crypto.randomUUID()})).error,'scope_denied')
  assert.equal((await q.act({...req,recipe:'demo.archive'})).error,'scope_denied')
  clock=120000
  assert.equal((await q.act(req)).error,'stale_ref')
  const again=authorized(q,q.peek(first.job))
  q.close()
  const restored=open(()=>true)
  assert.equal((await restored.act(again)).error,'stale_ref')
  const row=restored.peek(first.job)
  assert.equal(row.state,'waiting')
  restored.cancel(row.job,row.rev)
  assert.equal(restored.peek(second.job).state,'waiting')
})

test('K07 simultaneous duplicate, changed payload and replay after commit',async t=>{
  const {open}=fixture(t)
  let release, count=0
  const q=open(()=>{count++;return new Promise(r=>release=r)})
  const req=authorized(q,q.enqueue())
  const pending=q.act(req)
  assert.equal((await q.act(req)).state,'sending')
  assert.equal((await q.act({...req,recipe:'demo.archive'})).error,'key_conflict')
  assert.equal((await q.act({...req,job:crypto.randomUUID()})).error,'key_conflict')
  assert.equal(q.cancel(req.job,q.peek(req.job).rev).error,'invalid_transition')
  release(true)
  const done=await pending
  assert.equal(done.state,'done')
  q.close()
  assert.deepEqual(await open(()=>{count++}).act(req),done)
  assert.equal(count,1)
})

test('K07 lost response stops queue until manual reconciliation',async t=>{
  let count=0
  const q=fixture(t).open(()=>{count++;throw Error('synthetic-private')})
  const req=authorized(q,q.enqueue()), next=q.enqueue()
  const lost=await q.act(req)
  assert.equal(lost.state,'uncertain')
  assert.deepEqual(await q.act(req),lost)
  assert.equal((await q.act({...req,key:crypto.randomUUID(),rev:lost.rev})).error,'scope_denied')
  assert.equal(q.peek(next.job).state,'queued')
  assert.equal(q.resolve(req.job,lost.rev,'retry').error,'invalid_decision')
  assert.equal(q.resolve(req.job,lost.rev,'confirmed_sent').state,'done')
  assert.equal(q.peek(next.job).state,'waiting')
  assert.equal(count,1)
})

for(const phase of ['before','after']) test('K07 SIGKILL '+phase+' effect',async t=>{
  const {file,effects,open}=fixture(t)
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('../local/crash.js',import.meta.url)),file,effects,phase],{timeout:5000})
  assert.equal(child.signal,'SIGKILL',child.stderr.toString())
  let attempts=0
  const q=open(()=>{attempts++})
  const [row]=q.list()
  assert.equal(row.state,'uncertain')
  const request={job:row.job,rev:3,key:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',recipe:'demo.send',permit:crypto.randomUUID()}
  assert.deepEqual(await q.act(request),row)
  assert.equal(q.approve(row.job,row.rev,'demo.send').error,'invalid_transition')
  assert.equal(attempts,0)
  assert.equal(existsSync(effects)?readFileSync(effects,'utf8'):'',phase==='after'?'sent\n':'')
  assert.equal(q.resolve(row.job,row.rev,phase==='after'?'confirmed_sent':'confirmed_absent').state,phase==='after'?'done':'cancelled')
})

test('K07 missing storage before dispatch revokes approval',async t=>{
  const {file,open}=fixture(t)
  let calls=0
  const q=open(()=>{calls++;return true})
  const req=authorized(q,q.enqueue())
  renameSync(file,file+'.offline')
  await assert.rejects(q.act(req),/unavailable/)
  assert.equal(calls,0)
  renameSync(file+'.offline',file)
  assert.throws(()=>q.list(),/unavailable/)
  const restored=open(()=>true)
  assert.equal(restored.peek(req.job).state,'waiting')
  assert.equal((await restored.act(req)).error,'stale_ref')
})

test('K07 storage lost during effect leaves intent uncertain on recovery',async t=>{
  const {file,open}=fixture(t)
  let calls=0
  const q=open(()=>{calls++;renameSync(file,file+'.offline');return true})
  const req=authorized(q,q.enqueue())
  await assert.rejects(q.act(req),/unavailable/)
  renameSync(file+'.offline',file)
  const restored=open(()=>{calls++})
  assert.equal((await restored.act(req)).state,'uncertain')
  assert.equal(calls,1)
})

test('K07 recovery never creates a replacement database',t=>{
  const {file}=fixture(t)
  assert.throws(()=>openQueue(file,()=>true),/unavailable/)
  assert.equal(existsSync(file),false)
  const q=createQueue(file,()=>true)
  q.close()
  assert.throws(()=>createQueue(file,()=>true),{code:'EEXIST'})
})

test('K05 shared fields expire, never persist and unblock FIFO',async t=>{
  let now=0
  const f=fixture(t)
  const q=f.open(()=>true,()=>now)
  const first=q.enqueue('A'),second=q.enqueue('B')
  async function share(job,fields){
    const h=q.take(job,q.peek(job).rev)
    await q.preview(job,h.rev,h.lock,()=>({amount:'420.00',currency:'TRY'}))
    const done=q.share(job,h.rev,h.lock,fields)
    assert.equal(done.state,'done')
    assert.equal(q.share(job,h.rev,h.lock,fields).error,'stale_ref')
    return done
  }
  const done=await share(first.job,'currency')
  assert.deepEqual(q.agentPeek('A',first.job),{...done,result:{currency:'TRY'}})
  assert.equal(q.peek(second.job).state,'waiting')
  now=120000
  assert.deepEqual(q.agentPeek('A',first.job),done)
  const next=await share(second.job,'amount,currency')
  assert.deepEqual(q.agentPeek('B',second.job).result,{amount:'420.00',currency:'TRY'})
  q.close()
  for(const value of ['420.00','TRY'])assert.ok(!readFileSync(f.file).includes(value))
  assert.deepEqual(f.open(()=>true).agentPeek('B',second.job),next)
})

test('K09 wait honors lease expiration and shutdown',async t=>{
  let now=0
  const q=fixture(t).open(()=>true,()=>now)
  const {job,rev}=q.enqueue('A')
  const grant=q.approve(job,rev,'demo.send')
  now=119980
  const expired=q.agentWait('A',job,grant.rev,1)
  now=120000
  assert.deepEqual(await expired,{job,rev:grant.rev+1,state:'waiting'})
  const pending=q.agentWait('A',job,grant.rev+1,300)
  q.close()
  assert.deepEqual(await pending,{error:'unavailable'})
})

test('K09 charges successful reads only and persists counters without content',async t=>{
  const f=fixture(t)
  const q=f.open(()=>true)
  const row=q.enqueue('A')
  const {job,rev}=row
  const cancel=new AbortController()
  const pending=q.agentWait('A',job,rev,30,cancel.signal)
  cancel.abort()
  assert.deepEqual(await pending,{error:'unavailable'})
  assert.deepEqual(q.readUsage(job),{bytes:0,calls:0})
  assert.deepEqual(q.agentPeek('A',job,rev),{unchanged:true})
  const changed=q.cancel(job,rev)
  assert.deepEqual(await q.agentWait('A',job,rev,1),changed)
  const expected={bytes:19+Buffer.byteLength(JSON.stringify(changed)+'\n'),calls:2}
  assert.deepEqual(q.readUsage(job),expected)
  q.close()
  assert.deepEqual(f.open(()=>true).readUsage(job),expected)
})

test('K12 halt cancels entire backlog and erases shared results, even after restart',async t=>{
  const {open}=fixture(t)
  const q=open(()=>true)
  const {job,rev}=q.enqueue('A')
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'12.50',currency:'TRY'}))
  q.share(job,h.rev,h.lock,'amount')
  const first=q.enqueue('B')
  const grant=q.approve(first.job,first.rev,'demo.archive')
  const last=Array.from({length:55},()=>q.enqueue('A')).at(-1)
  const waiting=q.agentWait('A',last.job,last.rev,10,undefined,true)
  assert.equal(q.halt().cancelled,56)
  assert.equal((await waiting).state,'cancelled')
  assert.equal(q.agentPeek('A',job).result,undefined)
  assert.equal((await q.agentAct('B',first.job,grant.rev,'demo.archive')).error,'stale_ref')
  q.close()
  const restored=open(()=>true)
  assert.equal(restored.enqueue('A').error,'stopped')
  assert.deepEqual(restored.list(),[])
})
test('K12 halt signals running driver and preserves ambiguous effect',async t=>{
  const {open}=fixture(t)
  let stop
  const q=open(({signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{stop=true;resolve(false)})
  }))
  const req=authorized(q,q.enqueue())
  const pending=q.act(req)
  assert.equal(q.halt().inFlight,true)
  assert.ok(stop)
  assert.equal(q.resume().error,'busy')
  const row=await pending
  assert.equal(row.state,'uncertain')
  q.resume()
  assert.equal(q.enqueue().state,'queued')
  assert.deepEqual(await q.act(req),row)
})

test('K15 restart retires orphan MCP sessions without reviving grants',async t=>{
  const {open}=fixture(t)
  const q=open(()=>true)
  const old=q.enqueue('M-'+crypto.randomUUID(),'public')
  const own=q.enqueue('A','amount','login')
  q.close()
  const r=open(()=>true)
  assert.equal(r.peek(old.job).state,'cancelled')
  const current=r.peek(own.job)
  assert.equal(current.state,'waiting')
  assert.equal(r.approve(own.job,current.rev,'demo.send').error,'scope_denied')
  assert.deepEqual(r.dashboard()[0].scope,{fields:'amount',reason:'login'})
})

test('K01 K12 extend honors lock owner, expiry, and 10-minute ceiling',async t=>{
  let now=1000
  const {open}=fixture(t)
  const q=open(()=>true,()=>now)
  const {job,rev}=q.enqueue('A','both','challenge')
  const h=q.take(job,rev)
  assert.equal(q.extend(job,h.rev,'wrong-lock').error,'denied')
  // Extend in valid <= 2-minute steps until near the 10-minute ceiling
  for(const step of [100000,100000,100000,100000,100000,70000]){
    now+=step
    const res=q.extend(job,h.rev,h.lock)
    assert.equal(res.state,'human')
    assert.equal(res.seconds,Math.min(120,Math.ceil((1000+600000-now)/1000)))
  }
  // Past 10m ceiling: expired (auto-dropped on current(), rev incremented)
  now=1000+600000
  assert.equal(q.extend(job,h.rev,h.lock).error,'stale_ref')
  // After release, cannot extend
  const j2=q.enqueue('A')
  q.cancel(job,q.peek(job).rev)
  const h2=q.take(j2.job,q.peek(j2.job).rev)
  q.release(j2.job,h2.rev,h2.lock)
  assert.equal(q.extend(j2.job,q.peek(j2.job).rev,h2.lock).error,'denied')
})

test('K15 v1 migration retains halted state, v2 missing controls or future schema fail closed',async t=>{
  const {DatabaseSync}=await import('node:sqlite')
  for(const sql of ['DROP TABLE halt','DROP TABLE scopes','PRAGMA user_version=9']){
    const {open,file}=fixture(t)
    const q=open(()=>true)
    q.halt()
    q.close()
    const old=new DatabaseSync(file)
    old.exec('PRAGMA user_version=1')
    old.close()
    const migrated=open(()=>true)
    assert.equal(migrated.enqueue('A').error,'stopped')
    migrated.close()
    const db=new DatabaseSync(file)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2)
    db.exec(sql)
    db.close()
    assert.throws(()=>open(()=>true),/unavailable/)
  }
})
