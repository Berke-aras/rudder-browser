import test from 'node:test'
import assert from 'node:assert/strict'
import {cases,fixture} from '../checks/cases.js'
import {correct,median,report,samples} from '../checks/benchmark.js'

test('K09 scoring rejects extra, missing, wrong-type and unparseable fields',()=>{
  const expected={amount:'10.50',currency:'TRY'}
  assert.ok(correct('{"currency":"TRY","amount":"10.50"}',expected))
  for(const bad of ['not JSON','null','{"amount":"10.50"}','{"amount":10.5,"currency":"TRY"}',
    '{"amount":"10.50","currency":"TRY","note":"text"}'])assert.equal(correct(bad,expected),false)
  assert.equal(median([5,3,1,2]),2.5)
  assert.equal(median([3,2,1]),2)
  assert.deepEqual(report([{full:{n:10},compact:{n:4}}],'n'),{full:10,compact:4,reductionPercent:60})
})

test('K09 twenty distinct synthetic tasks, same schema and independent expected values',{timeout:25000},async()=>{
  const tasks=await samples()
  assert.equal(tasks.length,20)
  assert.equal(new Set(cases.map((_,i)=>fixture(i))).size,20)
  for(const {full,compact,expected} of tasks){
    const split='Araç yanıtı: '
    assert.equal(full.split(split)[0],compact.split(split)[0])
    const payload=JSON.parse(compact.split(split)[1]).content[0].text
    assert.deepEqual(JSON.parse(payload),expected)
    assert.ok(!compact.includes('Ödeme geçmişi'))
  }
})
