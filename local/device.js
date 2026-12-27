import {randomUUID} from 'node:crypto'

// Local rehearsal only. One pending invitation OR one limited browser session.
// A GET, even with a #fragment, never redeems an invitation.
export function deviceSession(q,now=Date.now,passkey=false){
  let active,timer
  function revoke(){
    const old=active
    active=undefined
    clearTimeout(timer)
    if(old?.lock)q.release(old.job,old.rev,old.lock)
    return {closed:true}
  }
  function check(){
    if(active&&now()>=Math.min(active.expires,active.pulse))revoke()
    return active
  }
  function watch(){
    clearTimeout(timer)
    if(!active)return
    timer=setTimeout(()=>{
      try{if(check())watch()}catch{active=undefined}
    },Math.max(1,Math.min(active.expires,active.pulse)-now()))
    timer.unref()
  }
  function status(){
    const s=check()
    return s?{phase:s.phase,code:s.phase==='register'?undefined:s.code,seconds:Math.ceil((s.expires-now())/1000)}:{phase:'off'}
  }
  function invite(){
    if(check())return {error:'busy'}
    active={phase:'invited',invite:'pair-'+randomUUID(),expires:now()+120000,pulse:Infinity}
    watch()
    return {invite:active.invite}
  }
  function claim(auth){
    if(check()?.phase!=='invited'||auth!=='Bearer '+active.invite)return {error:'denied'}
    active={phase:passkey?'register':'pending',key:'phone-'+randomUUID(),code:randomUUID().slice(0,8),
      expires:active.expires,pulse:now()+12000}
    watch()
    return {key:active.key,...status()}
  }
  function confirm(code){
    if(check()?.phase!=='pending'||active.code!==code)return {error:'denied'}
    active.phase='connected'
    active.expires=now()+600000
    watch()
    return status()
  }
  function authenticate(auth){
    const s=check()
    if(s?.key&&auth==='Bearer '+s.key)return s
  }
  function pulse(session){
    if(!session||check()!==session)return {error:'denied'}
    session.pulse=now()+12000
    watch()
    return status()
  }
  return {invite,claim,confirm,authenticate,pulse,revoke,status}
}
