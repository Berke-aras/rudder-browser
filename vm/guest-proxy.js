// Isolated guest-side HTTP proxy. Forwards metadata over a single O_RDWR virtio-serial fd.
// Runs as unprivileged user `egress`; the browser user cannot open the virtio port directly.
import {createServer} from 'node:http'
import {openSync,createReadStream,writeSync,readdirSync,readFileSync,closeSync} from 'node:fs'

function findPort(){
  if(process.argv[2])return process.argv[2]
  const base='/sys/class/virtio-ports'
  for(const name of readdirSync(base)){
    if(readFileSync(`${base}/${name}/name`,'utf8').trim()==='dumen.egress')return `/dev/${name}`
  }
  throw Error('missing_vport')
}

const fd=openSync(findPort(),'r+')
const pending=new Map()
let nextId=1,closed=false

function writeAll(data){
  const buf=Buffer.from(data)
  let off=0
  while(off<buf.length)off+=writeSync(fd,buf,off,buf.length-off)
}

function failAll(status=503,text='halted'){
  closed=true
  for(const entry of pending.values()){
    clearTimeout(entry.timer)
    entry.resolve({status,headers:{'content-type':'text/plain'},body:Buffer.from(text)})
  }
  pending.clear()
}

function forward(payload){
  if(closed)return Promise.resolve({status:503,headers:{'content-type':'text/plain'},body:Buffer.from('halted')})
  const id=nextId++
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{
      if(!pending.delete(id))return
      resolve({status:504,headers:{'content-type':'text/plain'},body:Buffer.from('timeout')})
    },4500)
    pending.set(id,{resolve,timer})
    try{writeAll(JSON.stringify({id,...payload})+'\n')}catch{
      clearTimeout(timer)
      pending.delete(id)
      resolve({status:503,headers:{'content-type':'text/plain'},body:Buffer.from('halted')})
    }
  })
}

let buf=''
const reader=createReadStream(null,{fd,autoClose:false})
reader.on('data',chunk=>{
  buf+=chunk.toString('utf8')
  if(buf.length>1024*1024){failAll(502,'overflow');return}
  let idx
  while((idx=buf.indexOf('\n'))!==-1){
    const line=buf.slice(0,idx)
    buf=buf.slice(idx+1)
    let msg
    try{msg=JSON.parse(line)}catch{continue}
    const entry=pending.get(msg?.id)
    if(!entry)continue
    pending.delete(msg.id)
    clearTimeout(entry.timer)
    const headers={}
    for(const name of ['content-type','location']){
      const val=msg.headers?.[name]
      if(typeof val==='string'&&!/[\r\n\0]/.test(val))headers[name]=val
    }
    const body=typeof msg.body==='string'?Buffer.from(msg.body,'base64'):Buffer.alloc(0)
    const status=Number.isInteger(msg.status)?msg.status:502
    entry.resolve({status,headers,body})
  }
})
reader.on('error',()=>failAll())
reader.on('end',()=>failAll())

const rejectSocket=(socket,status)=>{
  socket.on('error',()=>{})
  const text=status===503?'Service Unavailable':'Forbidden'
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

const server=createServer(async(req,res)=>{
  res.on('error',()=>{})
  const hasBody=!!req.headers['transfer-encoding']||(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')
  const method=hasBody&&req.method==='GET'?'INVALID':req.method
  if(hasBody)req.resume()
  const reply=await forward({method,url:req.url??'',host:req.headers.host??''})
  if(res.destroyed)return
  res.writeHead(reply.status,{'cache-control':'no-store',...reply.headers})
  res.end(reply.body)
})

server.on('connect',async(req,socket)=>{
  socket.on('error',()=>{})
  const reply=await forward({method:'CONNECT',url:req.url??'',host:req.headers.host??''})
  rejectSocket(socket,reply.status===503?503:403)
})

server.on('upgrade',async(req,socket)=>{
  socket.on('error',()=>{})
  const reply=await forward({method:'GET',url:req.url??'',host:req.headers.host??'',upgrade:true})
  rejectSocket(socket,reply.status===503?503:403)
})

server.listen(3128,'127.0.0.1',()=>console.log('EGRESS_PROXY_READY'))
process.on('SIGTERM',()=>{
  failAll()
  server.close(()=>{try{closeSync(fd)}catch{};process.exit(0)})
})
