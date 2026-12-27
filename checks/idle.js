// Real wall-clock acceptance probe. No browser, model or external network.
import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from '../test-support/agents.js'

test('K09 5 minutes idle: one CLI wait, one request, no retry',{timeout:320000},async t=>{
  const {cli,q,server}=await setup(t)
  const {job,rev}=q.enqueue('A')
  let count=0
  server.on('request',()=>count++)
  const start=Date.now()
  assert.deepEqual(await cli('A','wait',job,rev),{unchanged:true})
  const ms=Date.now()-start
  assert.ok(ms>=300000)
  assert.equal(count,1)
  t.diagnostic(ms+' ms, '+count+' panel request')
})
