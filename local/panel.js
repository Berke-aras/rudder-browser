import {connections} from './connections.js'
import {documents,limit} from './document.js'
import {screenBridge} from './screen.js'
import {deviceSession} from './device.js'
import {agentCommand} from './agent.js'
import {createAuditLog} from './metrics.js'
import {preflightIsolation} from './isolation.js'
import {DEFAULT_MAX_BYTES} from './quarantine.js'
import {parsePublicOrigin} from './origin.js'
import {createServer} from 'node:http'
import {existsSync,readFileSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createQueue,openQueue} from './queue.js'

const operations={
  sync:'',stats:'',audit:'',profileList:'',profileForget:'account',
  allowClient:'code',dropClient:'code',invite:'',confirm:'code',revoke:'',pulse:'',disconnect:'',halt:'',resume:'',
  screen:'job lock rev',frame:'job lock rev screen',input:'input job lock rev screen',
  print:'fields job lock rev',attach:'content job lock mime rev ticket',
  quarantineList:'job lock rev',quarantinePurge:'job lock rev',quarantineRelease:'fileId job lock rev sha256',
  quarantineIntake:'claimedMime content direction job lock rev',
  preview:'job lock rev', share:'fields job lock rev', list:'', enqueue:'', observe:'job permit rev', act:'job key permit recipe rev',
  approve:'job recipe rev', take:'job rev', extend:'job lock rev', release:'job lock rev',
  cancel:'job rev', resolve:'decision job rev'
}
const UUID_RE=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const error=error=>({error})
async function dispatch(q,role,body,readInvoice,device,session,bridge,files,clients,ext){
  const {vault,quarantine,audit,serviceRoot}=ext
  if(!body||typeof body!=='object'||Array.isArray(body)) return error('schema')
  const {action,...args}=body
  if(Object.hasOwn(args,'')||typeof action!=='string'||!Object.hasOwn(operations,action)||
     Object.keys(args).sort().join(' ')!==operations[action]||
     Object.entries(args).some(([k,v])=>k==='rev'?!Number.isSafeInteger(v):typeof v!=='string'))
    return error('schema')
  const admin=role==='operator'
  const operator=admin||role==='phone'
  if(session){
    if(session.credential&&action==='take')return error('denied')
    if(action==='pulse'){
      const state=device.pulse(session)
      return state.phase==='connected'?{...state,generation:q.generation()}:state
    }
    if(action==='disconnect')return device.revoke()
    if(session.phase!=='connected'||!['list','take','extend','release','preview','share','halt','screen','input','frame','print','attach','profileList','quarantineList','quarantinePurge','quarantineRelease','quarantineIntake'].includes(action))
      return error('denied')
    if(args.lock&&(args.lock!==session.lock||args.job!==session.job||args.rev!==session.rev))
      return error('denied')
  }
  if(operator&&action==='halt'){
    const result=q.halt()
    clients?.close()
    vault?.halt()
    quarantine?.clear()
    device.revoke()
    return result
  }
  function revision(){
    const {phase,code}=device.status()
    const peers=clients?.list().map(row=>[row.code,row.approved])
    return JSON.stringify([q.generation(),phase,code,peers])
  }
  if(admin){
    if(action==='sync')return {generation:revision()}
    if(action==='stats')return q.stats()
    if(action==='audit')return {entries:audit.entries(),summary:audit.summary()}
    if(action==='profileForget')return vault?vault.forget(args.account):error('denied')
    if(clients&&['allowClient','dropClient'].includes(action))
      return clients.decide(args.code,action==='allowClient')
    if(action==='invite')return q.stopped()?error('stopped'):device.invite()
    if(action==='confirm')return device.confirm(args.code)
    if(action==='revoke')return device.revoke()
    if(action==='resume'){
      vault?.resume()
      return q.resume()
    }
  }
  if(action==='list'){
    const data={role,jobs:q.dashboard(operator?undefined:role)}
    if(admin&&clients)data.clients=clients.list()
    if(admin){
      data.device=device.status()
      data.stopped=q.stopped()
      data.stats=q.stats()
      data.auditSummary=audit.summary()
      if(vault)data.profiles=vault.list()
      if(serviceRoot)data.isolation=preflightIsolation({serviceRoot})
    }
    if(operator&&(readInvoice||bridge))data.invoice=true
    if(operator&&bridge)data.vm=true
    if(operator&&files)data.files=true
    if(operator&&quarantine)data.quarantine=true
    if(operator)data.generation=admin?revision():q.generation()
    return data
  }
  const {job,rev,permit,recipe,lock,decision}=args
  if(!operator){
    if(action==='observe') return q.observe(role,job,rev,permit)
    if(action==='act') return q.act(args,role)
    if(action==='enqueue') return q.enqueue(role)
    return error('denied')
  }
  if(action==='profileList')return vault?{profiles:vault.list()}:error('denied')
  if(['quarantineList','quarantinePurge','quarantineRelease','quarantineIntake'].includes(action)){
    if(!quarantine)return error('denied')
    const access=q.control(job,rev,lock)
    if(access.error)return access
    if(action==='quarantineList')return {files:quarantine.list(job)}
    if(action==='quarantinePurge')return quarantine.purgeJob(job)
    if(action==='quarantineRelease'){
      const out=quarantine.release({job,fileId:args.fileId,expectedSha256:args.sha256||undefined})
      if(out.error)return out
      return {fileId:out.fileId,job:out.job,mime:out.mime,size:out.size,sha256:out.sha256,scanMode:out.scanMode,content:out.content.toString('base64')}
    }
    let buf
    try{
      if(args.content.length>Math.ceil(DEFAULT_MAX_BYTES*4/3)+4||!/^[A-Za-z0-9+/]*={0,2}$/.test(args.content))throw Error()
      buf=Buffer.from(args.content,'base64')
    }catch{return error('schema')}
    return quarantine.intake({job,direction:args.direction,claimedMime:args.claimedMime,buffer:buf})
  }
  if(action==='print'||action==='attach')return files?files.request(body):error('denied')
  if(['screen','input','frame'].includes(action))return bridge?bridge.request(body):error('denied')
  if(action==='preview'&&!readInvoice)return error('denied')
  if(action==='preview')return q.preview(job,rev,lock,readInvoice)
  if(action==='share'){
    const result=q.share(job,rev,lock,args.fields)
    if(!result.error)quarantine?.purgeJob(job)
    return result
  }
  if(action==='approve'){
    if(bridge)return error('denied')
    const result=q.approve(job,rev,recipe)
    if(result.error) return result
    return {job,state:result.state,rev:result.rev}
  }
  if(action==='take'){
    const result=q.take(job,rev)
    if(session&&result.lock)Object.assign(session,{job,rev:result.rev,lock:result.lock})
    return result
  }
  if(action==='extend') return q.extend(job,rev,lock)
  if(action==='release'){
    const result=q.release(job,rev,lock)
    if(!result.error)quarantine?.purgeJob(job)
    return result
  }
  if(action==='cancel'){
    const result=q.cancel(job,rev)
    if(!result.error)quarantine?.purgeJob(job)
    return result
  }
  if(action==='resolve') return q.resolve(job,rev,decision)
  return error('denied')
}

