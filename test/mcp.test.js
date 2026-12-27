import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {setup} from '../test-support/agents.js'

function client(t,url,port){
  const child=spawn(process.execPath,['local/mcp.js',...(port?['--pair',String(port)]:[])],{stdio:['pipe','pipe','pipe','pipe']})
  const closed=new Promise(resolve=>child.once('close',resolve))
  let err='',buf='',id=0
  const replies=new Map()
  child.stderr.on('data',data=>err+=data)
  child.stdout.on('data',data=>{
    buf+=data
    while(buf.includes('\n')){
      const line=buf.slice(0,buf.indexOf('\n'))
      buf=buf.slice(line.length+1)
      assert.ok(!line.includes(url.split('#')[1])&&!line.includes('permit'))
      const reply=JSON.parse(line)
      assert.equal(reply.jsonrpc,'2.0')
      assert.ok(replies.has(reply.id),'unexpected or duplicate response')
      replies.get(reply.id)(reply)
      replies.delete(reply.id)
    }
  })
  child.stdio[3].end(port?'':url+'\n')
  t.after(async()=>{
    child.stdin.end()
    await closed
    assert.equal(err+buf,'')
  })
  const send=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
  async function rpc(method,params){
    const expected=++id
    const response=new Promise(resolve=>replies.set(expected,resolve))
    send({id:expected,method,params})
    const reply=await response
    assert.equal(reply.id,expected)
    return reply
  }
  async function init(){
    const hello=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}})
    assert.equal(hello.result.protocolVersion,'2025-11-25')
    assert.equal((await rpc('tools/list')).error.code,-32600)
    send({method:'notifications/initialized'})
    assert.deepEqual((await rpc('tools/list')).result.tools.map(x=>x.name),['dumen'])
  }
  async function call(...args){
    const {result}=await rpc('tools/call',{name:'dumen',arguments:{args:args.map(String)}})
    const text=result.content[0].text
    assert.ok(Buffer.byteLength(text)<2048)
    const data=JSON.parse(text)
    assert.equal(result.isError,!!data.error)
    return data
  }
  return {call,init,rpc,send,closed,child}
}

test('K08 two MCP sessions share CLI semantics and enforce human control',{timeout:10000},async t=>{
  const {url,q,cli,effects}=await setup(t)
  const a=client(t,url('A')),b=client(t,url('B'))
  await Promise.all([a.init(),b.init()])
  const {job,rev}=await a.call('start')
  assert.deepEqual(await a.call('list'),await cli('A','list'))
  assert.deepEqual(await b.call('peek',job),{error:'unknown'})
  assert.deepEqual(await a.call('peek',job,rev),{unchanged:true})
  const grant=q.approve(job,rev,'demo.send')
  assert.deepEqual(await a.call('peek',job),await cli('A','peek',job))
  const human=q.take(job,grant.rev)
  assert.deepEqual(await a.call('act',job,grant.rev,'demo.send'),{error:'stale_ref'})
  assert.deepEqual(await a.call('cancel',job,human.rev),{error:'busy'})
  const next=q.approve(job,q.release(job,human.rev,human.lock).rev,'demo.archive')
  const args=['act',job,next.rev,'demo.archive']
  assert.equal((await a.call(...args)).state,'done')
  assert.equal((await cli('A',...args)).state,'done')
  assert.equal(effects(),1)
  const other=await cli('B','start')
  const waiting=await b.call('yield',other.job,q.approve(other.job,other.rev,'demo.send').rev)
  assert.equal(waiting.state,'waiting')
  assert.equal((await b.call('cancel',other.job,waiting.rev)).state,'cancelled')
})

test('K08 malformed calls and notifications cannot enqueue',{timeout:5000},async t=>{
  const {url}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  a.send({method:'tools/call',params:{name:'dumen',arguments:{args:['start']}}})
  const bad=await a.rpc('tools/call',{name:'dumen',arguments:{args:['start'],role:'B'}})
  assert.equal(bad.result.isError,true)
  assert.deepEqual(await a.call('approve'),{error:'schema'})
  assert.deepEqual(await a.call('list'),{items:[]})
  a.child.stdin.end('x'.repeat(8193))
  assert.equal(await a.closed,1)
})

test('K08 operator and oversized credential fail closed',{timeout:5000},async t=>{
  const {url}=await setup(t)
  for(const value of [url('operator'),url('A')+' '.repeat(121)]){
    const c=client(t,value)
    c.child.stdin.end()
    assert.equal(await c.closed,1)
  }
})

