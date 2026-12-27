import {generateRegistrationOptions,verifyRegistrationResponse,
  generateAuthenticationOptions,verifyAuthenticationResponse} from '@simplewebauthn/server'
import {parsePublicOrigin} from './origin.js'

// Allowed origins: loopback localhost (local rehearsal) or any valid public HTTPS domain.
const denied=()=>({error:'denied'})
function rpIdFor(origin){
  try{
    const u=new URL(origin)
    if(u.protocol==='http:'&&u.hostname==='localhost')return u.hostname
    if(u.protocol==='https:')return parsePublicOrigin(origin)?.hostname??null
    return null
  }catch{return null}
}
export async function proof(device,session,auth,origin,body,now,q){
  const rpID=rpIdFor(origin)
  const valid=()=>device.authenticate(auth)===session
  if(!rpID||!session||!valid()||session.verifying||!body||typeof body!=='object')return denied()
  const {action,response,job,rev}=body
  const registration=session.phase==='register'
  const taking=session.phase==='connected'&&session.credential
  if(!registration&&!taking)return denied()
  const options=action==='options'
  if(!options&&action!=='verify')return denied()
  const keys=['action']
  if(taking)keys.push('job','rev')
  if(!options)keys.push('response')
  if(Object.keys(body).sort().join()!==keys.sort().join())return denied()
  if(taking&&(!Number.isSafeInteger(rev)||typeof job!=='string'))return denied()
  session.verifying=true
  try{
    if(options){
      session.pending=undefined
      if(taking){
        const row=q.peek(job)
        if(row.rev!==rev||!['waiting','agent'].includes(row.state))return {error:'stale_ref'}
      }
      const publicKey=registration?await generateRegistrationOptions({
        rpID,rpName:'Dümen',userName:'Dümen operatör',attestationType:'none',timeout:60000,
        authenticatorSelection:{residentKey:'discouraged',userVerification:'required'}
      }):await generateAuthenticationOptions({
        rpID,timeout:60000,userVerification:'required',allowCredentials:[{id:session.credential.id}]
      })
      if(!valid())return denied()
      session.pending={challenge:publicKey.challenge,expires:now()+60000,job,rev,registration}
      return {publicKey}
    }
    const pending=session.pending
    session.pending=undefined
    if(!pending||pending.registration!==registration||pending.job!==job||pending.rev!==rev||
      pending.expires<=now()||!response||response.type!=='public-key')return denied()
    const common={response,expectedChallenge:pending.challenge,expectedRPID:rpID,
      expectedOrigin:origin,requireUserVerification:true}
    if(registration){
      const result=await verifyRegistrationResponse(common)
      if(!result.verified||!valid()||pending.expires<=now())return denied()
      session.credential=result.registrationInfo.credential
      session.phase='pending'
      return device.status()
    }
    if(response.id!==session.credential.id)return denied()
    const result=await verifyAuthenticationResponse({...common,credential:session.credential})
    if(!result.verified||!valid()||pending.expires<=now())return denied()
    session.credential.counter=result.authenticationInfo.newCounter
    const row=q.take(job,rev)
    if(row.lock)Object.assign(session,{job,rev:row.rev,lock:row.lock})
    return row
  }catch{return denied()}
  finally{session.verifying=false}
}
