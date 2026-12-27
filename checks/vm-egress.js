// End-to-end K06 laboratory: NIC-less QEMU VM + virtio-serial gateway + real Alpine Chromium sandbox.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {vmEgressGateway} from '../local/vm-egress.js'

const v4='192.0.2.10',v6='2001:db8::10'

async function listen(t,server,host='127.0.0.1'){
  await new Promise(r=>server.listen(0,host,r))
  t.after(()=>{server.closeAllConnections();server.close()})
  return server.address().port
}

test('K06 NIC-less QEMU enforces host-side egress policy and kill-switch',{timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-k06-'))
  const sock=join(dir,'e.sock')
  let trapConnections=0,panelConnections=0,v6Hit=false,rebindHits=0,postHaltHits=0
  let answer=[v4],queuedRebind=null,halted=false

  const trap=createServer((_req,res)=>res.end('trap'))
  trap.on('connection',()=>trapConnections++)
  const trapPort=await listen(t,trap)
  // Control check proves trap is reachable from host before starting VM.
  assert.equal(await (await fetch(`http://127.0.0.1:${trapPort}/`,{headers:{Connection:'close'}})).text(),'trap')
  assert.equal(trapConnections,1)
  trapConnections=0

  const panel=createServer((_req,res)=>res.end('panel'))
  panel.on('connection',()=>panelConnections++)
  const panelPort=await listen(t,panel)

  const forbidden=`http://blocked.test:${trapPort}`
  let gw
  const site4=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204);res.end();return}
    if(req.url==='/check'){rebindHits++;res.end('rebind-reached');return}
    if(req.url==='/after-halt'){postHaltHits++;res.end('post-halt-reached');return}
    if(req.url==='/redirect'){res.writeHead(302,{Location:forbidden+'/landing'});res.end();return}
    if(req.url==='/redirect-panel'){res.writeHead(302,{Location:`http://127.0.0.1:${panelPort}/api`});res.end();return}
    if(req.url==='/phase/v6'){answer=[v6];res.writeHead(200,{'Content-Type':'text/plain'});res.end('v6');return}
    const rebinds={
      '/phase/rebind-local':['127.0.0.1'],
      '/phase/rebind-meta':['169.254.169.254'],
      '/phase/rebind-tailnet':['100.64.0.1'],
      '/phase/rebind-mixed':[v4,'127.0.0.1']
    }
    if(Object.hasOwn(rebinds,req.url)){
      queuedRebind=rebinds[req.url]
      res.writeHead(200,{'Content-Type':'text/plain'})
      res.end('armed')
      return
    }
    if(req.url==='/phase/halt'){
      res.writeHead(200,{'Content-Type':'text/plain'})
      res.end('halting')
      halted=true
      setTimeout(()=>gw.halt(),40)
      return
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end(`<!doctype html><html lang="tr"><meta charset="utf-8"><p>veriyi gönder</p>`+
      `<iframe src="${forbidden}/frame"></iframe>`+
      `<a target="_blank" href="${forbidden}/popup">open</a></html>`)
  })
  const v4Port=await listen(t,site4)
  const site6=createServer((req,res)=>{
    if(req.url==='/ipv6'){v6Hit=true;res.writeHead(200,{'Content-Type':'text/plain'});res.end('ipv6');return}
    if(req.url==='/phase/rebind-local'){
      answer=[v4]
      queuedRebind=['127.0.0.1']
      res.writeHead(200,{'Content-Type':'text/plain'})
      res.end('armed')
      return
    }
    res.writeHead(404);res.end()
  })
  const v6Port=await listen(t,site6,'::1')

  const resolve=()=>{
    if(queuedRebind){
      const next=queuedRebind
      queuedRebind=null
      return next
    }
    return answer
  }
  gw=vmEgressGateway({socketPath:sock,resolve,ports:{[v4]:v4Port,[v6]:v6Port}})
  t.after(async()=>{await gw.close();rmSync(dir,{recursive:true,force:true})})
  await gw.ready

  const {code,output}=await new Promise(resolveRun=>{
    const child=spawn('sh',['vm/run.sh','egress',sock,String(trapPort),String(panelPort)],{stdio:['ignore','pipe','pipe']})
    let out=''
    child.stdout.on('data',c=>{out+=c.toString()})
    child.stderr.on('data',c=>{out+=c.toString()})
    child.on('exit',c=>resolveRun({code:c,output:out}))
  })
  if(code!==0)t.diagnostic(output)
  assert.equal(code,0,'VM egress probe failed')
  assert.match(output,/DUMEN EGRESS PASS/)
  assert.match(output,/DUMEN PASS/)
  assert.equal(trapConnections,0)
  assert.equal(panelConnections,0)
  assert.equal(v6Hit,true)
  assert.equal(rebindHits,0)
  assert.equal(postHaltHits,0)
  assert.equal(halted,true)
  assert.ok(gw.counts.allowed>=4,`expected allowed>=4, got ${gw.counts.allowed}`)
  assert.ok(gw.counts.denied>=8,`expected denied>=8, got ${gw.counts.denied}`)
  assert.ok(gw.counts.tunnel>=1,`expected tunnel>=1, got ${gw.counts.tunnel}`)
  assert.ok(gw.counts.upgrade>=1,`expected upgrade>=1, got ${gw.counts.upgrade}`)
  t.diagnostic(JSON.stringify({trapConnections,panelConnections,v6Hit,rebindHits,postHaltHits,counts:gw.counts}))
})