test('K08 MCP to temporary Chrome, verified via CLI',{timeout:25000},async t=>{
  const {runDemo}=await import('../local/driver.js')
  const {url,cli,q}=await setup(t,runDemo)
  const a=client(t,url('A'))
  await a.init()
  const {job,rev}=await a.call('start')
  q.approve(job,rev,'demo.archive')
  const row=await a.call('peek',job)
  const result=await a.call('act',job,row.rev,row.recipe)
  assert.equal(result.state,'done')
  assert.deepEqual(await cli('A','peek',job),result)
  a.child.stdin.end()
  assert.equal(await a.closed,0)
})

test('K08 Chrome invoice preview to owner only via MCP and CLI',{timeout:25000},async t=>{
  const {readInvoice}=await import('../local/driver.js')
  const {url,cli,q}=await setup(t)
  const a=client(t,url('A')),b=client(t,url('B'))
  await Promise.all([a.init(),b.init()])
  const {job,rev}=await a.call('start')
  const h=q.take(job,rev)
  const preview=await q.preview(job,h.rev,h.lock,readInvoice)
  assert.deepEqual(preview,{preview:{amount:'420.00',currency:'TRY'}})
  assert.deepEqual(await a.call('peek',job),{job,rev:h.rev,state:'waiting'})
  assert.deepEqual(await cli('B','peek',job),{error:'unknown'})
  const done=q.share(job,h.rev,h.lock,'amount')
  const expected={...done,result:{amount:'420.00'}}
  assert.deepEqual(await a.call('peek',job),expected)
  assert.deepEqual(await cli('A','peek',job),expected)
  assert.deepEqual(await b.call('peek',job),{error:'unknown'})
  assert.deepEqual(await a.call('list'),{items:[done]})
  assert.deepEqual(await a.call('peek',job,done.rev),{unchanged:true})
})

function nextWait(q){
  return new Promise(resolve=>{
    const original=q.agentWait
    q.agentWait=(...args)=>{
      q.agentWait=original
      const pending=original(...args)
      resolve({pending})
      return pending
    }
  })
}

test('K09 one-shot CLI and MCP waits, ownership, ping, FIFO and summary only',{timeout:12000},async t=>{
  const {q,cli,url}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  const {job,rev}=q.enqueue('A')
  const other=q.enqueue('B')
  assert.deepEqual(await a.call('wait',other.job,other.rev),{error:'unknown'})
  assert.deepEqual(await cli('B','wait',job,rev),{error:'unknown'})
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'420.00',currency:'TRY'}))
  const started=nextWait(q)
  const first=a.call('wait',job,h.rev)
  await started
  assert.equal(q.dashboard()[0].reading.waiting,true)
  assert.deepEqual((await a.rpc('ping')).result,{})
  assert.deepEqual(await cli('A','wait',job,h.rev),{error:'busy'})
  const queued=nextWait(q)
  const second=cli('B','wait',other.job,other.rev)
  await queued
  const done=q.share(job,h.rev,h.lock,'amount')
  assert.deepEqual(await first,done)
  assert.deepEqual(await second,{job:other.job,state:'waiting',rev:other.rev+1})
  assert.deepEqual(await cli('A','wait',job,h.rev),done)
  assert.deepEqual(await a.call('wait',job,done.rev),{unchanged:true})
  assert.deepEqual((await a.call('peek',job)).result,{amount:'420.00'})
})

test('K09 MCP cancellation and EOF release HTTP waits without cancelling jobs',{timeout:8000},async t=>{
  const {q,url}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  const row=q.enqueue('A')
  for(const id of ['cancel','eof']){
    const started=nextWait(q)
    a.send({id,method:'tools/call',params:{name:'dumen',arguments:{args:['wait',row.job,String(row.rev)]}}})
    const {pending}=await started
    if(id==='cancel')a.send({method:'notifications/cancelled',params:{requestId:id}})
    else a.child.stdin.end()
    assert.deepEqual(await pending,{error:'unavailable'})
    assert.deepEqual(q.peek(row.job),row)
  }
  assert.equal(await a.closed,0)
})

test('K09 wait bounds and quiet timeout match across clients',{timeout:8000},async t=>{
  const {q,url,cli}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  const one=q.enqueue('A'),two=q.enqueue('B')
  for(const value of ['0','301','1.5','01','-5','1e2']){
    assert.deepEqual(await a.call('wait',one.job,one.rev,value),{error:'schema'})
  }
  const results=await Promise.all([a.call('wait',one.job,one.rev,1),cli('B','wait',two.job,two.rev,1)])
  assert.deepEqual(results,[{unchanged:true},{unchanged:true}])
})

