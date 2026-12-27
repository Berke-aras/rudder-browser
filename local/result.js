import {invoice} from './invoice.js'
import {valid} from './agent.js'

// Local handoff for a terminal or a program that only needs the approved fields.
export async function approvedResult(call,args){
  const [,job]=args
  if(args.length===2){
    if(!valid(['peek',job]))return {error:'schema'}
  }else{
    const wait=['ready',...args.slice(1)]
    if(!valid(wait))return {error:'schema'}
    const row=await call(wait)
    if(row.error)return {error:row.error}
    if(row.pending)return {error:'pending'}
    if(row.job!==job)return {error:'unavailable'}
    if(row.state!=='done')return {error:'no_result'}
  }
  const row=await call(['peek',job])
  if(row.error)return {error:row.error}
  if(row.job!==job||row.state!=='done')return {error:'no_result'}
  return invoice(row.result,true)??{error:'no_result'}
}
