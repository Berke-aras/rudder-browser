import {validInput} from '../public/controls.js'
// One coordinator per panel. The inner viewer address and lease stay in this process.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {invoice} from './invoice.js'

const error=error=>({error})
export function screenBridge(q){
  let current
  function stop(){
    current?.close()
  }
  async function open(ref,signal){
    if(current)return error('busy')
    const child=spawn('sh',['vm/run.sh','panel'],{stdio:['pipe','pipe','ignore']})
    const controller=new AbortController()
    const session={id:randomUUID(),sequence:0,ref,controller,close}
    current=session
    let ended=false,notify,output=''
    const ready=new Promise(resolve=>notify=resolve)
    function close(){
      if(ended)return
      ended=true
      notify()
      controller.abort()
      child.stdin.end()
      signal.removeEventListener('abort',close)
      clearTimeout(session.watch)
    }
    function finish(){
      close()
      if(current===session)current=undefined
    }
    child.once('error',finish)
    child.once('close',finish)
    child.stdin.on('error',close)
    signal.addEventListener('abort',close,{once:true})
    session.watch=setTimeout(close,35000)
    child.stdout.on('data',bytes=>{
      output+=bytes
      if(output.length>512)return close()
      const match=output.match(/Dümen · (http:\/\/127\.0\.0\.1:\d{1,5})\/#([a-f0-9-]{36})\n/)
      if(match)notify(match)
    })
    try{
      const result=await ready
      if(!result||ended)throw Error()
      session.origin=result[1]
      const response=await post(session,'take',result[2])
      const stream=response.body.getReader()
      let key=''
      while(key.length<37){
        const {value,done}=await stream.read()
        if(done)throw Error()
        key+=Buffer.from(value).toString()
      }
      if(!/^[a-f0-9-]{36}\n$/.test(key)||ended)throw Error()
      session.key=key.trim()
      stream.read().then(close,close)
      clearTimeout(session.watch)
      return {screen:session.id}
    }catch{close();return error('unavailable')}
  }
  async function post(s,path,key=s.key,body){
    const res=await fetch(s.origin+'/'+path,{method:'POST',redirect:'error',body,
      headers:{Origin:s.origin,Authorization:'Bearer '+key},signal:s.controller.signal})
    if(!res.ok)throw Error()
    return res
  }
  async function request({action,job,rev,lock,screen,input}){
    const ref={job,rev,lock}
    const check=()=>q.control(job,rev,lock)
    const access=check()
    if(access.error)return access
    if(action==='screen'){
      if(access.review)return q.preview(job,rev,lock)
      return open(ref,access.signal)
    }
    const s=current
    if(!s?.key||s.controller.signal.aborted||s.id!==screen||s.ref.lock!==lock)return error('denied')
    try{
      if(action==='input'){
        if(!validInput(input))return error('schema')
        if(s.input)return error('busy')
        s.input=true
        try{await post(s,'input',s.key,input)}finally{s.input=false}
        return {sent:true}
      }
      if(s.frame)return error('busy')
      s.frame=true
      const res=await post(s,'frame')
      const pixels=Buffer.from(await res.arrayBuffer())
      const state=res.headers.get('X-Demo')
      if(pixels.length>375000||check().error||s.controller.signal.aborted)throw Error()
      s.frame=false
      if(state==='done'){
        const [amount,currency]=String(res.headers.get('X-Invoice')).split(' ')
        const data=invoice({amount,currency})
        if(!data)throw Error()
        s.close()
        return q.preview(job,rev,lock,()=>data)
      }
      if(!['waiting','human','login','review','practice','typed','dragged','scrolled'].includes(state))throw Error()
      return {state,sequence:s.sequence++,pixels:pixels.toString('base64')}
    }catch{s.close();return error('unavailable')}
  }
  return {request,stop}
}