test('K09 shared job read budget: CLI, MCP, no fields on overflow, cancellation remains available',{timeout:15000},async t=>{
  const {q,url,cli}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  const {job,rev}=q.enqueue('A')
  const approved=q.approve(job,rev,'demo.send')
  const safe={job,rev:approved.rev,state:'agent'}
  const row={...safe,recipe:'demo.send'}
  const bytes=Buffer.byteLength(JSON.stringify(row)+'\n')
  const calls=Math.floor(12288/bytes)
  for(let i=0;i<calls;i++)assert.deepEqual(q.agentPeek('A',job),row)
  const overflow={error:'budget_exceeded',...safe}
  assert.deepEqual(await cli('A','peek',job),overflow)
  assert.deepEqual(await a.call('peek',job),overflow)
  assert.deepEqual(await a.call('wait',job,rev),overflow)
  assert.deepEqual(await cli('B','peek',job),{error:'unknown'})
  assert.deepEqual(q.readUsage(job),{calls,bytes:calls*bytes})
  assert.equal((await a.call('cancel',job,approved.rev)).state,'cancelled')
})

test('K09 ready remains silent through operator takeover, release and preview',{timeout:8000},async t=>{
  const {q,url,cli}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  const {job,rev}=q.enqueue('A')
  const started=nextWait(q)
  const waiting=a.call('ready',job,rev)
  await started
  const first=q.take(job,rev)
  const release=q.release(job,first.rev,first.lock)
  const h=q.take(job,release.rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'420.00',currency:'TRY'}))
  assert.deepEqual((await a.rpc('ping')).result,{})
  assert.equal(q.dashboard()[0].reading.waiting,true)
  assert.equal(q.readUsage(job).calls,0)
  const done=q.share(job,h.rev,h.lock,'currency')
  assert.deepEqual(await waiting,done)
  assert.equal(q.readUsage(job).calls,1)
  assert.deepEqual(await cli('A','ready',job,rev),done)
  assert.deepEqual((await a.call('peek',job)).result,{currency:'TRY'})
  const next=q.enqueue('A')
  assert.deepEqual(await cli('A','ready',next.job,next.rev,1),{pending:true})
  assert.deepEqual(await a.call('ready',next.job,next.rev+1),{error:'stale_ref'})
  const active=nextWait(q)
  const approved=cli('A','ready',next.job,next.rev)
  await active
  const grant=q.approve(next.job,next.rev,'demo.send')
  assert.deepEqual(await approved,{job:next.job,rev:grant.rev,state:'agent'})
})

test('K09 no retries or leaked result during quiet ready timeout',{timeout:6000},async t=>{
  const {q,server,cli}=await setup(t)
  const {job,rev}=q.enqueue('A')
  let count=0
  server.on('request',()=>count++)
  const started=nextWait(q)
  const pending=cli('A','ready',job,rev,1)
  await started
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'420.00',currency:'TRY'}))
  assert.deepEqual(await pending,{pending:true})
  assert.equal(count,1)
  assert.deepEqual(q.readUsage(job),{bytes:17,calls:1})
  assert.equal(q.dashboard()[0].reading.waiting,false)
})

test('K09 MCP result waits once and returns only selected fields',{timeout:8000},async t=>{
  const {q,url}=await setup(t)
  const a=client(t,url('A')),b=client(t,url('B'))
  await Promise.all([a.init(),b.init()])
  const {job,rev}=q.enqueue('A')
  assert.deepEqual(await a.call('result',job),{error:'no_result'})
  assert.deepEqual(await a.call('result',job,rev,301),{error:'schema'})
  const started=nextWait(q)
  const output=a.call('result',job,rev)
  await started
  assert.deepEqual((await a.rpc('ping')).result,{})
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'12.50',currency:'TRY'}))
  q.share(job,h.rev,h.lock,'amount')
  assert.deepEqual(await output,{amount:'12.50'})
  assert.deepEqual(await a.call('result',job),{amount:'12.50'})
  assert.deepEqual(await b.call('result',job),{error:'unknown'})
})

