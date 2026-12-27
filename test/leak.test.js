import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createConnection} from 'node:net'
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {documents} from '../local/document.js'
import {labGateway} from '../local/egress.js'
import {vmEgressGateway} from '../local/vm-egress.js'
import {fixture,readPublic} from '../local/public-driver.js'
import {connections} from '../local/connections.js'
import {agentCommand} from '../local/agent.js'
import {createProfileVault} from '../local/profile.js'
import {createQuarantine} from '../local/quarantine.js'
import {createAuditLog} from '../local/metrics.js'

const execFileAsync=promisify(execFile)
const CANARIES=[
  'CANARY-PASS-9f3a',
  'CANARY-PAGE-7b2c',
  'CANARY-URL-4d1e',
  'CANARY-ERR-8e5f',
  'CANARY-FILE-3c6a'
]
const assertClean=(value,label)=>{
  const text=Buffer.isBuffer(value)?value.toString('latin1'):typeof value==='string'?value:JSON.stringify(value)
  for(const c of CANARIES)assert.ok(!text.includes(c),`canary ${c} leaked in ${label}`)
}

async function listen(t,server,host='127.0.0.1'){
  await new Promise(r=>server.listen(0,host,r))
  t.after(()=>{server.closeAllConnections();server.close()})
  return server.address().port
}

test('K05 canary audit: catalog, invoice, errors, CLI and SQLite never leak',{timeout:25000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-leak-'))
  const dbPath=join(dir,'queue.db')
  const q=createQueue(dbPath,async()=>{throw new Error('upstream '+CANARIES[3]+' '+CANARIES[0])})
  const reader=args=>readPublic(args,id=>{
    const html=fixture(id)
    if(!html)return html
    return html.replace('Örnek özel metin.',CANARIES[1]+' '+CANARIES[2]+' '+CANARIES[0])
  })
  let readReturn={amount:'420.00',currency:'TRY',note:CANARIES[1],password:CANARIES[0],url:'http://site.test/?t='+CANARIES[2]}
  const readInvoice=async()=>readReturn
  const {server,keys}=panel(q,readInvoice,Date.now,false,false,undefined,reader,false)
  const port=await listen(t,server)
  const origin='http://127.0.0.1:'+port
  t.after(()=>{q.close();rmSync(dir,{recursive:true,force:true})})

  const op=async body=>(await fetch(origin+'/api',{method:'POST',headers:{Origin:origin,
    Authorization:'Bearer '+keys.operator,'Content-Type':'application/json'},body:JSON.stringify(body)})).json()
  const runCli=async(role,...args)=>{
    const child=execFileAsync(process.execPath,['local/cli.js',...args],{encoding:'utf8'})
    child.child.stdin.end(origin+'/#'+keys[role]+'\n')
    try{const {stdout,stderr}=await child;assertClean(stdout,'cli stdout');assertClean(stderr,'cli stderr');return JSON.parse(stdout)}
    catch(e){assertClean(e.stdout??'','cli err stdout');assertClean(e.stderr??'','cli err stderr');return JSON.parse(e.stdout||'{}')}
  }

  // Public catalog read with embedded canaries
  const pub=await runCli('A','start','public')
  const home=await runCli('A','open',pub.job,String(pub.rev))
  assertClean(home,'public home view')
  const basic=await runCli('A','open',pub.job,String(pub.rev),'r1')
  assertClean(basic,'public plans view')
  assertClean(await runCli('A','finish',pub.job,String(basic.rev)),'public finish')

  // Invoice preview fails closed on extra canary fields and returns only approved values when clean
  const inv=await runCli('A','start','amount','login')
  const take=await op({action:'take',job:inv.job,rev:inv.rev})
  const rejected=await op({action:'preview',job:inv.job,rev:take.rev,lock:take.lock})
  assertClean(rejected,'invoice preview rejected')
  assert.deepEqual(rejected,{error:'unavailable'})
  readReturn={amount:'420.00',currency:'TRY'}
  const prev=await op({action:'preview',job:inv.job,rev:take.rev,lock:take.lock})
  assertClean(prev,'invoice preview')
  assert.deepEqual(prev.preview,{amount:'420.00',currency:'TRY'})
  assertClean(await op({action:'share',job:inv.job,rev:take.rev,lock:take.lock,fields:'amount'}),'share')
  const got=await runCli('A','peek',inv.job)
  assert.deepEqual(got.result,{amount:'420.00'})
  assertClean(got,'agent peek')

  // Driver error containing canary never escapes HTTP or SQLite
  const errJob=await runCli('A','start')
  const appr=await op({action:'approve',job:errJob.job,rev:errJob.rev,recipe:'demo.send'})
  const actRes=await runCli('A','act',errJob.job,String(appr.rev),'demo.send')
  assertClean(actRes,'driver error act')
  assert.equal(actRes.state,'uncertain')
  assertClean(await op({action:'list'}),'operator list')
  assertClean(await op({action:'resolve',job:errJob.job,rev:actRes.rev,decision:'confirmed_absent'}),'resolve')

  // Raw SQLite file scan
  assertClean(readFileSync(dbPath),'sqlite raw bytes')
})

