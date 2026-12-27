// Synthetic network only. Documentation addresses never reach the OS resolver.
import {createServer,get} from 'node:http'
import {isIP} from 'node:net'

export const pinned=new Set(['192.0.2.10','2001:db8::10'])

function expandIpv6(ip){
  if(ip.includes('.'))return null
  const halves=ip.toLowerCase().split('::')
  if(halves.length>2)return null
  const parse=part=>part===''?[]:part.split(':').map(chunk=>{
    if(!/^[0-9a-f]{1,4}$/.test(chunk))return -1
    return parseInt(chunk,16)
  })
  const left=parse(halves[0])
  const right=halves.length===2?parse(halves[1]):[]
  if(left.includes(-1)||right.includes(-1))return null
  if(halves.length===1)return left.length===8?left:null
  const missing=8-left.length-right.length
  if(missing<1)return null
  return [...left,...Array(missing).fill(0),...right]
}

export function isForbiddenIp(ip){
  if(typeof ip!=='string'||!ip||/[\s%]/.test(ip))return true
  const v4=ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if(v4){
    const parts=v4.slice(1)
    if(parts.some(p=>p.length>1&&p.startsWith('0')))return true
    const [a,b,c,d]=parts.map(Number)
    if([a,b,c,d].some(n=>n>255))return true
    return a===0||a===10||a===127||a>=224||
      (a===100&&b>=64&&b<=127)||
      (a===169&&b===254)||
      (a===172&&b>=16&&b<=31)||
      (a===192&&b===168)
  }
  if(isIP(ip)!==6)return true
  const g=expandIpv6(ip)
  if(!g)return true
  const prefixZero=g[0]===0&&g[1]===0&&g[2]===0&&g[3]===0&&g[4]===0
  if(prefixZero&&g[5]===0)return true // ::/96 (includes :: and ::1)
  if(prefixZero&&g[5]===0xffff)return true // ::ffff:0:0/96 IPv4-mapped
  if((g[0]&0xffc0)===0xfe80)return true // fe80::/10 link-local
  if((g[0]&0xfe00)===0xfc00)return true // fc00::/7 ULA
  if((g[0]&0xff00)===0xff00)return true // ff00::/8 multicast
  return false
}

export async function authorize(raw,host,resolve){
  try{
    if(typeof raw!=='string'||!raw.startsWith('http://site.test/')||
       host!=='site.test'||/[\s\\#]/.test(raw)||raw.length>2048) return null
    const url=new URL(raw)
    if(url.origin!=='http://site.test'||url.username||url.password) return null
    const ips=await resolve(url.hostname)
    if(!Array.isArray(ips)||!ips.length||
       !ips.every(ip=>!isForbiddenIp(ip)&&pinned.has(ip))||
       isForbiddenIp(ips[0])||!pinned.has(ips[0]))return null
    return {ip:ips[0],path:url.pathname+url.search}
  }catch{return null}
}

const textReply=(status,text)=>({status,headers:{'content-type':'text/plain'},body:Buffer.from(text)})

export async function fetchAuthorized({method,url,host,upgrade=false,resolve,routes,signal,counts,maxBytes=262144,timeoutMs=2500}){
  if(signal?.aborted){counts.aborted=(counts.aborted??0)+1;return textReply(503,'halted')}
  if(method==='CONNECT'){counts.tunnel++;return textReply(403,'blocked')}
  if(upgrade===true){counts.upgrade++;return textReply(403,'blocked')}
  if(method!=='GET'){counts.denied++;return textReply(403,'blocked')}
  const target=await authorize(url,host,resolve)
  if(signal?.aborted){counts.aborted=(counts.aborted??0)+1;return textReply(503,'halted')}
  if(!target||!Number.isInteger(routes.get(target.ip))){counts.denied++;return textReply(403,'blocked')}
  counts.allowed++
  return new Promise(resolveReply=>{
    let settled=false
    const done=value=>{
      if(settled)return
      settled=true
      signal?.removeEventListener('abort',onAbort)
      resolveReply(value)
    }
    const upstream=get({hostname:target.ip.includes(':')?'::1':'127.0.0.1',port:routes.get(target.ip),
      path:target.path,agent:false,headers:{Host:'site.test'}},response=>{
      const headers={}
      for(const name of ['content-type','location']){
        const val=response.headers[name]
        if(typeof val==='string'&&!/[\r\n\0]/.test(val))headers[name]=val
      }
      const chunks=[]
      let size=0
      response.on('data',chunk=>{
        size+=chunk.length
        if(size>maxBytes){
          upstream.destroy()
          done(textReply(502,'too_large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end',()=>done({status:response.statusCode??502,headers,body:Buffer.concat(chunks)}))
      response.on('error',()=>done(textReply(502,'upstream_error')))
    })
    const onAbort=()=>{
      counts.aborted=(counts.aborted??0)+1
      upstream.destroy()
      done(textReply(503,'halted'))
    }
    signal?.addEventListener('abort',onAbort,{once:true})
    upstream.setTimeout(timeoutMs,()=>{upstream.destroy();done(textReply(504,'timeout'))})
    upstream.on('error',()=>done(textReply(502,'upstream_error')))
  })
}

// No generic forwarding, external DNS, or caller-selected upstream sockets.
export function labGateway({resolve,ports}){
  const routes=new Map([...pinned].map(ip=>[ip,ports[ip]]))
  const counts={allowed:0,denied:0,tunnel:0,upgrade:0}
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    function reject(){
      counts.denied++
      res.writeHead(403)
      res.end('blocked')
    }
    if(req.method!=='GET'||req.headers['transfer-encoding']||req.headers['content-length'])return reject()
    const target=await authorize(req.url,req.headers.host,resolve)
    if(res.destroyed)return
    if(!target||!Number.isInteger(routes.get(target.ip)))return reject()
    counts.allowed++
    const upstream=get({hostname:target.ip.includes(':')?'::1':'127.0.0.1',port:routes.get(target.ip),path:target.path,
      agent:false,headers:{Host:'site.test'}},response=>{
      const headers={}
      for(const name of ['content-type','location']){
        if(response.headers[name])headers[name]=response.headers[name]
      }
      res.writeHead(response.statusCode,headers)
      response.on('error',()=>res.destroy())
      response.pipe(res)
    })
    upstream.setTimeout(2500,()=>upstream.destroy())
    upstream.on('error',()=>{
      if(res.headersSent)return res.destroy()
      res.writeHead(502)
      res.end()
    })
    res.on('close',()=>upstream.destroy())
  })
  for(const [event,metric] of [['connect','tunnel'],['upgrade','upgrade']]){
    server.on(event,(_req,socket)=>{
      counts[metric]++
      socket.on('error',()=>{})
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    })
  }
  return {server,counts}
}
