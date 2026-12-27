import test from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'
import {createProfileVault} from '../local/profile.js'
import {createQuarantine} from '../local/quarantine.js'

const MIN_PDF=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n','ascii')
const BAD_PDF=Buffer.from('%PDF-1.4\n1 0 obj<</JavaScript(alert(1))>>endobj\n%%EOF\n','ascii')
const EICAR=Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*','ascii')

function makeTemp(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'dumen-pi-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function rawPost(port,{host,origin,auth,reqPath='/api',body}){
  return new Promise((resolve,reject)=>{
    const data=JSON.stringify(body)
    const req=httpRequest({
      hostname:'127.0.0.1',port,path:reqPath,method:'POST',
      headers:{Host:host,Origin:origin,...(auth?{Authorization:'Bearer '+auth}:{}),'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}
    },res=>{
      const chunks=[]
      res.on('data',c=>chunks.push(c))
      res.on('end',()=>resolve({status:res.statusCode,json:JSON.parse(Buffer.concat(chunks).toString('utf8'))}))
    })
    req.on('error',reject)
    req.end(data)
  })
}

test('panel integrates vault, quarantine, audit log, and isolation preflight',async t=>{
  const dir=makeTemp(t)
  const svcRoot=path.join(dir,'svc')
  const q=createQueue(path.join(dir,'q.db'),()=>true)
  const vault=createProfileVault(path.join(svcRoot,'profiles'),{keyDir:path.join(svcRoot,'keys')})
  const quarantine=createQuarantine(path.join(svcRoot,'quarantine'))
  const {server,keys}=panel(q,async()=>({amount:'100.00',currency:'TRY'}),Date.now,false,false,undefined,undefined,false,{
    vault,quarantine,serviceRoot:svcRoot
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const port=server.address().port
  const host='127.0.0.1:'+port
  const origin='http://'+host
  const call=(role,body,reqPath='/api')=>rawPost(port,{host,origin,auth:keys[role],reqPath,body})
  t.after(()=>{q.close();server.closeAllConnections();server.close()})

  // Seed one committed profile and one active profile workDir.
  const h1=vault.acquire('hesap-bir','seed-1')
  writeFileSync(path.join(h1.workDir,'cookie.txt'),'CANARY-COOKIE')
  assert.equal(vault.commit(h1).ok,true)

  // Admin sees isolation (shared_uid -> pilotAllowed false), profiles, auditSummary; agent A does not.
  const adminList=await call('operator',{action:'list'})
  assert.equal(adminList.status,200)
  assert.equal(adminList.json.isolation.pilotAllowed,false)
  assert.equal(adminList.json.profiles.length,1)
  assert.equal(adminList.json.profiles[0].accountId,'hesap-bir')
  assert.equal(adminList.json.quarantine,true)

  const agentList=await call('A',{action:'list'})
  assert.equal(agentList.json.isolation,undefined)
  assert.equal(agentList.json.profiles,undefined)
  assert.equal(agentList.json.auditSummary,undefined)

  // Agent denied on audit, profileList, profileForget.
  assert.equal((await call('A',{action:'audit'})).status,409)
  assert.equal((await call('A',{action:'profileList'})).status,409)
  assert.equal((await call('A',{action:'profileForget',account:'hesap-bir'})).status,409)

  // Enqueue job, take lock, intake clean PDF, reject bad PDF & EICAR, list & release.
  const j=await call('A',{action:'enqueue'})
  assert.equal(j.status,200)
  const take=await call('operator',{action:'take',job:j.json.job,rev:j.json.rev})
  assert.equal(take.status,200)
  const ref={job:j.json.job,rev:take.json.rev,lock:take.json.lock}

  // quarantineIntake on /api must be 403.
  assert.equal((await call('operator',{...ref,action:'quarantineIntake',direction:'download',claimedMime:'application/pdf',content:MIN_PDF.toString('base64')},'/api')).status,403)

  const okIn=await call('operator',{...ref,action:'quarantineIntake',direction:'download',claimedMime:'application/pdf',content:MIN_PDF.toString('base64')},'/quarantine')
  assert.equal(okIn.status,200)
  assert.equal(okIn.json.mime,'application/pdf')

  const badIn=await call('operator',{...ref,action:'quarantineIntake',direction:'download',claimedMime:'application/pdf',content:BAD_PDF.toString('base64')},'/quarantine')
  assert.equal(badIn.status,409)
  assert.equal(badIn.json.error,'active_content_denied')

  const eicarIn=await call('operator',{...ref,action:'quarantineIntake',direction:'download',claimedMime:'text/plain',content:EICAR.toString('base64')},'/quarantine')
  assert.equal(eicarIn.status,409)
  assert.equal(eicarIn.json.error,'malware_detected')

  // Agent A cannot access quarantine.
  assert.equal((await call('A',{...ref,action:'quarantineList'})).status,409)
  const qList=await call('operator',{...ref,action:'quarantineList'})
  assert.equal(qList.json.files.length,1)
  const qRel=await call('operator',{...ref,action:'quarantineRelease',fileId:okIn.json.fileId,sha256:okIn.json.sha256})
  assert.equal(qRel.status,200)
  assert.ok(Buffer.from(qRel.json.content,'base64').equals(MIN_PDF))

  // Releasing the human lock auto-purges that job's quarantine.
  assert.equal((await call('operator',{...ref,action:'release'})).status,200)
  assert.equal(quarantine.list(j.json.job).length,0)
  // Cancel first job so second job enters waiting state cleanly.
  const listAfter=await call('operator',{action:'list'})
  const jCur=listAfter.json.jobs.find(x=>x.job===j.json.job)
  assert.equal((await call('operator',{action:'cancel',job:j.json.job,rev:jCur.rev})).status,200)

  // Forget profile via operator API.
  assert.equal((await call('operator',{action:'profileForget',account:'hesap-bir'})).json.forgotten,true)
  assert.equal((await call('operator',{action:'profileList'})).json.profiles.length,0)

  // Active vault workDir and quarantine files wiped on halt; resume reopens vault.
  const hActive=vault.acquire('hesap-iki','live-1')
  const j2=await call('A',{action:'enqueue'})
  const t2=await call('operator',{action:'take',job:j2.json.job,rev:j2.json.rev})
  assert.equal(t2.status,200)
  await call('operator',{job:j2.json.job,rev:t2.json.rev,lock:t2.json.lock,action:'quarantineIntake',direction:'upload',claimedMime:'application/pdf',content:MIN_PDF.toString('base64')},'/quarantine')
  assert.equal(quarantine.list(j2.json.job).length,1)
  assert.equal((await call('operator',{action:'halt'})).json.stopped,true)
  assert.equal(existsSync(hActive.workDir),false)
  assert.equal(quarantine.list().length,0)
  assert.deepEqual(vault.acquire('hesap-iki','live-2'),{error:'stopped'})
  assert.equal((await call('operator',{action:'resume'})).json.stopped,false)
  assert.equal(vault.acquire('hesap-iki','live-3').error,undefined)

  // Audit log recorded zero-secret metadata.
  const audit=await call('operator',{action:'audit'})
  assert.equal(audit.status,200)
  assert.ok(audit.json.summary.total>=4)
  assert.equal(JSON.stringify(audit.json).includes('CANARY-COOKIE'),false)
})

test('panel publicOrigin accepts universal HTTPS domains, binds WebAuthn rpID, and enforces remoteMcp + rate limit',async t=>{
  const dir=makeTemp(t)
  const q=createQueue(path.join(dir,'q.db'),()=>true)
  t.after(()=>q.close())

  for(const bad of ['http://panel.example.com:4450','https://127.0.0.1:4450','https://localhost:4450','https://box.local','https://panel.example.com/path','https://panel.example.com?a=1']){
    assert.throws(()=>panel(q,undefined,Date.now,false,true,undefined,undefined,false,{publicOrigin:bad}),/invalid_public_origin/)
  }
  assert.throws(()=>panel(q,undefined,Date.now,false,false,undefined,undefined,false,{publicOrigin:'https://panel.example.com',remoteMcp:true}),/remote_mcp_requires_pair_and_public_origin/)
  assert.throws(()=>panel(q,undefined,Date.now,false,false,undefined,undefined,true,{remoteMcp:true}),/remote_mcp_requires_pair_and_public_origin/)

  // Default panel (remoteMcp: false) accepts both general domains and *.ts.net, blocks /connect on publicOrigin.
  const publicOrigin='https://panel.example.com:4450'
  const {server,keys}=panel(q,undefined,Date.now,false,false,undefined,undefined,true,{publicOrigin,rateLimit:5})
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const port=server.address().port
  t.after(()=>{server.closeAllConnections();server.close()})

  // Operator invites via loopback; receives public origin + passkey flag.
  const inv=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,auth:keys.operator,body:{action:'invite'}})
  assert.equal(inv.status,200)
  assert.equal(inv.json.passkey,true)
  assert.equal(inv.json.origin,publicOrigin)

  // remoteMcp disabled: public /connect is denied.
  const deniedConnect=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,reqPath:'/connect',body:{action:'begin'}})
  assert.equal(deniedConnect.status,403)

  // Wrong Origin/Host rejected.
  const badOrigin=await rawPost(port,{host:'panel.example.com:4450',origin:'https://evil.example.com',auth:inv.json.invite,body:{action:'claim'}})
  assert.equal(badOrigin.status,403)

  // Fixed bearer keys are never accepted on publicOrigin.
  const fixedPublic=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:keys.operator,body:{action:'list'}})
  assert.equal(fixedPublic.status,403)

  // Valid public Host + Origin claims and gets WebAuthn options with exact rp.id.
  const claimed=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:inv.json.invite,body:{action:'claim'}})
  assert.equal(claimed.status,200)
  assert.equal(claimed.json.phase,'register')

  const opts=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:claimed.json.key,reqPath:'/proof',body:{action:'options'}})
  assert.equal(opts.status,200)
  assert.equal(opts.json.publicKey.rp.id,'panel.example.com')

  // Rate limit triggers 429 on repeated /proof calls beyond bucket limit.
  let got429=false
  for(let i=0;i<6;i++){
    const r=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:claimed.json.key,reqPath:'/proof',body:{action:'options'}})
    if(r.status===429){got429=true;break}
  }
  assert.equal(got429,true)

  // Tailnet *.ts.net origin continues to work identically.
  const tsPanel=panel(q,undefined,Date.now,false,false,undefined,undefined,false,{publicOrigin:'https://host.tailnet.ts.net:4450'})
  await new Promise(r=>tsPanel.server.listen(0,'127.0.0.1',r))
  t.after(()=>{tsPanel.server.closeAllConnections();tsPanel.server.close()})
  const tsPort=tsPanel.server.address().port
  const tsInv=await rawPost(tsPort,{host:'127.0.0.1:'+tsPort,origin:'http://127.0.0.1:'+tsPort,auth:tsPanel.keys.operator,body:{action:'invite'}})
  const tsClaim=await rawPost(tsPort,{host:'host.tailnet.ts.net:4450',origin:'https://host.tailnet.ts.net:4450',auth:tsInv.json.invite,body:{action:'claim'}})
  const tsOpts=await rawPost(tsPort,{host:'host.tailnet.ts.net:4450',origin:'https://host.tailnet.ts.net:4450',auth:tsClaim.json.key,reqPath:'/proof',body:{action:'options'}})
  assert.equal(tsOpts.json.publicKey.rp.id,'host.tailnet.ts.net')

  // remoteMcp: true allows /connect + paired /agent on publicOrigin while blocking fixed bearer keys.
  const rmPanel=panel(q,undefined,Date.now,false,false,undefined,undefined,true,{publicOrigin,remoteMcp:true})
  await new Promise(r=>rmPanel.server.listen(0,'127.0.0.1',r))
  t.after(()=>{rmPanel.server.closeAllConnections();rmPanel.server.close()})
  const rmPort=rmPanel.server.address().port
  const fixedAgent=await rawPost(rmPort,{host:'panel.example.com:4450',origin:publicOrigin,auth:rmPanel.keys.A,reqPath:'/agent',body:['list']})
  assert.equal(fixedAgent.status,403)
  const begin=await rawPost(rmPort,{host:'panel.example.com:4450',origin:publicOrigin,reqPath:'/connect',body:{action:'begin'}})
  assert.equal(begin.status,200)
  const allow=await rawPost(rmPort,{host:'127.0.0.1:'+rmPort,origin:'http://127.0.0.1:'+rmPort,auth:rmPanel.keys.operator,body:{action:'allowClient',code:begin.json.code}})
  assert.equal(allow.json.approved,true)
  const listed=await rawPost(rmPort,{host:'panel.example.com:4450',origin:publicOrigin,auth:begin.json.key,reqPath:'/agent',body:['list']})
  assert.equal(listed.status,200)
  assert.ok(Array.isArray(listed.json.items))
})

