import {randomUUID} from 'node:crypto'

// A comparison code identifies the request. The separate bearer never enters JSON-RPC.
export function connections(q,now=Date.now){
  const clients=new Map()
  function drop(client){
    if(!client||!clients.delete(client.code))return {error:'unknown'}
    clearTimeout(client.timer)
    client.controller.abort()
    if(client.approved)q.disconnect(client.owner)
    return {closed:true}
  }
  function check(client){
    if(!client||clients.get(client.code)!==client)return false
    if(now()>=client.until){drop(client);return false}
    return true
  }
  function expire(client,ms){
    clearTimeout(client.timer)
    client.until=now()+ms
    client.timer=setTimeout(()=>{try{drop(client)}catch{}},ms)
    client.timer.unref()
  }
  function list(){
    return [...clients.values()].filter(check).map(c=>({
      code:c.code,approved:c.approved,seconds:Math.ceil((c.until-now())/1000)
    }))
  }
  function begin({autoApprove=false}={}){
    if(q.stopped())return {error:'stopped'}
    const rows=list()
    if(rows.filter(r=>!r.approved).length>=4||rows.length>=8)return {error:'busy'}
    const id=randomUUID()
    const code=id.slice(0,8)
    if(clients.has(code))return {error:'busy'}
    const client={code,key:'M-'+randomUUID(),owner:'M-'+id,approved:!!autoApprove,auto:!!autoApprove,controller:new AbortController()}
    clients.set(code,client)
    expire(client,autoApprove?3_600_000:120_000)
    return autoApprove?{key:client.key,code,approved:true}:{key:client.key,code}
  }
  function authenticate(auth){
    const c=[...clients.values()].find(c=>auth==='Bearer '+c.key)
    if(!check(c))return
    if(c.auto&&c.approved)expire(c,3_600_000)
    return c
  }
  function decide(code,approve){
    const client=clients.get(code)
    if(!check(client))return {error:'unknown'}
    if(!approve)return drop(client)
    if(client.approved||q.stopped())return {error:'denied'}
    client.approved=true
    expire(client,1_800_000)
    return {approved:true}
  }
  function close(){
    for(const c of [...clients.values()]){
      try{drop(c)}catch{}
    }
  }
  return {list,begin,authenticate,decide,drop,close}
}
