import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {chromium} from 'playwright'
import {authorize,labGateway} from '../local/egress.js'

const v4='192.0.2.10',v6='2001:db8::10'
const site='http://site.test/'
test('K06 exact authority and mixed DNS fail closed',async()=>{
  for(const raw of ['https://site.test/','http://site.test:8080/','http://site.test@other.test/',
    'http://site.test.other.test/','http://127.1/','http://[::1]/','file:///tmp','http://site.test./']){
    assert.equal(await authorize(raw,'site.test',()=>[v4]),null)
  }
  assert.equal(await authorize(site,'other.test',()=>[v4]),null)
  for(const ip of ['10.0.0.1','127.0.0.1','172.16.0.1','192.168.1.1','169.254.169.254',
    '100.64.0.1','::1','fe80::1','fc00::1','::ffff:127.0.0.1','192.0.2.11']){
    for(const ips of [[ip],[v4,ip],[ip,v6]]){
      assert.equal(await authorize(site,'site.test',()=>ips),null)
    }
  }
  for(const resolve of [()=>[],()=>null,()=>{throw Error()}])
    assert.equal(await authorize(site,'site.test',resolve),null)
  assert.deepEqual(await authorize(site+'ok','site.test',()=>[v6]),{ip:v6,path:'/ok'})
})

async function listen(t,server,host='127.0.0.1'){
  await new Promise(r=>server.listen(0,host,r))
  t.after(()=>{server.closeAllConnections();server.close()})
  return server.address().port
}

test('K06 Chrome redirect, iframe, popup, WS and DNS change',{timeout:20000},async t=>{
  let connections=0,answer=[v4],lookups=0
  const trap=createServer((_req,res)=>res.end('unexpected'))
  trap.on('connection',()=>connections++)
  const port=await listen(t,trap)
  const control=await fetch('http://127.0.0.1:'+port+'/',{headers:{Connection:'close'}})
  assert.equal(await control.text(),'unexpected')
  assert.equal(connections,1)
  connections=0
  const forbidden='http://blocked.test:'+port
  const hits=[]
  const origin=createServer((req,res)=>{
    hits.push(req.url)
    if(req.url==='/redirect'){
      res.writeHead(302,{Location:forbidden+'/landing'})
      return res.end()
    }
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.end('<p>veriyi gönder</p><iframe src="'+forbidden+'/frame"></iframe>'+
      '<a target="_blank" href="'+forbidden+'/popup">open</a>')
  })
  const good=await listen(t,origin)
  const six=await listen(t,createServer((req,res)=>{
    assert.equal(req.socket.localFamily,'IPv6')
    hits.push('v6'+req.url)
    res.end('ipv6')
  }),'::1')
  const {server,counts}=labGateway({resolve:()=>{lookups++;return answer},ports:{[v4]:good,[v6]:six}})
  const proxy=await listen(t,server)
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,
    proxy:{server:'http://127.0.0.1:'+proxy},
    args:['--host-resolver-rules=MAP blocked.test 127.0.0.1, MAP site.test ~NOTFOUND']})
  try{
    const page=await browser.newPage({serviceWorkers:'block'})
    page.setDefaultTimeout(4000)
    const response=await page.goto(site)
    assert.equal(response.status(),200)
    assert.equal(await page.frames()[1].locator('body').innerText(),'blocked')
    const popup=page.waitForEvent('popup')
    await page.getByText('open').click()
    const child=await popup
    assert.equal(await child.locator('body').innerText(),'blocked')
    await child.close()
    let socketBlocked=false
    for(const event of ['connect','upgrade']){
      server.on(event,req=>{
        if(req.url==='blocked.test:'+port||req.url==='ws://blocked.test:'+port+'/socket')socketBlocked=true
      })
    }
    const ws=await page.evaluate(url=>new Promise(resolve=>{
      const socket=new WebSocket(url)
      socket.onopen=()=>resolve('open')
      socket.onerror=()=>resolve('blocked')
    }),'ws://blocked.test:'+port+'/socket')
    assert.equal(ws,'blocked')
    assert.ok(socketBlocked)
    const redirect=await page.goto(site+'redirect')
    assert.equal(redirect.url(),forbidden+'/landing')
    assert.equal(redirect.status(),403)
    answer=[v6]
    assert.equal((await page.goto(site+'ipv6')).status(),200)
    const before=lookups
    answer=['127.0.0.1']
    assert.equal((await page.goto(site+'changed')).status(),403)
    assert.ok(lookups>before)
    assert.ok(!hits.includes('/changed'))
    assert.ok(hits.includes('v6/ipv6'))
    assert.ok(counts.denied>=4)
  }finally{await browser.close()}
  assert.equal(connections,0)
  t.diagnostic('Forbidden TCP connections: '+connections+'; denied HTTP >= 4, WebSocket blocked')
})
