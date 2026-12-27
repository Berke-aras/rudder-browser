import {publicView} from './catalog.js'
import {invoice} from './invoice.js'
import {valid,isWait} from './agent.js'
import {parsePublicOrigin} from './origin.js'

export function connect(input){
  if(input.length>120)return
  const match=/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#([AB]-[0-9a-f-]{36})$/.exec(input.trim())
  if(!match||Number(match[1])>65535)return
  const origin='http://127.0.0.1:'+match[1]
  return (args,signal)=>valid(args)?request(origin,match[2],args,signal).catch(()=>({error:'unavailable'})):{error:'schema'}
}

async function request(origin,key,args,cancel){
  const timeout=AbortSignal.timeout(isWait(args[0])?Number(args[3]??300)*1000+5000:20000)
  const response=await fetch(origin+'/agent',{
    method:'POST',redirect:'error',signal:cancel?AbortSignal.any([timeout,cancel]):timeout,
    headers:{Origin:origin,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(args)
  })
  let raw=''
  for await(const chunk of response.body){
    raw+=Buffer.from(chunk).toString()
    if(Buffer.byteLength(raw)>2047)return {error:'budget_exceeded'}
  }
  const data=JSON.parse(raw)
  if(data.error==='budget_exceeded'&&['wait','ready','peek'].includes(args[0])&&data.job===args[1]){
    const {job,state,rev}=summary(data)
    return {error:'budget_exceeded',job,state,rev}
  }
  if(data.error)return {error:['schema','pair_required','stopped','denied','unknown','busy','invalid_transition','key_conflict',
    'scope_denied','stale_ref','budget_exceeded'].includes(data.error)?data.error:'unavailable'}
  if(!response.ok)throw Error()
  if(args[0]==='ready'&&data.pending===true)return {pending:true}
  if(data.unchanged===true)return {unchanged:true}
  function summary({job,state,rev,recipe}){
    if(!valid(['peek',job,String(rev)])||!Number.isSafeInteger(rev)||
       !['queued','waiting','agent','sending','uncertain','done','cancelled'].includes(state))throw Error()
    const row={job,state,rev}
    if(state==='agent'&&['demo.send','demo.archive'].includes(recipe))row.recipe=recipe
    return row
  }
  if(!Array.isArray(data.items)){
    const row=summary(data)
    if(args[0]==='open'){
      if(row.job!==args[1]||row.state!=='waiting')throw Error()
      if(data.handoff==='login')return {...row,handoff:'login'}
      const view=publicView(data.view?.page,data.view?.price??data.view?.days)
      if(!view||JSON.stringify(view.links)!==JSON.stringify(data.view.links))throw Error()
      return {...row,view}
    }
    if(args[0]==='peek'&&row.job===args[1]&&row.state==='done'&&data.result){
      row.result=invoice(data.result,true)
      if(!row.result)throw Error()
    }
    return row
  }
  const result={items:data.items.map(summary)}
  if(data.cursor){
    if(!valid(['list',data.cursor]))throw Error()
    result.cursor=data.cursor
  }
  return result
}

// Standard stdio launchers connect to a local loopback port or a validated remote HTTPS panel origin.
export async function pairClient(target){
  if(typeof target!=='string'||!target.trim())return
  let origin
  if(/^[1-9]\d{0,4}$/.test(target)&&+target<=65535){
    origin='http://127.0.0.1:'+target
  }else{
    try{
      const parsed=parsePublicOrigin(target)
      if(!parsed)return
      origin=parsed.origin
    }catch{return}
  }
  async function control(action,key){
    const res=await fetch(origin+'/connect',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(3000),body:JSON.stringify({action}),
      headers:{Origin:origin,'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})}})
    if(!res.ok)throw Error()
    return res.json()
  }
  const {key,code}=await control('begin')
  if(!/^M-[a-f0-9-]{36}$/.test(key)||!/^[a-f0-9]{8}$/.test(code))return
  const call=async(args,signal)=>{
    if(!valid(args))return {error:'schema'}
    const data=await request(origin,key,args,signal).catch(()=>({error:'unavailable'}))
    return data.error==='pair_required'?{error:'pair_required',code}:data
  }
  call.close=()=>control('close',key).catch(()=>{})
  return call
}
