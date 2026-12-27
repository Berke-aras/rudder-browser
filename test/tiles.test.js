import test from 'node:test'
import assert from 'node:assert/strict'
import {pack,applyFrame,maxFrame} from '../public/tiles.js'

test('K02 complete frame and sparse updates preserve exact colors and boundaries',()=>{
  const raw=new Uint8Array(1024*768*4)
  const rgba=new Uint8ClampedArray(raw.length)
  const first=pack(raw)
  assert.equal(first.length,maxFrame)
  applyFrame(rgba,first,true)
  const next=raw.slice()
  for(const i of [0,124,128,1020,1024,4092,4096,raw.length-4])next.set([100,200,255,0],i)
  const delta=pack(next,raw)
  assert.ok(delta.length<4096)
  applyFrame(rgba,delta,false)
  const full=new Uint8ClampedArray(raw.length)
  applyFrame(full,pack(next),true)
  assert.deepEqual(rgba,full)
  assert.deepEqual([...rgba.slice(-4)],[255,200,100,255])
  const same=pack(next,next)
  assert.equal(same.length,3072)
  applyFrame(rgba,same,false)
  assert.deepEqual(rgba,full)
  assert.throws(()=>applyFrame(rgba,same,true))
  assert.throws(()=>applyFrame(rgba,delta.slice(0,-1),false))
  assert.throws(()=>applyFrame(rgba,new Uint8Array(3073),false))
  assert.throws(()=>pack(next.slice(1)))
})

test('K02 palette round trip preserves collisions, rejects malformed packet',async()=>{
  const {indexColors,unindex}=await import('../public/tiles.js')
  const pixels=new Uint8Array(1024*768*4)
  const out=new Uint8Array(maxFrame)
  for(let i=0;i<200000;i+=4){
    pixels[i]=(i>>3)%256
    pixels[i+1]=i%256
    pixels[i+2]=(i>>1)%256
  }
  const raw=pack(pixels)
  const compressed=indexColors(raw)
  assert.ok(compressed.length<raw.length/2)
  assert.deepEqual(unindex(compressed,out),raw)
  const broken=compressed.slice()
  broken[3072]=1
  assert.throws(()=>unindex(broken,out))
  assert.throws(()=>unindex(compressed.slice(0,3075),out))
})