test('K05 canary audit: egress gateways strip cookies/auth and never echo URL canaries',{timeout:10000},async t=>{
  let seenHeaders={}
  const upstream=createServer((req,res)=>{
    seenHeaders={cookie:req.headers.cookie,authorization:req.headers.authorization,xSecret:req.headers['x-secret']}
    res.writeHead(200,{'Content-Type':'text/plain'})
    res.end('clean')
  })
  const port=await listen(t,upstream)
  const ip='192.0.2.10'
  const gw=labGateway({resolve:()=>[ip],ports:{[ip]:port}})
  const proxyPort=await listen(t,gw.server)

  // Forbidden URL with canary through proxy must not echo canary
  const rawGet=payload=>new Promise(resolve=>{
    const s=createConnection(proxyPort,'127.0.0.1')
    let out=''
    s.on('connect',()=>s.write(payload))
    s.on('data',c=>out+=c.toString('utf8'))
    s.on('end',()=>resolve(out))
    s.on('close',()=>resolve(out))
  })
  const deniedOut=await rawGet(
    `GET http://blocked.test:${port}/?k=${CANARIES[2]} HTTP/1.1\r\nHost: blocked.test:${port}\r\nCookie: sid=${CANARIES[0]}\r\nAuthorization: Bearer ${CANARIES[0]}\r\nConnection: close\r\n\r\n`
  )
  assert.match(deniedOut,/^HTTP\/1\.1 403 /)
  assertClean(deniedOut,'labGateway 403')

  const okOut=await rawGet(
    `GET http://site.test/ok HTTP/1.1\r\nHost: site.test\r\nCookie: sid=${CANARIES[0]}\r\nAuthorization: Bearer ${CANARIES[0]}\r\nX-Secret: ${CANARIES[1]}\r\nConnection: close\r\n\r\n`
  )
  assert.match(okOut,/^HTTP\/1\.1 200 /)
  assert.equal(seenHeaders.cookie,undefined)
  assert.equal(seenHeaders.authorization,undefined)
  assert.equal(seenHeaders.xSecret,undefined)

  // vmEgressGateway canary check
  const dir=mkdtempSync(join(tmpdir(),'dumen-vml-'))
  const sock=join(dir,'e.sock')
  const vgw=vmEgressGateway({socketPath:sock,resolve:()=>[ip],ports:{[ip]:port}})
  t.after(async()=>{await vgw.close();rmSync(dir,{recursive:true,force:true})})
  await vgw.ready
  const reply=await new Promise(resolve=>{
    const s=createConnection(sock)
    let buf=''
    s.on('connect',()=>s.write(JSON.stringify({id:1,method:'GET',url:`http://blocked.test/?u=${CANARIES[2]}`,host:'blocked.test'})+'\n'))
    s.on('data',c=>{buf+=c.toString();if(buf.includes('\n')){s.destroy();resolve(buf)}})
  })
  assertClean(reply,'vmEgressGateway blocked reply')
  assert.equal(JSON.parse(reply.trim()).status,403)
})

