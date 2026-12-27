import {isOwner} from './queue.js'
import {validScope} from './scope.js'
// One bounded page. Include the cursor and the CLI newline in the wire budget.
export function compactPage(rows,limit=2048){
  if(rows.error)return rows
  let page={items:[]}
  for(const row of rows){
    const items=[...page.items,row]
    const next=items.length<rows.length?{items,cursor:row.job}:{items}
    if(items.length>40||Buffer.byteLength(JSON.stringify(next)+'\n')>limit)break
    page=next
  }
  return rows.length&&!page.items.length?{error:'budget_exceeded'}:page
}

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export const isWait=cmd=>cmd==='wait'||cmd==='ready'
export function valid(args){
  if(!Array.isArray(args)||args.length>4||args.some(x=>typeof x!=='string'))return false
  const [cmd,job,rev,recipe]=args
  if(cmd==='start')return args.length===1||(args.length===2&&job==='public')||(args.length<=3&&validScope(job,rev??'user'))
  if(cmd==='list')return args.length===1||(args.length===2&&uuid.test(job))
  if(!uuid.test(job))return false
  if(cmd==='peek'&&args.length===2)return true
  if(!/^[1-9]\d*$/.test(rev)||!Number.isSafeInteger(Number(rev)))return false
  if(isWait(cmd))return args.length===3||(args.length===4&&/^[1-9]\d{0,2}$/.test(recipe)&&Number(recipe)<=300)
  if(cmd==='open')return args.length===3||(args.length===4&&/^r[1-3]$/.test(recipe))
  if(cmd==='finish')return args.length===3
  if(cmd==='act')return args.length===4&&['demo.send','demo.archive'].includes(recipe)
  return args.length===3&&['peek','yield','cancel'].includes(cmd)
}

export function agentCommand(q,owner,args,signal,reader){
  if(!isOwner(owner))return {error:'denied'}
  if(!valid(args))return {error:'schema'}
  const [cmd,job,version,recipe]=args
  const rev=Number(version)
  if(owner.startsWith('M-')&&['act','yield'].includes(cmd))return {error:'denied'}
  switch(cmd){
    case 'start':return job==='public'&&!reader?{error:'scope_denied'}:q.enqueue(owner,job,version)
    case 'open':return reader?q.browse(owner,job,rev,recipe,reader,signal):{error:'scope_denied'}
    case 'finish':return q.finishPublic(owner,job,rev)
    case 'list':return compactPage(q.agentList(owner,job))
    case 'wait':case 'ready':return q.agentWait(owner,job,rev,Number(recipe??300),signal,cmd==='ready')
    case 'peek':return q.agentPeek(owner,job,rev)
    case 'act':return q.agentAct(owner,job,rev,recipe)
    case 'yield':case 'cancel':return q.agentStop(owner,job,rev,cmd==='cancel')
  }
}
