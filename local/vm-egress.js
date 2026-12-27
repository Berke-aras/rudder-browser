// Host-side Unix-socket gateway for a QEMU virtio-serial egress port.
// Accepts one guest connection, speaks bounded NDJSON, and routes only via fetchAuthorized.
import {createServer} from 'node:net'
import {chmodSync,unlinkSync} from 'node:fs'
import {pinned,fetchAuthorized} from './egress.js'

const hasCtrl=s=>/[\r\n\0]/.test(s)
function parseRequest(line){
  let msg
  try{msg=JSON.parse(line)}catch{return {error:true,id:0}}
  if(!msg||typeof msg!=='object'||Array.isArray(msg))return {error:true,id:0}
  const id=Number.isSafeInteger(msg.id)&&msg.id>0?msg.id:0
  const keys=Object.keys(msg)
  if(keys.some(k=>!['id','method','url','host','upgrade'].includes(k)))return {error:true,id}
  if(!id||typeof msg.method!=='string'||typeof msg.url!=='string'||typeof msg.host!=='string')return {error:true,id}
  if(hasCtrl(msg.method)||hasCtrl(msg.url)||hasCtrl(msg.host))return {error:true,id}
  if(msg.upgrade!==undefined&&typeof msg.upgrade!=='boolean')return {error:true,id}
  return {id,method:msg.method,url:msg.url,host:msg.host,upgrade:msg.upgrade===true}
}

export function vmEgressGateway({socketPath,resolve,ports,maxConcurrent=8,maxLineBytes=4096,maxBodyBytes=262144,timeoutMs=2500}){
  const routes=new Map([...pinned].map(ip=>[ip,ports[ip]]))
  const counts={allowed:0,denied:0,tunnel:0,upgrade:0,aborted:0,malformed:0}
  const controller=new AbortController()
  let halted=false,closed=false,active=null,inFlight=0
  const send=(socket,id,status,headers,body)=>{
    if(socket.destroyed||closed)return
    try{socket.write(JSON.stringify({id,status,headers,body:body.toString('base64')})+'\n')}catch{}
  }
  const server=createServer(socket=>{
    if(active||closed){socket.destroy();return}
    active=socket
    socket.on('error',()=>{})
    socket.on('close',()=>{if(active===socket)active=null})
    let buf=Buffer.alloc(0)
    socket.on('data',chunk=>{
      if(closed||socket.destroyed)return
      buf=Buffer.concat([buf,chunk])
      let idx
      while((idx=buf.indexOf(10))!==-1){
        if(idx>maxLineBytes){counts.malformed++;socket.destroy();return}
        const line=buf.toString('utf8',0,idx)
        buf=buf.subarray(idx+1)
        const req=parseRequest(line)
        if(req.error){
          counts.malformed++
          send(socket,req.id,400,{'content-type':'text/plain'},Buffer.from('bad_request'))
          continue
        }
        if(halted){
          counts.aborted++
          send(socket,req.id,503,{'content-type':'text/plain'},Buffer.from('halted'))
          continue
        }
        if(inFlight>=maxConcurrent){
          send(socket,req.id,429,{'content-type':'text/plain'},Buffer.from('busy'))
          continue
        }
        inFlight++
        fetchAuthorized({method:req.method,url:req.url,host:req.host,upgrade:req.upgrade,
          resolve,routes,signal:controller.signal,counts,maxBytes:maxBodyBytes,timeoutMs})
          .then(res=>send(socket,req.id,res.status,res.headers,res.body))
          .catch(()=>send(socket,req.id,502,{'content-type':'text/plain'},Buffer.from('upstream_error')))
          .finally(()=>{inFlight--})
      }
      if(buf.length>maxLineBytes){counts.malformed++;socket.destroy()}
    })
  })
  const unlink=()=>{try{unlinkSync(socketPath)}catch{}}
  const ready=new Promise((resolveReady,rejectReady)=>{
    server.once('error',rejectReady)
    server.listen(socketPath,()=>{
      try{chmodSync(socketPath,0o600)}catch(err){rejectReady(err);return}
      resolveReady(socketPath)
    })
  })
  function halt(){
    if(halted)return
    halted=true
    controller.abort()
  }
  async function close(){
    if(closed)return
    closed=true
    halt()
    active?.destroy()
    active=null
    await new Promise(r=>{
      if(!server.listening){unlink();r();return}
      server.close(()=>{unlink();r()})
    })
  }
  return {ready,counts,halt,close}
}
