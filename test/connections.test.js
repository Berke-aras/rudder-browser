import test from 'node:test'
import assert from 'node:assert/strict'
import {connections} from '../local/connections.js'
import {setup} from '../test-support/agents.js'
import {agentCommand} from '../local/agent.js'

test('K08 pairing is bounded, expires, revokes old waiting reads and does not recycle owners',async t=>{
  let now=0
  const {q}=await setup(t)
  const peers=connections(q,()=>now)
  t.after(()=>peers.close())
  const requests=Array.from({length:4},()=>peers.begin())
  assert.deepEqual(peers.begin(),{error:'busy'})
  for(const r of requests)assert.ok(!JSON.stringify(peers.list()).includes(r.key))
  now=120000
  assert.deepEqual(peers.list(),[])
  assert.equal(peers.decide(requests[0].code,true).error,'unknown')
  const fresh=peers.begin()
  const peer=peers.authenticate('Bearer '+fresh.key)
  assert.ok(peer&&!peer.approved)
  assert.equal(peers.authenticate('Bearer '+fresh.code),undefined)
  peers.decide(fresh.code,true)
  assert.equal(peers.decide(fresh.code,true).error,'denied')
  const {job,rev}=agentCommand(q,peer.owner,['start'])
  assert.deepEqual(q.approve(job,rev,'demo.send'),{error:'scope_denied'})
  const wait=agentCommand(q,peer.owner,['ready',job,String(rev)],peer.controller.signal)
  now+=1800000
  assert.equal(peers.authenticate('Bearer '+fresh.key),undefined)
  assert.deepEqual(await wait,{error:'unavailable'})
  assert.equal(q.peek(job).state,'cancelled')
  const next=peers.begin()
  peers.decide(next.code,true)
  const other=peers.authenticate('Bearer '+next.key)
  assert.notEqual(other.owner,peer.owner)
  assert.deepEqual(agentCommand(q,other.owner,['peek',job]),{error:'unknown'})
})

test('K10 pairing service off by default and access requires exact origin',async t=>{
  const base=await setup(t)
  const service=await setup(t,undefined,undefined,true)
  async function call(f,path,body,key,foreign=false){
    const origin=new URL(f.url('operator')).origin
    const response=await fetch(origin+path,{method:'POST',body:JSON.stringify(body),headers:{
      'Content-Type':'application/json',Origin:foreign?'https://example.invalid':origin,
      ...(key?{Authorization:'Bearer '+key}:{})
    }})
    return response.json()
  }
  assert.deepEqual(await call(base,'/connect',{action:'begin'}),{error:'denied'})
  assert.deepEqual(await call(service,'/connect',{action:'begin'},null,true),{error:'denied'})
  const {code,key}=await call(service,'/connect',{action:'begin'})
  assert.equal((await call(service,'/agent',['start'],key)).error,'pair_required')
  assert.deepEqual(await call(service,'/api',{action:'allowClient',code},key),{error:'denied'})
  const admin=service.url('operator').split('#')[1]
  assert.equal((await call(service,'/api',{action:'allowClient',code},admin)).approved,true)
  for(const action of ['sync','list','invite','halt','resume','enqueue'])
    assert.deepEqual(await call(service,'/api',{action},key),{error:'denied'})
  assert.equal((await call(service,'/agent',['start'],key)).state,'waiting')
  assert.equal((await call(service,'/api',{action:'halt'},admin)).stopped,true)
  assert.equal((await call(service,'/agent',['list'],key)).error,'denied')
  assert.equal((await call(service,'/connect',{action:'begin'})).error,'stopped')
})
