import {approvedResult} from './result.js'
import {tool} from './tool.js'
import {fstatSync,readSync,closeSync} from 'node:fs'
import {isWait} from './agent.js'
import {connect,pairClient} from './client.js'

// The launcher writes exactly one role URL and closes its end before initialization.
function credential(){
  const stat=fstatSync(3)
  if(!stat.isFIFO()&&!stat.isSocket())return
  const buf=Buffer.alloc(121)
  try{
    let n=0
    while(n<buf.length){
      const count=readSync(3,buf,n,buf.length-n,null)
      if(!count)return connect(buf.toString('utf8',0,n))
      n+=count
    }
  }finally{
    buf.fill(0)
    closeSync(3)
  }
}

const failure=(code,message)=>({error:{code,message}})
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
async function serve(call){
  let phase='new',waiting
  const write=reply=>new Promise(resolve=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...reply})+'\n',resolve))
  const result=data=>({result:{content:[{type:'text',text:JSON.stringify(data)}],isError:!!data.error}})
  function stopWait(){
    waiting?.controller.abort()
    waiting=undefined
  }
  async function dispatch({id,method,params={}}){
    if(!object(params))return failure(-32602,'Invalid params')
    if(method==='ping')return {result:{}}
    if(method==='initialize'&&phase==='new'){
      if(typeof params.protocolVersion!=='string'||!object(params.capabilities)||!object(params.clientInfo))
        return failure(-32602,'Invalid params')
      phase='initializing'
      return {result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},
        serverInfo:{name:'dumen',version:'0.2.0'}}}
    }
    if(phase!=='ready')return failure(-32600,'Not initialized')
    if(method==='tools/list')return {result:{tools:[tool]}}
    if(method!=='tools/call')return failure(-32601,'Method not found')
    if(params.name!==tool.name)return failure(-32602,'Unknown tool')
    const input=params.arguments
    if(!object(input)||Object.keys(input).length!==1||!Object.hasOwn(input,'args'))
      return result({error:'schema'})
    const fields=Array.isArray(input.args)&&input.args[0]==='result'
    const run=signal=>fields?approvedResult(args=>call(args,signal),input.args):call(input.args,signal)
    if(!isWait(input.args?.[0])&&!(fields&&input.args.length>2))return result(await run())
    if(waiting)return result({error:'busy'})
    // Do not block ping, cancellation or stdin EOF behind a long wait.
    const controller=new AbortController()
    waiting={id,controller}
    Promise.resolve(run(controller.signal)).then(data=>{
      if(controller.signal.aborted)return
      waiting=undefined
      return write({id,...result(data)})
    })
    return null
  }
  async function processLine(line){
    let msg
    try{msg=JSON.parse(line)}catch{return {id:null,...failure(-32700,'Parse error')}}
    if(!object(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')
      return {id:null,...failure(-32600,'Invalid request')}
    if(!Object.hasOwn(msg,'id')){
      if(msg.method==='notifications/cancelled'&&waiting&&msg.params?.requestId===waiting.id)stopWait()
      if(phase==='initializing'&&msg.method==='notifications/initialized')phase='ready'
      return
    }
    const {id}=msg
    if(!Number.isSafeInteger(id)&&!(typeof id==='string'&&id.length<=128))
      return {id:null,...failure(-32600,'Invalid id')}
    if(waiting?.id===id)return {id:null,...failure(-32600,'Duplicate id')}
    const out=await dispatch(msg)
    return out&&{id,...out}
  }
  try{
    let pending=Buffer.alloc(0)
    for await(const chunk of process.stdin){
      pending=Buffer.concat([pending,chunk])
      let end
      while((end=pending.indexOf(10))!==-1){
        if(end>8192)throw Error()
        const reply=await processLine(pending.toString('utf8',0,end))
        pending=pending.subarray(end+1)
        if(reply)await write(reply)
      }
      if(pending.length>8192)throw Error()
    }
  }finally{stopWait()}
}
try{
  const call=process.argv.length===4&&process.argv[2]==='--pair'?
    await pairClient(process.argv[3]):process.argv.length===2?credential():null
  if(!call)process.exitCode=1
  else try{await serve(call)}finally{await call.close?.()}
}catch{process.exitCode=1}
