// Zero-secret local counters and cloud-safe task briefs.
const STATES=['queued','waiting','agent','sending','uncertain','done','cancelled']
const REASONS=['login','otp','challenge','unsupported','user']
const id=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)

function median(values){
  if(!values.length)return 0
  const sorted=[...values].sort((a,b)=>a-b)
  const mid=Math.floor(sorted.length/2)
  return sorted.length%2?sorted[mid]:Math.round((sorted[mid-1]+sorted[mid])/2)
}

export function summarizeQueue(db){
  const states=Object.fromEntries(STATES.map(s=>[s,0]))
  for(const row of db.prepare('SELECT state, count(*) AS n FROM jobs GROUP BY state').all()){
    if(Object.hasOwn(states,row.state))states[row.state]=row.n
  }
  const reasons=Object.fromEntries(REASONS.map(r=>[r,0]))
  for(const row of db.prepare('SELECT reason, count(*) AS n FROM scopes GROUP BY reason').all()){
    if(Object.hasOwn(reasons,row.reason))reasons[row.reason]=row.n
  }
  const reads=db.prepare('SELECT bytes, calls FROM read_usage').all()
  const totalBytes=reads.reduce((sum,r)=>sum+r.bytes,0)
  const totalCalls=reads.reduce((sum,r)=>sum+r.calls,0)
  const jobs=Object.values(states).reduce((sum,n)=>sum+n,0)
  return {
    jobs,
    states,
    reasons,
    reads:{
      jobs:reads.length,
      totalCalls,
      totalBytes,
      medianBytes:median(reads.map(r=>r.bytes))
    }
  }
}

// Produces a bounded, secret-free summary suitable for manual handoff to a cloud AI without MCP.
export function safeBrief({job,rev,state,scope,result}={}){
  if(!id(job)||!Number.isSafeInteger(rev)||rev<1||!STATES.includes(state))return null
  const parts=[`Dümen görevi ${job.slice(0,8)}`, `durum=${state}`, `sürüm=${rev}`]
  if(scope){
    if(!['amount','currency','both'].includes(scope.fields)||!REASONS.includes(scope.reason))return null
    parts.push(`neden=${scope.reason}`, `alan=${scope.fields}`)
  }
  if(result!==undefined){
    if(!result||typeof result!=='object'||Array.isArray(result))return null
    const keys=Object.keys(result).sort()
    if(!keys.length||keys.some(k=>!['amount','currency'].includes(k)))return null
    const safe={}
    if(Object.hasOwn(result,'amount')){
      if(typeof result.amount!=='string'||!/^(?:0|[1-9]\d{0,8})\.\d{2}$/.test(result.amount))return null
      safe.amount=result.amount
    }
    if(Object.hasOwn(result,'currency')){
      if(result.currency!=='TRY')return null
      safe.currency='TRY'
    }
    parts.push(`sonuç=${JSON.stringify(safe)}`)
  }
  return parts.join(' · ')
}

const CLIENT_RE=/^(?:A|B|operator|phone|M-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/
const ERROR_CLASS_RE=/^[a-z_]{1,32}$/
const AUDIT_KEYS='bytes client durationMs errorClass job state'

// Bounded 7-day zero-secret audit log matching GUVENLIK.md allowed metadata fields.
export function createAuditLog({now=Date.now,retentionMs=7*24*60*60*1000,maxEntries=2000}={}){
  const rows=[]
  function sweep(){
    const cutoff=now()-retentionMs
    let removed=0
    while(rows.length&&rows[0].at<=cutoff){rows.shift();removed++}
    return {removed}
  }
  function record(entry){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))return {error:'schema'}
    if(Object.keys(entry).sort().join(' ')!==AUDIT_KEYS)return {error:'schema'}
    const {job,client,state,durationMs,errorClass,bytes}=entry
    if(!id(job)||typeof client!=='string'||!CLIENT_RE.test(client)||!STATES.includes(state))return {error:'schema'}
    if(!Number.isSafeInteger(durationMs)||durationMs<0||!Number.isSafeInteger(bytes)||bytes<0)return {error:'schema'}
    if(errorClass!==null&&(typeof errorClass!=='string'||!ERROR_CLASS_RE.test(errorClass)))return {error:'schema'}
    sweep()
    const item={at:now(),job,client,state,durationMs,errorClass,bytes}
    rows.push(item)
    if(rows.length>maxEntries)rows.shift()
    return {ok:true}
  }
  function entries(){
    sweep()
    return rows.map(r=>({...r}))
  }
  function summary(){
    sweep()
    const errorClasses={}
    for(const r of rows){
      if(r.errorClass)errorClasses[r.errorClass]=(errorClasses[r.errorClass]??0)+1
    }
    return {
      total:rows.length,
      errorClasses,
      medianDurationMs:median(rows.map(r=>r.durationMs)),
      medianBytes:median(rows.map(r=>r.bytes))
    }
  }
  return {record,sweep,entries,summary}
}