test('K05 canary audit: documents zero buffer on clear and cross-agent isolation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-docl-'))
  const q=createQueue(join(dir,'q.db'),()=>false)
  t.after(()=>{q.close();rmSync(dir,{recursive:true,force:true})})
  const pdf=Buffer.from('%PDF-1.4\n'+CANARIES[4]+'\n%%EOF')
  const docs=documents(q,{print:async()=>pdf,attach:async()=>true})
  const job=q.enqueue('A','amount','login')
  const h=q.take(job.job,job.rev)
  await q.preview(job.job,h.rev,h.lock,async()=>({amount:'10.00',currency:'TRY'}))
  const printed=await docs.request({action:'print',job:job.job,rev:h.rev,lock:h.lock,fields:'amount'})
  assert.ok(printed.ticket)
  const badAttach=await docs.request({
    action:'attach',job:job.job,rev:h.rev,lock:h.lock,ticket:CANARIES[4],
    mime:'application/pdf',content:Buffer.from(CANARIES[4]).toString('base64')
  })
  assertClean(badAttach,'bad attach response')
  assert.ok(badAttach.error)
  docs.clear()
  assert.ok(pdf.every(b=>b===0),'PDF buffer must be zeroed on clear')

  // Cross-agent isolation: A, B, M-1, M-2
  const conns=connections(q)
  const c1=conns.begin(),c2=conns.begin()
  conns.decide(c1.code,true)
  conns.decide(c2.code,true)
  const o1=conns.authenticate('Bearer '+c1.key).owner
  const o2=conns.authenticate('Bearer '+c2.key).owner
  q.share(job.job,h.rev,h.lock,'amount')
  for(const other of ['B',o1,o2]){
    assert.deepEqual(agentCommand(q,other,['peek',job.job]),{error:'unknown'})
    assert.deepEqual(agentCommand(q,other,['list']).items,[])
  }
  const j1=agentCommand(q,o1,['start','amount','login'])
  assert.deepEqual(agentCommand(q,o2,['peek',j1.job]),{error:'unknown'})
  assert.deepEqual(agentCommand(q,'A',['peek',j1.job]),{error:'unknown'})
  assert.deepEqual(agentCommand(q,'B',['peek',j1.job]),{error:'unknown'})
  conns.close()
})

test('K05 canary audit: profile vault, quarantine and audit log never leak',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dumen-newl-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))

  // Profile vault: raw blob, key and list() never contain plaintext canary.
  const vault=createProfileVault(join(dir,'vault'))
  const h=vault.acquire('hesap-canary','job-1')
  mkdirSync(join(h.workDir,'Default'),{recursive:true})
  writeFileSync(join(h.workDir,'Default','Cookies'),CANARIES.join(' '))
  assert.equal(vault.commit(h).ok,true)
  assertClean(readFileSync(join(vault.dirs.blobsDir,'hesap-canary.enc')),'profile blob')
  assertClean(readFileSync(join(vault.dirs.keysDir,'hesap-canary.key')),'profile key')
  assertClean(vault.list(),'profile list')
  vault.forget('hesap-canary')

  // Quarantine: metadata list() never echoes content or claimed filenames/canaries.
  const quar=createQuarantine(join(dir,'quar'))
  const job='22222222-3333-4444-5555-666666666666'
  const meta=await quar.intake({job,claimedMime:'text/plain',buffer:Buffer.from('note '+CANARIES[1],'utf8')})
  assertClean(meta,'quarantine intake meta')
  assertClean(quar.list(job),'quarantine list')
  quar.clear()

  // Audit log rejects canary free text and keeps only aggregate metadata.
  const log=createAuditLog()
  assert.deepEqual(log.record({job,client:'A',state:'done',durationMs:10,errorClass:CANARIES[3],bytes:5}),{error:'schema'})
  assert.deepEqual(log.record({job,client:'A',state:'done',durationMs:10,errorClass:'denied',bytes:5}),{ok:true})
  assertClean(log.entries(),'audit entries')
  assertClean(log.summary(),'audit summary')
})
