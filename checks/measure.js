import {samples,correct,report,schemaBytes} from './benchmark.js'
import {writeFileSync,mkdirSync} from 'node:fs'
const model='gemma4:e4b-it-qat'
const digest='ee665637121887cf3befff38abbb1be4ee117c7db867d97a67e29049ecd7e15f'
const local=process.argv[2]==='--gemma'
const options={temperature:0,seed:42,num_ctx:2048,num_predict:96}
async function api(path,body){
  const response=await fetch('http://127.0.0.1:11434/api/'+path,{
    redirect:'error',signal:AbortSignal.timeout(120000),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  })
  if(!response.ok)throw Error('Local model HTTP '+response.status)
  return response.json()
}
const tasks=await samples()
if(local){
  const {models}=await api('tags')
  if(!models.some(m=>m.name===model&&m.digest===digest&&!m.remote_model&&!m.remote_host))
    throw Error('Expected local model missing or changed')
}
const rows=[]
for(const task of tasks){
  const row={id:task.id}
  for(const mode of task.id%2?['full','compact']:['compact','full']){
    const prompt=task[mode]
    const entry=row[mode]={bytes:Buffer.byteLength(prompt)}
    if(!local)continue
    const answer=await api('generate',{model,prompt,stream:false,think:false,format:'json',options,keep_alive:'1m'})
    if(!answer.done||answer.model!==model||!Number.isInteger(answer.prompt_eval_count)||answer.prompt_eval_count<1)
      throw Error('Missing or invalid token counts')
    entry.input=answer.prompt_eval_count
    entry.output=answer.eval_count
    entry.correct=correct(answer.response,task.expected)
  }
  rows.push(row)
  if(local)console.log(JSON.stringify(row))
}
const result={tasks:rows.length,schemaBytes,images:0,medianBytes:report(rows,'bytes')}
if(local){
  const hits=mode=>rows.filter(r=>r[mode].correct).length
  result.model=model
  result.digest=digest
  result.options=options
  result.medianTokens=report(rows,'input')
  result.hits={full:hits('full'),compact:hits('compact')}
  result.targetMet=result.hits.compact>=result.hits.full&&result.medianTokens.compact<=result.medianTokens.full*0.4
}
console.log(JSON.stringify(result))
mkdirSync('.runtime',{recursive:true,mode:0o700})
writeFileSync('.runtime/'+(local?'gemma':'bytes')+'.json',JSON.stringify({result,rows},null,2)+'\n',{mode:0o600})
