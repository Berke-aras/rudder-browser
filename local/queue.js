import {publicView,target} from './catalog.js'
import {validScope,permits} from './scope.js'
import {summarizeQueue} from './metrics.js'
// P1 synthetic driver only. One process owns this database until close.
import {invoice} from './invoice.js'
import { DatabaseSync } from 'node:sqlite'
import { statSync, openSync, closeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const id = value => typeof value==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
export const isOwner=value=>value==='A'||value==='B'||(typeof value==='string'&&value.startsWith('M-')&&id(value.slice(2)))
const fail = error => ({error})
const readLimit=12*1024
const payloadSize=value=>Buffer.byteLength(JSON.stringify(value)+'\n')
const minimumRead=payloadSize({unchanged:true})
const minimumReady=payloadSize({pending:true})
const summary = ({job,state,rev}) => ({job,state,rev})

export function createQueue(file,driver,now=Date.now){
  closeSync(openSync(file,'wx',0o600))
  return connect(file,driver,now,true)
}

export function openQueue(file,driver,now=Date.now){
  return connect(file,driver,now,false)
}

function connect(file,driver,now,initialize){
  if(typeof driver!=='function') throw Error('invalid_driver')
  const results=new Map()
  const waits=new Map()
  const changed=new Set()
  let generation=0
  let browsing
  let running
  let db, closed=false, grant=null, human=null, identity
  try{
    const before=statSync(file,{bigint:true})
    if(!before.isFile() || (!initialize && !before.size)) throw Error()
    identity=before
    db=new DatabaseSync(file,{timeout:0})
  }catch{throw Error('unavailable')}
  function checkFile(){
    const {dev,ino}=statSync(file,{bigint:true})
    if(identity && (identity.dev!==dev || identity.ino!==ino)) throw Error('unavailable')
    identity={dev,ino}
  }
  function close(){
    for(const wait of waits.values())wait.abort()
    clearTimeout(human?.timer)
    human?.abort.abort()
    running?.abort()
    browsing?.abort()
    grant=human=null
    for(const entry of results.values())clearTimeout(entry.timer)
    results.clear()
    if(!closed){closed=true;db.close()}
  }
  function atomic(fn){
    if(closed) throw Error('unavailable')
    try{
      checkFile()
      db.exec('BEGIN EXCLUSIVE')
      const result=fn()
      db.exec('COMMIT')
      checkFile()
      if(changed.size)generation++
      for(const wait of waits.values())if(changed.has(wait.job))queueMicrotask(wait.check)
      changed.clear()
      return result
    }catch{
      try{db.exec('ROLLBACK')}catch{}
      close()
      throw Error('unavailable')
    }
  }
  const find=job=>db.prepare('SELECT * FROM jobs WHERE job=?').get(job)
  function change(job,state){
    changed.add(job)
    if(browsing?.job===job)browsing.abort()
    db.prepare('UPDATE jobs SET state=?,rev=rev+1 WHERE job=?').run(state,job)
    if(grant?.job===job) grant=null
    if(human?.job===job){clearTimeout(human.timer);human.abort.abort();human=null}
    return summary(find(job))
  }
  function advance(){
    const next=db.prepare(`UPDATE jobs SET state='waiting',rev=rev+1
      WHERE seq=(SELECT min(seq) FROM jobs WHERE state='queued')
      AND NOT EXISTS(SELECT 1 FROM jobs WHERE state IN ('waiting','agent','sending','uncertain')) RETURNING job`).get()
    if(next)changed.add(next.job)
  }
  try{
    db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON')
    atomic(()=>{
      if(initialize) db.exec(`CREATE TABLE jobs(
        seq INTEGER PRIMARY KEY, job TEXT UNIQUE NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','waiting','agent','sending','uncertain','done','cancelled')),
        rev INTEGER NOT NULL, op_key TEXT UNIQUE, request_rev INTEGER, recipe TEXT
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_active ON jobs((1))
        WHERE state IN ('waiting','agent','sending','uncertain');
      PRAGMA user_version=1;`)
      const version=db.prepare('PRAGMA user_version').get().user_version
      if(![1,2].includes(version))throw Error()
      if(version===2){
        const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name)
        for(const table of ['jobs','owners','scopes','catalog','halt','read_usage'])
          if(!tables.includes(table))throw Error()
      }
      if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error()
      db.exec('CREATE TABLE IF NOT EXISTS halt (flag INTEGER PRIMARY KEY CHECK(flag=1)) STRICT')
      db.exec(`CREATE TABLE IF NOT EXISTS owners(job TEXT PRIMARY KEY REFERENCES jobs(job), owner TEXT NOT NULL) STRICT`)
      db.exec(`CREATE TABLE IF NOT EXISTS scopes(
        job TEXT PRIMARY KEY REFERENCES jobs(job), fields TEXT NOT NULL, reason TEXT NOT NULL
      ) STRICT`)
      db.exec(`CREATE TABLE IF NOT EXISTS catalog(
        job TEXT PRIMARY KEY REFERENCES jobs(job), page TEXT NOT NULL, steps INTEGER NOT NULL, shown INTEGER
      ) STRICT`)
      db.exec(`CREATE TABLE IF NOT EXISTS read_usage(
        job TEXT PRIMARY KEY REFERENCES jobs(job), bytes INTEGER NOT NULL, calls INTEGER NOT NULL
      ) STRICT`)
      if(db.prepare('PRAGMA foreign_key_check').get())throw Error()
      if(db.prepare("SELECT 1 FROM scopes WHERE fields NOT IN ('amount','currency','both') OR reason NOT IN ('login','otp','challenge','unsupported','user') LIMIT 1").get())throw Error()
      if(db.prepare("SELECT 1 FROM catalog WHERE page NOT IN ('home','plans','basic','plus','delivery') OR steps NOT BETWEEN 0 AND 8 LIMIT 1").get())throw Error()
      if(db.prepare('SELECT 1 FROM catalog JOIN scopes USING(job) LIMIT 1').get())throw Error()
      db.exec('PRAGMA user_version=2')
      // A paired stdio identity cannot sign in again after a server restart.
      db.exec(`UPDATE jobs SET state='cancelled',rev=rev+1
        WHERE state IN ('queued','waiting','agent') AND job IN (SELECT job FROM owners WHERE owner LIKE 'M-%')`)
      db.exec(`UPDATE jobs SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'waiting' END,
        rev=rev+1 WHERE state IN ('agent','waiting','sending','uncertain');`)
      advance()
    })
  }catch{close();throw Error('unavailable')}
  const stopped=()=>!!db.prepare('SELECT flag FROM halt').get()
  function current(job){
    if(!id(job)) return
    const row=find(job)
    if((row?.state==='agent' && (!grant || now()>=grant.until)) ||
       (human?.job===job && now()>=human.until)){
      change(job,'waiting')
      return find(job)
    }
    return row
  }
  function checked(job,rev,states,fn){
    return atomic(()=>{
      const row=current(job)
      if(!row) return fail('unknown')
      if(row.rev!==rev) return fail('stale_ref')
      if(!states.includes(row.state)) return fail('invalid_transition')
      return fn()
    })
  }
  function finish(job,state){
    const result=change(job,state)
    advance()
    return result
  }
  function publicJob(job){
    return db.prepare('SELECT page,steps,shown FROM catalog WHERE job=?').get(job)
  }
  function scopeOf(job){
    return db.prepare('SELECT fields,reason FROM scopes WHERE job=?').get(job)
  }
  function ownerOf(job){
    return db.prepare('SELECT owner FROM owners WHERE job=?').get(job)?.owner
  }
  // Charge only completed peek/wait/ready payloads. Never persist the payload itself.
  function readUsage(job){
    return db.prepare('SELECT bytes,calls FROM read_usage WHERE job=?').get(job)??{bytes:0,calls:0}
  }
  function metered(row,value){
    const bytes=payloadSize(value)
    const used=readUsage(row.job)
    if(used.bytes+bytes>readLimit)return {error:'budget_exceeded',...summary(row)}
    db.prepare('INSERT OR REPLACE INTO read_usage(job,bytes,calls) VALUES(?,?,?)')
      .run(row.job,used.bytes+bytes,used.calls+1)
    return value
  }
  async function act(request,owner){
    if(!request || Object.keys(request).sort().join()!=='job,key,permit,recipe,rev') return fail('schema')
    const {job,key,rev,recipe,permit}=request
    if(!id(job)||!id(key)||!id(permit)||!Number.isSafeInteger(rev)||
      !['demo.send','demo.archive'].includes(recipe)) return fail('schema')
    const result=atomic(()=>{
      const row=current(job)
      if(ownerOf(job)!==owner) return fail('unknown')
      const scopedKey=owner ? owner+'/'+key : key
      const prior=db.prepare('SELECT * FROM jobs WHERE op_key=?').get(scopedKey)
      if(prior){
        if(prior.job!==job || prior.request_rev!==rev || prior.recipe!==recipe) return fail('key_conflict')
        return summary(prior)
      }
      if(!row) return fail('unknown')
      if(row.rev!==rev) return fail('stale_ref')
      if(row.state!=='agent'||grant?.permit!==permit||grant.recipe!==recipe) return fail('scope_denied')
      db.prepare('UPDATE jobs SET op_key=?,request_rev=?,recipe=? WHERE job=?').run(scopedKey,rev,recipe,job)
      change(job,'sending')
      return null
    })
    if(result) return result
    // Commit the intent before the effect. Never retry an ambiguous call.
    let confirmed=false
    running=new AbortController()
    try{confirmed=await driver({job,key,recipe,signal:running.signal})===true}catch{}
    finally{running=undefined}
    return atomic(()=>confirmed ? finish(job,'done') : change(job,'uncertain'))
  }
  return {
    close,act,
    generation:()=>generation,
    disconnect:owner=>atomic(()=>{
      if(!isOwner(owner)||!owner.startsWith('M-'))return fail('denied')
      const jobs=db.prepare(`SELECT job FROM jobs JOIN owners USING(job)
        WHERE owner=? AND state IN ('queued','waiting','agent')`).all(owner)
      for(const row of jobs)change(row.job,'cancelled')
      advance()
      return {cancelled:jobs.length}
    }),
    stopped:()=>atomic(stopped),
    halt:()=>atomic(()=>{
      generation++
      db.exec('INSERT OR IGNORE INTO halt VALUES(1)')
      const rows=db.prepare("SELECT job FROM jobs WHERE state IN ('queued','waiting','agent')").all()
      for(const {job} of rows)change(job,'cancelled')
      for(const entry of results.values())clearTimeout(entry.timer)
      results.clear()
      running?.abort()
      return {stopped:true,cancelled:rows.length,inFlight:!!running}
    }),
    resume:()=>atomic(()=>{
      if(running)return fail('busy')
      generation++
      db.exec('DELETE FROM halt')
      return {stopped:false}
    }),
    readUsage:job=>atomic(()=>({...readUsage(job)})),
    agentWait(owner,job,rev,seconds,signal,readyOnly=false){
      if(!isOwner(owner)||!id(job)||!Number.isSafeInteger(rev)||rev<1||
        !Number.isInteger(seconds)||seconds<1||seconds>300)return fail('schema')
      if(waits.has(owner))return fail('busy')
      const deadline=now()+seconds*1000
      return new Promise(resolve=>{
        let timer
        function finishWait(value){
          clearTimeout(timer)
          signal?.removeEventListener('abort',abort)
          waits.delete(owner)
          generation++
          resolve(value)
        }
        function abort(){finishWait(fail('unavailable'))}
        function check(){
          if(waits.get(owner)?.check!==check)return
          clearTimeout(timer)
          try{
            const response=atomic(()=>{
              if(ownerOf(job)!==owner)return fail('unknown')
              const row=current(job)
              if(row.rev<rev)return fail('stale_ref')
              if(readyOnly){
                if(['agent','done','cancelled','uncertain'].includes(row.state))
                  return metered(row,summary(row))
                if(now()>=deadline)return metered(row,{pending:true})
              }else{
                if(row.rev!==rev)return metered(row,summary(row))
                if(now()>=deadline||['done','cancelled'].includes(row.state))
                  return metered(row,{unchanged:true})
              }
              if(readUsage(job).bytes+(readyOnly?minimumReady:minimumRead)>readLimit)return {error:'budget_exceeded',...summary(row)}
            })
            if(response)return finishWait(response)
            const lease=human?.job===job?human:grant?.job===job?grant:null
            timer=setTimeout(check,Math.max(1,Math.min(deadline,lease?.until??deadline)-now()))
          }catch{abort()}
        }
        generation++
        waits.set(owner,{job,check,abort})
        if(signal?.aborted)return abort()
        signal?.addEventListener('abort',abort,{once:true})
        check()
      })
    },
    control:(job,rev,lock)=>checked(job,rev,['waiting'],()=>{
      if(!human||human.job!==job||human.lock!==lock||human.abort.signal.aborted)return fail('denied')
      return {signal:human.abort.signal,review:!!human.preview,fields:scopeOf(job)?.fields??'both'}
    }),
    async preview(job,rev,lock,read){
      const start=checked(job,rev,['waiting'],()=>{
        if(!human||human.job!==job||human.lock!==lock)return fail('denied')
        if(human.preview)return {preview:{...human.preview}}
        if(human.reading)return fail('busy')
        human.reading=true
        return null
      })
      if(start)return start
      let value
      try{value=invoice(await read(human.abort.signal))}catch{}
      return checked(job,rev,['waiting'],()=>{
        if(!human||human.job!==job||human.lock!==lock)return fail('denied')
        human.reading=false
        if(!value)return fail('unavailable')
        human.preview=value
        return {preview:{...value}}
      })
    },
    share:(job,rev,lock,fields)=>checked(job,rev,['waiting'],()=>{
      if(!human?.preview||human.job!==job||human.lock!==lock)return fail('denied')
      if(!['amount','currency','amount,currency'].includes(fields))return fail('schema')
      const scope=scopeOf(job)
      if(scope&&!permits(scope.fields,fields))return fail('scope_denied')
      const value={}
      for(const key of fields.split(','))value[key]=human.preview[key]
      const row=finish(job,'done')
      const timer=setTimeout(()=>results.delete(job),120000)
      timer.unref()
      results.set(job,{value,until:now()+120000,timer})
      return row
    }),
    // Internal adapter for authenticated agent calls. Never serialize the grant.
    agentAct:(owner,job,rev,recipe)=>act({
      job,rev,recipe,key:job,permit:grant?.job===job?grant.permit:randomUUID()
    },owner),
    agentPeek:(owner,job,rev)=>atomic(()=>{
      if(!id(job)||!owner||ownerOf(job)!==owner)return fail('unknown')
      const row=current(job)
      if(row.rev===rev)return metered(row,{unchanged:true})
      const entry=results.get(job)
      if(row.state==='done'&&entry&&now()<entry.until)return metered(row,{...summary(row),result:{...entry.value}})
      return metered(row,row.state==='agent'?{...summary(row),recipe:grant.recipe}:summary(row))
    }),
    agentList:(owner,cursor)=>atomic(()=>{
      if(!owner||(cursor!==undefined&&(!id(cursor)||ownerOf(cursor)!==owner)))return fail('unknown')
      const seq=cursor?find(cursor).seq:0
      return db.prepare(`SELECT job FROM jobs JOIN owners USING(job)
        WHERE owner=? AND seq>? ORDER BY seq LIMIT 41`).all(owner,seq).map(({job})=>summary(current(job)))
    }),
    async browse(owner,job,rev,ref,read,signal){
      const inspect=()=>{
        if(!id(job)||!owner||ownerOf(job)!==owner)return fail('unknown')
        const row=current(job)
        if(row.rev!==rev)return fail('stale_ref')
        if(row.state!=='waiting'||human?.job===job)return fail('invalid_transition')
        const route=publicJob(job)
        if(!route)return fail('scope_denied')
        if(ref&&route.shown!==rev)return fail('stale_ref')
        if(!target(route.page,ref))return fail('scope_denied')
        return route
      }
      const route=atomic(()=>{
        const route=inspect()
        if(route.error)return route
        if(browsing)return fail('busy')
        if(route.steps>=8||readUsage(job).bytes+512>readLimit)return fail('budget_exceeded')
        db.prepare('UPDATE catalog SET steps=steps+1 WHERE job=?').run(job)
        return route
      })
      if(route.error)return route
      const controller=new AbortController()
      controller.job=job
      browsing=controller
      const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal
      const page=route.page
      const next=target(page,ref)
      let data
      try{data=await read({page,ref,signal:combined})}catch{}
      finally{browsing=undefined}
      return atomic(()=>{
        const again=inspect()
        if(again.error)return again
        if(combined.aborted||!data)return fail('unavailable')
        if((next==='login'||next==='challenge')&&data.handoff===next){
          db.prepare('DELETE FROM catalog WHERE job=?').run(job)
          db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(job,'both',next)
          const row=change(job,'waiting')
          return metered(row,{...row,handoff:next})
        }
        const view=publicView(next,data.price??data.days)
        if(!view||data.page!==next||JSON.stringify(view.links)!==JSON.stringify(data.links))
          return fail('unavailable')
        const row=ref?change(job,'waiting'):summary(current(job))
        db.prepare('UPDATE catalog SET page=?,shown=? WHERE job=?').run(next,row.rev,job)
        return metered(row,{...row,view})
      })
    },
    finishPublic:(owner,job,rev)=>atomic(()=>{
      if(!id(job)||!owner||ownerOf(job)!==owner)return fail('unknown')
      const row=current(job)
      if(row.rev!==rev)return fail('stale_ref')
      if(row.state!=='waiting'||!publicJob(job))return fail('scope_denied')
      return finish(job,'done')
    }),
    agentStop:(owner,job,rev,cancel)=>atomic(()=>{
      if(!id(job)||!owner||ownerOf(job)!==owner)return fail('unknown')
      const row=current(job)
      if(row.rev!==rev)return fail('stale_ref')
      if(human?.job===job)return fail('busy')
      if(cancel&&['queued','waiting','agent'].includes(row.state))return finish(job,'cancelled')
      if(!cancel&&row.state==='agent')return change(job,'waiting')
      return fail('invalid_transition')
    }),
    enqueue:(owner,fields,reason='user')=>atomic(()=>{
      if(owner?.startsWith('M-')){
        if(db.prepare("SELECT count(*) AS n FROM owners WHERE owner=?").get(owner).n>=50)
          return fail('budget_exceeded')
        if(!fields)fields='both'
      }
      if(fields!==undefined&&fields!=='public'&&!validScope(fields,reason))return fail('schema')
      if(stopped())return fail('stopped')
      const job=randomUUID()
      changed.add(job)
      db.prepare("INSERT INTO jobs(job,state,rev) VALUES(?,'queued',1)").run(job)
      if(fields==='public')db.prepare("INSERT INTO catalog VALUES(?,'home',0,NULL)").run(job)
      else if(fields!==undefined)db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(job,fields,reason)
      if(owner) db.prepare('INSERT INTO owners VALUES(?,?)').run(job,owner)
      advance()
      return summary(find(job))
    }),
    list:()=>atomic(()=>db.prepare("SELECT job FROM jobs WHERE state NOT IN ('done','cancelled') ORDER BY seq LIMIT 50").all().map(r=>summary(current(r.job)))),
    dashboard:owner=>atomic(()=>{
      const jobs=owner
        ? db.prepare("SELECT job FROM owners JOIN jobs USING(job) WHERE owner=? ORDER BY state IN ('done','cancelled'), CASE WHEN state IN ('done','cancelled') THEN -seq ELSE seq END LIMIT 50").all(owner)
        : db.prepare("SELECT job FROM jobs WHERE state NOT IN ('done','cancelled') ORDER BY seq LIMIT 50").all()
      return jobs.map(({job})=>{
        const row=summary(current(job))
        if(!owner){
          const agent=ownerOf(job)
          const lease=human?.job===job?human:grant?.job===job?grant:null
          const scope=scopeOf(job)
          const catalog=publicJob(job)
          return {...row,...(catalog?{page:catalog.page,steps:catalog.steps}:{}),...(scope?{scope:{...scope}}:{}),...(lease?{seconds:Math.ceil((lease.until-now())/1000)}:{}),owner:agent?.startsWith('M-')?agent.slice(2,10):agent,state:human?.job===job?'human':row.state,
            reading:{...readUsage(job),limit:readLimit,waiting:waits.get(agent)?.job===job}}
        }
        if(row.state==='agent') return {...row,permit:grant.permit,recipe:grant.recipe}
        return row
      })
    }),
    observe:(owner,job,rev,permit)=>atomic(()=>{
      if(!id(job)||!owner||ownerOf(job)!==owner) return fail('unknown')
      const row=current(job)
      if(row.rev!==rev) return fail('stale_ref')
      if(row.state!=='agent'||grant?.permit!==permit) return fail('scope_denied')
      return {...summary(row),recipe:grant.recipe}
    }),
    take:(job,rev)=>checked(job,rev,['agent','waiting'],()=>{
      if(publicJob(job))return fail('scope_denied')
      if(human) return fail('busy')
      const row=change(job,'waiting')
      const ts=now()
      human={job,abort:new AbortController(),lock:randomUUID(),startedAt:ts,until:ts+120000,maxUntil:ts+600000}
      const session=human
      session.timer=setTimeout(()=>{session.abort.abort();delete session.preview},120000)
      session.timer.unref()
      return {...row,state:'human',lock:human.lock}
    }),
    extend:(job,rev,lock)=>checked(job,rev,['waiting'],()=>{
      if(!human||human.job!==job||human.lock!==lock)return fail('denied')
      const ts=now()
      if(ts>=human.until||ts>=human.maxUntil)return fail('expired')
      const next=Math.min(human.maxUntil,ts+120000)
      clearTimeout(human.timer)
      human.until=next
      const session=human
      session.timer=setTimeout(()=>{session.abort.abort();delete session.preview},Math.max(1,next-ts))
      session.timer.unref()
      changed.add(job)
      return {job,state:'human',rev,seconds:Math.ceil((next-ts)/1000)}
    }),
    stats:()=>atomic(()=>summarizeQueue(db)),
    release:(job,rev,lock)=>checked(job,rev,['waiting'],()=>{
      if(human?.job!==job||human.lock!==lock) return fail('denied')
      return change(job,'waiting')
    }),
    peek:job=>atomic(()=>{
      const row=current(job)
      return row?summary(row):fail('unknown')
    }),
    // Local operator API only. Never expose approval or resolution to an agent.
    approve:(job,rev,recipe)=>checked(job,rev,['waiting'],()=>{
      if(ownerOf(job)?.startsWith('M-'))return fail('scope_denied')
      if(publicJob(job))return fail('scope_denied')
      if(human) return fail('busy')
      if(scopeOf(job)||!['demo.send','demo.archive'].includes(recipe)) return fail('scope_denied')
      const result=change(job,'agent')
      grant={job,permit:randomUUID(),recipe,until:now()+120000}
      return {...result,permit:grant.permit}
    }),
    cancel:(job,rev)=>checked(job,rev,['queued','waiting','agent'],()=>human?.job===job?fail('busy'):finish(job,'cancelled')),
    resolve:(job,rev,decision)=>checked(job,rev,['uncertain'],()=>{
      if(!['confirmed_sent','confirmed_absent'].includes(decision)) return fail('invalid_decision')
      return finish(job,decision==='confirmed_sent'?'done':'cancelled')
    })
  }
}
