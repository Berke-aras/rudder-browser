import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createConnection} from 'node:net'
import {mkdtempSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isForbiddenIp,authorize} from '../local/egress.js'
import {vmEgressGateway} from '../local/vm-egress.js'

const v4='192.0.2.10',v6='2001:db8::10'

test('K06 isForbiddenIp blocks private, tailnet, metadata, multicast, reserved and mapped IPv6',()=>{
  for(const ip of [
    '',' ','not-an-ip',null,undefined,123,
    '0.0.0.0','0.1.2.3','10.0.0.1','10.255.255.254',
    '100.64.0.1','100.100.100.200','100.127.255.254',
    '127.0.0.1','127.1.2.3','127.255.255.254',
    '169.254.0.1','169.254.169.254',
    '172.16.0.1','172.31.255.254',
    '192.168.0.1','192.168.255.254',
    '224.0.0.1','239.255.255.255','240.0.0.1','255.255.255.255',
    '010.0.0.1','192.0.2.256','192.0.2.1%en0',
    '::','::0','::1','0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1','::FFFF:192.0.2.10','0:0:0:0:0:ffff:7f00:1',
    'fe80::1','febf::1','fc00::1','fd12:3456::1','ff00::1','ff02::1'
  ]){
    assert.equal(isForbiddenIp(ip),true,`expected forbidden: ${ip}`)
  }
  for(const ip of ['192.0.2.10','2001:db8::10','100.63.255.255','100.128.0.0','172.15.255.255','172.32.0.0','198.51.100.1']){
    assert.equal(isForbiddenIp(ip),false,`expected allowed: ${ip}`)
  }
})

async function listen(t,server,host='127.0.0.1'){
  await new Promise(r=>server.listen(0,host,r))
  t.after(()=>{server.closeAllConnections();server.close()})
  return server.address().port
}

function connectClient(socketPath){
  return new Promise((resolve,reject)=>{
    const s=createConnection(socketPath)
    let buf=''
    const waiting=new Map()
    s.on('connect',()=>resolve({
      send(obj){
        return new Promise(res=>{
          waiting.set(obj.id,res)
          s.write(JSON.stringify(obj)+'\n')
        })
      },
      writeRaw(raw){s.write(raw)},
      waitClose(){return new Promise(r=>s.once('close',r))},
      close(){s.destroy()}
    }))
    s.on('error',reject)
    s.on('data',chunk=>{
      buf+=chunk.toString('utf8')
      let i
      while((i=buf.indexOf('\n'))!==-1){
        const msg=JSON.parse(buf.slice(0,i))
        buf=buf.slice(i+1)
        const fn=waiting.get(msg.id)
        if(fn){waiting.delete(msg.id);fn(msg)}
      }
    })
  })
}

test('K06 vmEgressGateway enforces NDJSON schema, single guest, concurrency, DNS policy, and halt',{timeout:10000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-vme-'))
  const sock=join(dir,'e.sock')
  let answer=[v4],slowRelease
  const good=await listen(t,createServer((req,res)=>{
    if(req.url==='/slow'){
      slowRelease=()=>{try{res.end('late')}catch{}}
      return
    }
    if(req.url==='/big'){res.end('x'.repeat(300000));return}
    if(req.url==='/headers'){
      res.writeHead(302,{Location:'http://blocked.test/out','Set-Cookie':'secret=1','X-Bad':'1'})
      res.end()
      return
    }
    res.writeHead(200,{'Content-Type':'text/plain'})
    res.end('ok-v4:'+req.url)
  }))
  const six=await listen(t,createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/plain'})
    res.end('ok-v6:'+req.url)
  }),'::1')
  const gw=vmEgressGateway({socketPath:sock,resolve:()=>answer,ports:{[v4]:good,[v6]:six},maxConcurrent:2,maxLineBytes:256})
  t.after(async()=>{await gw.close();rmSync(dir,{recursive:true,force:true})})
  await gw.ready
  assert.equal(statSync(sock).mode&0o777,0o600)

  const c1=await connectClient(sock)
  t.after(()=>c1.close())
  // Second guest socket must be rejected immediately
  const c2=await connectClient(sock)
  await c2.waitClose()

  // IPv4 allowed
  const r1=await c1.send({id:1,method:'GET',url:'http://site.test/a',host:'site.test'})
  assert.equal(r1.status,200)
  assert.equal(Buffer.from(r1.body,'base64').toString(),'ok-v4:/a')

  // Only content-type and location headers pass through
  const rh=await c1.send({id:2,method:'GET',url:'http://site.test/headers',host:'site.test'})
  assert.equal(rh.status,302)
  assert.deepEqual(rh.headers,{location:'http://blocked.test/out'})

  // IPv6 DNS change
  answer=[v6]
  const r6=await c1.send({id:3,method:'GET',url:'http://site.test/b',host:'site.test'})
  assert.equal(r6.status,200)
  assert.equal(Buffer.from(r6.body,'base64').toString(),'ok-v6:/b')

  // Mixed/rebind DNS rejected
  for(const ips of [[v4,'100.64.0.1'],['169.254.169.254'],['127.0.0.1'],[]]){
    answer=ips
    const rb=await c1.send({id:4,method:'GET',url:'http://site.test/c',host:'site.test'})
    assert.equal(rb.status,403)
  }
  answer=[v4]

  // Body limit
  const big=await c1.send({id:5,method:'GET',url:'http://site.test/big',host:'site.test'})
  assert.equal(big.status,502)

  // CONNECT, Upgrade, POST, malformed schema
  assert.equal((await c1.send({id:6,method:'CONNECT',url:'blocked.test:80',host:'blocked.test:80'})).status,403)
  assert.equal((await c1.send({id:7,method:'GET',url:'http://site.test/',host:'site.test',upgrade:true})).status,403)
  assert.equal((await c1.send({id:8,method:'POST',url:'http://site.test/',host:'site.test'})).status,403)
  assert.equal((await c1.send({id:9,method:'GET',url:'http://site.test/',host:'site.test',extra:1})).status,400)
  assert.equal((await c1.send({id:10,method:'GET',url:'http://site.test/\r\nX:1',host:'site.test'})).status,400)
  assert.equal(await authorize('http://site.test/','site.test',()=>['::ffff:127.0.0.1']),null)

  // Concurrency cap (maxConcurrent=2) & halt kills in-flight requests
  const s1=c1.send({id:11,method:'GET',url:'http://site.test/slow',host:'site.test'})
  const s2=c1.send({id:12,method:'GET',url:'http://site.test/slow',host:'site.test'})
  await new Promise(r=>setTimeout(r,30))
  const s3=await c1.send({id:13,method:'GET',url:'http://site.test/a',host:'site.test'})
  assert.equal(s3.status,429)
  gw.halt()
  assert.equal((await s1).status,503)
  assert.equal((await s2).status,503)
  slowRelease?.()
  const after=await c1.send({id:14,method:'GET',url:'http://site.test/a',host:'site.test'})
  assert.equal(after.status,503)

  // Oversized line closes guest socket
  c1.writeRaw('x'.repeat(300)+'\n')
  await c1.waitClose()
  assert.ok(gw.counts.allowed>=5)
  assert.ok(gw.counts.denied>=5)
  assert.ok(gw.counts.tunnel>=1)
  assert.ok(gw.counts.upgrade>=1)
  assert.ok(gw.counts.aborted>=3)
  assert.ok(gw.counts.malformed>=3)
})