test('autoApproveLocal approves loopback only, never remoteMcp, and respects halt',async t=>{
  const dir=makeTemp(t)
  const q=createQueue(path.join(dir,'q.db'),()=>true)
  t.after(()=>q.close())
  const publicOrigin='https://panel.example.com:4450'
  const {server,keys}=panel(q,undefined,Date.now,false,false,undefined,undefined,true,{
    publicOrigin,remoteMcp:true,autoApproveLocal:true
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const port=server.address().port
  t.after(()=>{server.closeAllConnections();server.close()})

  // Loopback client is immediately approved without operator allowClient.
  const localBegin=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,reqPath:'/connect',body:{action:'begin'}})
  assert.equal(localBegin.status,200)
  assert.equal(localBegin.json.approved,true)
  const localList=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,auth:localBegin.json.key,reqPath:'/agent',body:['list']})
  assert.equal(localList.status,200)
  assert.ok(Array.isArray(localList.json.items))

  // Remote HTTPS client is NEVER auto-approved even when autoApproveLocal is true.
  const remoteBegin=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,reqPath:'/connect',body:{action:'begin'}})
  assert.equal(remoteBegin.status,200)
  assert.equal(remoteBegin.json.approved,undefined)
  const remoteDenied=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:remoteBegin.json.key,reqPath:'/agent',body:['list']})
  assert.equal(remoteDenied.status,409)
  assert.equal(remoteDenied.json.error,'pair_required')
  const allow=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,auth:keys.operator,body:{action:'allowClient',code:remoteBegin.json.code}})
  assert.equal(allow.json.approved,true)
  const remoteOk=await rawPost(port,{host:'panel.example.com:4450',origin:publicOrigin,auth:remoteBegin.json.key,reqPath:'/agent',body:['list']})
  assert.equal(remoteOk.status,200)

  // Halt overrides auto-approve.
  const halted=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,auth:keys.operator,body:{action:'halt'}})
  assert.equal(halted.status,200)
  const afterHalt=await rawPost(port,{host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port,reqPath:'/connect',body:{action:'begin'}})
  assert.equal(afterHalt.status,409)
  assert.equal(afterHalt.json.error,'stopped')
})
