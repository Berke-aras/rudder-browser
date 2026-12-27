import {validInput} from '../public/controls.js'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
const vm=spawn(process.argv[2],process.argv.slice(3),{stdio:['pipe','pipe','inherit']})
const secret=crypto.randomUUID(), lease=crypto.randomUUID()
let owner, pending, origin, deadline, buffer='', nextInput=0, stopped=false
const page=readFileSync(new URL('viewer.html',import.meta.url))
const script=readFileSync(new URL('viewer.js',import.meta.url))
const server=createServer(async(req,res)=>{
  const send=(code,data='',type='text/plain')=>{
    res.writeHead(code,{'Content-Type':type})
    res.end(data)
  }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  res.setHeader('Referrer-Policy','no-referrer')
  if(stopped || 'http://'+req.headers.host!==origin) return send(403)
  if(req.method==='GET' && req.url==='/') return send(200,page,'text/html; charset=utf-8')
  if(req.method==='GET' && req.url==='/viewer.js') return send(200,script,'text/javascript')
  const panelInput=process.env.DUMEN_PANEL==='1'&&req.url==='/input'
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['transfer-encoding']||(panelInput?Number(req.headers['content-length'])>96:Number(req.headers['content-length']||0)!==0)) return send(403)
  const auth=req.headers.authorization
  if(req.url==='/take' && auth==='Bearer '+secret && !owner){
    owner=res
    res.setHeader('Content-Type','text/event-stream')
    res.setHeader('X-Content-Type-Options','nosniff')
    deadline=Date.now()+6000
    res.on('close',stop)
    res.write(lease+'\n')
    return
  }
  if(!owner||Date.now()>=deadline||auth!=='Bearer '+lease) return send(403)
  if(panelInput){
    let raw=''
    try{
      for await(const chunk of req){
        raw+=chunk.toString('latin1')
        if(raw.length>96)return send(413)
      }
    }catch{return send(400)}
    const input=Buffer.from(raw,'latin1').toString('utf8')
    if(!validInput(input))return send(400)
    if(stopped||Date.now()>=deadline||Date.now()<nextInput)return send(429)
    nextInput=Date.now()+35
    vm.stdin.write('i '+Buffer.from(input).toString('base64')+'\n')
    return send(204)
  }
  if(req.url==='/stop'){send(204);return stop()}
  if(req.url==='/frame'){
    if(pending) return send(409)
    pending=res
    res.on('close',()=>{if(pending===res) stop()})
    vm.stdin.write(process.env.DUMEN_PANEL==='1'?'diff\n':'frame\n')
    return
  }
  const key=req.url.match(/^\/key\/(Tab|Return|space|BackSpace|[0-9])$/)
  const p=req.url.match(/^\/point\/(\d{1,4})\/(\d{1,3})$/)
  if(!key && !(p && +p[1]<1024 && +p[2]<768)) return send(400)
  if(Date.now()<nextInput) return send(429)
  nextInput=Date.now()+35
  vm.stdin.write((key?key[1]:'p '+p[1]+' '+p[2])+'\n')
  send(204)
})
function stop(){
  if(stopped) return
  stopped=true
  server.close()
  server.closeAllConnections()
  vm.kill('SIGKILL')
  clearInterval(watch)
}
const limit=Date.now()+600000
const watch=setInterval(()=>{if(Date.now()>=(deadline||limit)||Date.now()>=limit) stop()},200)
if(process.env.DUMEN_PANEL==='1'){
  process.stdin.on('end',stop)
  process.stdin.resume()
  process.stdout.on('error',stop)
  vm.once('exit',()=>process.stdin.destroy())
}
for(const event of ['SIGINT','SIGTERM']) process.on(event,stop)
vm.on('exit',()=>{if(!stopped) process.exitCode=1;stop()})
vm.on('error',stop)
vm.stdin.on('error',stop)
vm.stdout.on('data',data=>{
  buffer+=data.toString('ascii')
  if(buffer.length>500000) return stop()
  while(buffer.includes('\n')){
    const line=buffer.slice(0,buffer.indexOf('\n')).trim()
    buffer=buffer.slice(buffer.indexOf('\n')+1)
    if(line==='READY'&&!origin&&!server.listening){
      server.listen(0,'127.0.0.1',()=>{
        origin='http://127.0.0.1:'+server.address().port
        console.log('Dümen · '+origin+'/#'+secret)
      })
    }else if(pending&&line.startsWith('RESULT ')&&process.env.DUMEN_PANEL==='1'){
      if(!/^RESULT (?:0|[1-9]\d{0,8})\.\d{2} TRY$/.test(line))return stop()
      pending.setHeader('X-Invoice',line.slice(7))
    }else if(pending && line.startsWith('FRAME ')){
      const match=line.match(/^FRAME (waiting|human|login|review|practice|typed|dragged|scrolled|done|expired|cancelled) ([A-Za-z0-9+/]+=*)$/)
      if(!match) return stop()
      if(Date.now()>=deadline) return stop()
      const res=pending
      pending=null
      deadline=Date.now()+6000
      res.writeHead(200,{'Content-Type':'application/octet-stream','X-Demo':match[1]})
      res.end(Buffer.from(match[2],'base64'))
    }
  }
})
