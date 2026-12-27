import {approvedResult} from './result.js'
import {connect} from './client.js'
import {valid} from './agent.js'

async function run(args){
  if(args[0]!=='result'&&!valid(args))return {error:'schema'}
  if(process.stdin.isTTY)return {error:'denied'}
  let input=''
  for await(const chunk of process.stdin){
    input+=chunk
    if(input.length>120)return {error:'denied'}
  }
  const call=connect(input)
  if(!call)return {error:'denied'}
  return args[0]==='result'?approvedResult(call,args):call(args)
}
const result=await run(process.argv.slice(2)).catch(()=>({error:'unavailable'}))
console.log(JSON.stringify(result))
if(result.error)process.exitCode=1