test('K05 scoped read request limits sharing and cannot become a write',async t=>{
  const {q,url,cli}=await setup(t)
  const a=client(t,url('A'))
  await a.init()
  for(const args of [['amount','arbitrary'],['password'],['both','otp','extra']])
    assert.deepEqual(await a.call('start',...args),{error:'schema'})
  const {job,rev}=await a.call('start','currency','challenge')
  assert.deepEqual(q.dashboard()[0].scope,{fields:'currency',reason:'challenge'})
  assert.equal(q.dashboard('A')[0].scope,undefined)
  assert.deepEqual(q.approve(job,rev,'demo.send'),{error:'scope_denied'})
  const h=q.take(job,rev)
  await q.preview(job,h.rev,h.lock,()=>({amount:'1.25',currency:'TRY'}))
  for(const fields of ['amount','amount,currency'])
    assert.deepEqual(q.share(job,h.rev,h.lock,fields),{error:'scope_denied'})
  assert.equal(q.share(job,h.rev,h.lock,'currency').state,'done')
  assert.deepEqual(await a.call('result',job),{currency:'TRY'})
  assert.deepEqual(await cli('A','result',job),{currency:'TRY'})
  assert.deepEqual(await cli('B','result',job),{error:'unknown'})
  assert.equal((await cli('B','start','amount')).state,'waiting')
  assert.deepEqual(q.dashboard()[0].scope,{fields:'amount',reason:'user'})
})

test('K08 public MCP and CLI use fresh refs through a new tab and iframe, no raw DOM',{timeout:30000},async t=>{
  const {readPublic}=await import('../local/public-driver.js')
  const {url,q,cli}=await setup(t,undefined,readPublic)
  const a=client(t,url('A'))
  await a.init()
  const {job,rev}=await a.call('start','public')
  assert.equal(q.approve(job,rev,'demo.send').error,'scope_denied')
  assert.equal(q.take(job,rev).error,'scope_denied')
  assert.equal((await a.call('open',job,rev,'r1')).error,'stale_ref')
  assert.equal((await cli('B','open',job,rev)).error,'unknown')
  const home=await a.call('open',job,rev)
  assert.deepEqual(home.view.links,[['r1','Paketler'],['r2','Teslimat'],['r3','Faturam']])
  assert.ok(!JSON.stringify(home).includes('talimat'))
  const plans=await cli('A','open',job,rev,'r1')
  assert.equal(plans.view.page,'plans')
  assert.equal((await a.call('open',job,rev,'r2')).error,'stale_ref')
  const plus=await a.call('open',job,plans.rev,'r2')
  assert.equal(plus.view.price,'299.90 TRY')
  assert.equal((await a.call('open',job,plus.rev,'r2')).error,'scope_denied')
  const back=await a.call('open',job,plus.rev,'r1')
  const start=await a.call('open',job,back.rev,'r3')
  const iframe=await cli('A','open',job,start.rev,'r2')
  assert.equal(iframe.view.days,'3')
  assert.equal((await a.call('finish',job,iframe.rev)).state,'done')
  assert.equal(q.readUsage(job).calls,6)
})

test('K08 standard stdio pair needs explicit operator, fresh identity, EOF and revocation',{timeout:15000},async t=>{
  const {q,url,server}=await setup(t,undefined,undefined,true)
  const origin=new URL(url('A')).origin
  const control=async(role,body)=>(await fetch(origin+'/api',{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+url(role).split('#')[1],'Content-Type':'application/json'},body:JSON.stringify(body)})).json()
  async function join(){
    const c=client(t,url('operator'),server.address().port)
    await c.init()
    const {error,code}=await c.call('start')
    assert.equal(error,'pair_required')
    assert.match(code,/^[a-f0-9]{8}$/)
    assert.equal((await control('A',{action:'allowClient',code})).error,'denied')
    const list=await control('operator',{action:'list'})
    assert.ok(list.clients.some(x=>x.code===code&&!x.approved))
    assert.deepEqual(await control('operator',{action:'allowClient',code}),{approved:true})
    return {c,code}
  }
  const {c,code}=await join()
  assert.deepEqual(await c.call('list'),{items:[]})
  const {job,rev}=await c.call('start','amount','login')
  assert.equal(q.dashboard()[0].owner,code)
  assert.equal((await c.call('act',job,rev,'demo.send')).error,'denied')
  const other=await join()
  assert.deepEqual(await other.c.call('peek',job),{error:'unknown'})
  assert.deepEqual(await control('B',{action:'list'}),{role:'B',jobs:[]})
  const started=nextWait(q)
  const waiting=c.call('ready',job,rev)
  await started
  assert.deepEqual(await control('operator',{action:'dropClient',code}),{closed:true})
  assert.equal((await waiting).error,'denied')
  assert.deepEqual(await c.call('list'),{error:'denied'})
  assert.equal(q.peek(job).state,'cancelled')
  const live=await other.c.call('start')
  const h=q.take(live.job,live.rev)
  await q.preview(live.job,h.rev,h.lock,()=>({amount:'11.40',currency:'TRY'}))
  other.c.child.stdin.end()
  assert.equal(await other.c.closed,0)
  assert.equal(q.peek(live.job).state,'cancelled')
  assert.deepEqual((await control('operator',{action:'list'})).clients,[])
})