export function panel(queue,readInvoice,now=Date.now,vm=false,passkey=false,documentDriver,reader,pair=false,options={}){
  const {vault=null,quarantine=null,audit=createAuditLog({now}),serviceRoot=null,publicOrigin=null,portFile=null,remoteMcp=false,autoApproveLocal=false,rateLimit=60}=options??{}
  const publicUrl=parsePublicOrigin(publicOrigin)
  if(remoteMcp&&(!pair||!publicUrl))throw Error('remote_mcp_requires_pair_and_public_origin')
  const usePasskey=!!(passkey||publicUrl)
  const ext={vault,quarantine,audit,serviceRoot}
  const clients=pair?connections(queue,now):null
  const files=documentDriver&&!vm?documents(queue,documentDriver,now):null
  const bridge=vm?screenBridge(queue):null
  const device=deviceSession(queue,now,usePasskey)
  const keys={operator:randomUUID(),A:'A-'+randomUUID(),B:'B-'+randomUUID()}
  const rateBuckets=new Map()
  // ponytail: in-memory fixed-bucket limiter resets on restart; adequate for single-process panel.
  function allowRate(bucket){
    const ts=now()
    const hits=(rateBuckets.get(bucket)??[]).filter(t=>ts-t<60_000)
    if(hits.length>=rateLimit){rateBuckets.set(bucket,hits);return false}
    hits.push(ts)
    rateBuckets.set(bucket,hits)
    return true
  }
  const assets=new Map(['/panel.js','/screen.js','/tiles.js','/controls.js','/document.js','/panel.html','/panel.css','/style.css'].map(path=>
    [path,readFileSync(new URL('../public'+path,import.meta.url))]))
  const server=createServer(async(req,res)=>{
    const started=now()
    const host='127.0.0.1:'+server.address().port
    const mobile=usePasskey&&(publicUrl?req.headers.host===publicUrl.host:req.headers.host==='localhost:'+server.address().port)
    function send(status,value,type='application/json'){
      const payload=Buffer.isBuffer(value)?value:JSON.stringify(value)
      const headers={'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}
      if(mobile&&publicUrl)headers['Strict-Transport-Security']='max-age=31536000; includeSubDomains'
      res.writeHead(status,headers)
      res.end(payload)
      return Buffer.byteLength(payload)
    }
    if(!mobile&&req.headers.host!==host) return send(403,error('denied'))
    const path=req.url==='/'?'/panel.html':req.url
    if(req.method==='GET'&&assets.has(path))
      return send(200,assets.get(path),path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html')
    const auth=req.headers.authorization
    const fixed=Object.keys(keys).find(r=>auth==='Bearer '+keys[r])
    const allowMcp=!mobile||(remoteMcp&&!!publicUrl)
    const pairing=clients&&allowMcp&&path==='/connect'
    const peer=clients&&allowMcp&&path==='/agent'&&!fixed
    const transfer=files&&path==='/file'
    const qUpload=quarantine&&path==='/quarantine'
    const checking=mobile&&path==='/proof'
    const origin=mobile&&publicUrl?publicUrl.origin:'http://'+req.headers.host
    if(req.method!=='POST'||(!checking&&!transfer&&!qUpload&&!pairing&&!['/api','/agent'].includes(path))||
       (usePasskey&&!peer&&!pairing&&(mobile?!!fixed:!fixed))||
       (path==='/agent'&&!peer&&!['A','B'].includes(fixed))||req.headers.origin!==origin||
       req.headers['content-type']!=='application/json') return send(403,error('denied'))
    if((transfer||qUpload)&&fixed!=='operator'&&!device.authenticate(auth))return send(403,error('denied'))
    const rateKey=(req.headers['x-forwarded-for']?.split(',')[0]?.trim()||req.socket.remoteAddress||'local')
    if((pairing||checking)&&!allowRate(`${path}:${rateKey}`))return send(429,error('rate_limited'))
    let body
    try{
      const chunks=[]
      let size=0
      const maxBody=qUpload?Math.ceil(DEFAULT_MAX_BYTES*4/3)+1024:transfer?limit*4/3+512:checking?16384:1024
      for await(const chunk of req){
        chunks.push(chunk)
        size+=chunk.length
        if(size>maxBody)return send(413,error('size'))
      }
      body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    }catch{return send(400,error('schema'))}
    try{
      const cancel=new AbortController()
      res.once('close',()=>cancel.abort())
      if(res.destroyed)return
      if(pairing){
        if(!body||Object.keys(body).join()!=='action')return send(400,error('schema'))
        if(!auth&&body.action==='begin'){
          const result=clients.begin({autoApprove:autoApproveLocal&&!mobile})
          return send(result.error?409:200,result)
        }
        const client=clients.authenticate(auth)
        if(client&&body.action==='close')return send(200,clients.drop(client))
        return send(403,error('denied'))
      }
      if(peer){
        const client=clients.authenticate(auth)
        if(!client)return send(403,error('denied'))
        if(!client.approved)return send(409,error('pair_required'))
        const signal=AbortSignal.any([cancel.signal,client.controller.signal])
        const result=await agentCommand(queue,client.owner,body,signal,reader)
        if(res.destroyed)return
        if(clients.authenticate(auth)!==client)return send(403,error('denied'))
        const sent=send(result.error?409:200,result)
        const jobId=typeof body?.args?.[1]==='string'&&UUID_RE.test(body.args[1])?body.args[1]:result?.job
        if(typeof jobId==='string'&&UUID_RE.test(jobId)){
          const state=result?.state??queue.peek(jobId)?.state??'waiting'
          const errClass=typeof result?.error==='string'&&/^[a-z_]{1,32}$/.test(result.error)?result.error:null
          audit.record({job:jobId,client:client.owner,state,durationMs:Math.max(0,now()-started),errorClass:errClass,bytes:sent})
        }
        return
      }
      if(!!transfer!==(body?.action==='attach'))return send(403,error('denied'))
      if(!!qUpload!==(body?.action==='quarantineIntake'))return send(403,error('denied'))
      if(path==='/api'&&body?.action==='claim'&&Object.keys(body).length===1){
        if(!allowRate(`claim:${rateKey}`))return send(429,error('rate_limited'))
        const result=device.claim(auth)
        return send(result.error?403:200,result)
      }
      // Revalidate after reading a possibly slow request, and after async preview.
      const session=fixed?undefined:device.authenticate(auth)
      if(!fixed&&!session)return send(403,error('denied'))
      if(checking){
        const {proof}=await import('./passkey.js')
        const result=await proof(device,session,auth,origin,body,now,queue)
        return send(result.error?409:200,result)
      }
      const actor=fixed??'phone'
      const result=await (path==='/agent'?agentCommand(queue,fixed,body,cancel.signal,reader):
        dispatch(queue,actor,body,readInvoice,device,session,bridge,files,clients,ext))
      if(session&&!['disconnect','halt'].includes(body?.action)&&device.authenticate(auth)!==session)
        return send(403,error('denied'))
      if(res.destroyed)return
      if(usePasskey&&fixed==='operator'&&result.invite){
        result.passkey=true
        if(publicUrl)result.origin=publicUrl.origin
      }
      const sent=send(result.error?409:200,result)
      const jobId=typeof body?.job==='string'&&UUID_RE.test(body.job)?body.job:
        (typeof body?.args?.[1]==='string'&&UUID_RE.test(body.args[1])?body.args[1]:result?.job)
      if(typeof jobId==='string'&&UUID_RE.test(jobId)){
        const state=result?.state??queue.peek(jobId)?.state??'waiting'
        const errClass=typeof result?.error==='string'&&/^[a-z_]{1,32}$/.test(result.error)?result.error:null
        audit.record({job:jobId,client:actor,state,durationMs:Math.max(0,now()-started),errorClass:errClass,bytes:sent})
      }
    }catch{send(503,error('unavailable'))}
  })
  server.once('listening',()=>{
    if(portFile&&pair){
      mkdirSync(dirname(portFile),{recursive:true,mode:0o700})
      writeFileSync(portFile,String(server.address().port)+'\n',{mode:0o600})
    }
  })
  server.once('close',()=>{
    if(portFile)rmSync(portFile,{force:true})
    bridge?.stop()
    files?.clear()
    clients?.close()
    vault?.close()
    quarantine?.clear()
    try{device.revoke()}catch{}
  })
  return {server,keys,audit}
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const dbArg=process.argv.find(a=>a.startsWith('--db='))
  const explicitDb=dbArg?dbArg.slice('--db='.length):process.env.DUMEN_DB_PATH||null
  if(dbArg&&!explicitDb)throw Error('invalid_db')
  const dbPath=explicitDb?resolve(explicitDb):'.runtime/panel.db'
  const explicitPortFile=process.env.DUMEN_PORT_FILE?resolve(process.env.DUMEN_PORT_FILE):null
  process.chdir(resolve(dirname(fileURLToPath(import.meta.url)),'..'))
  mkdirSync('.runtime',{recursive:true,mode:0o700})
  mkdirSync(dirname(dbPath),{recursive:true,mode:0o700})
  const init=process.argv.includes('--init')||(process.argv.includes('--ensure-init')&&!existsSync(dbPath))
  const {runDemo:driver,readInvoice,documentDriver}=process.argv.includes('--chrome')?await import('./driver.js'):{runDemo:()=>true}
  const queue=(init?createQueue:openQueue)(dbPath,driver)
  if(process.argv.includes('--seed')&&!queue.dashboard().length)queue.enqueue('A','amount','login')
  const vm=process.argv.includes('--vm')
  if(vm&&readInvoice)throw Error('Choose --vm or --chrome')
  const reader=process.argv.includes('--catalog')?(await import('./public-driver.js')).readPublic:undefined
  const pair=process.argv.includes('--pair')
  const remoteMcp=process.argv.includes('--remote-mcp')
  const autoApproveLocal=process.argv.includes('--auto-approve-local')||process.env.DUMEN_AUTO_APPROVE_LOCAL==='1'
  const vault=process.argv.includes('--profiles')?(await import('./profile.js')).createProfileVault('.runtime/profiles',{keyDir:'.runtime/keys'}):null
  const quarantine=process.argv.includes('--quarantine')?(await import('./quarantine.js')).createQuarantine('.runtime/quarantine'):null
  const originArg=process.argv.find(a=>a.startsWith('--public-origin='))
  const publicOrigin=originArg?originArg.slice('--public-origin='.length):process.env.DUMEN_PUBLIC_ORIGIN||null
  if(remoteMcp&&(!pair||!publicOrigin))throw Error('remote_mcp_requires_pair_and_public_origin')
  const portArg=process.argv.find(a=>a.startsWith('--port='))
  const port=portArg?Number(portArg.slice('--port='.length)):0
  if(portArg&&(!Number.isInteger(port)||port<1024||port>65535))throw Error('invalid_port')
  const bindArg=process.argv.find(a=>a.startsWith('--bind='))
  const bindHost=bindArg?bindArg.slice('--bind='.length):process.env.DUMEN_BIND||'127.0.0.1'
  if(!['127.0.0.1','0.0.0.0','::1'].includes(bindHost))throw Error('invalid_bind')
  const portFile=pair?(explicitPortFile||'.runtime/mcp-port'):null
  const {server,keys}=panel(queue,readInvoice,Date.now,vm,process.argv.includes('--passkey'),documentDriver,reader,pair,{
    vault,quarantine,serviceRoot:'.runtime',publicOrigin,portFile,remoteMcp,autoApproveLocal
  })
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>server.close(()=>process.exit(0)))
  server.listen(port,bindHost,()=>{
    if(pair)console.log('MCP · node local/mcp.js --pair '+server.address().port)
    if(publicOrigin)console.log('HTTPS · '+publicOrigin)
    if(remoteMcp)console.log('REMOTE MCP · node local/mcp-launch.js --remote='+publicOrigin)
    for(const [role,key] of Object.entries(keys))if(!pair||role==='operator')
      console.log(role,'http://127.0.0.1:'+server.address().port+'/#'+key)
  })
}
