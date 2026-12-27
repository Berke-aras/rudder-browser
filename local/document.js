import {randomUUID} from 'node:crypto'
import {invoice} from './invoice.js'
import {permits} from './scope.js'

// The only permitted upload is a byte-for-byte copy of a PDF created for this
// job, request scope, and live lock. No local path or original name is accepted.
export const limit=192*1024
const fail=error=>({error})
export function documents(q,driver,now=Date.now){
  let entry
  function clear(){
    if(!entry)return
    const old=entry
    entry=undefined
    clearTimeout(old.timer)
    old.signal.removeEventListener('abort',clear)
    old.pdf?.fill(0)
    old.abort.abort()
  }
  async function request({action,job,rev,lock,fields,ticket,mime,content}){
    const check=()=>q.control(job,rev,lock)
    const access=check()
    if(access.error||!access.review)return fail('denied')
    if(entry&&entry.until<=now())clear()
    if(action==='print'){
      if(entry?.busy)return fail('busy')
      if(!permits(access.fields,fields))return fail('scope_denied')
      const result=await q.preview(job,rev,lock)
      if(!result.preview||check().error)return fail('denied')
      if(entry?.busy)return fail('busy')
      const selected={}
      for(const name of fields.split(','))selected[name]=result.preview[name]
      const values=invoice(selected,true)
      if(!values)return fail('schema')
      clear()
      const record={job,lock,signal:access.signal,ticket:randomUUID(),busy:true,
        until:now()+60000,abort:new AbortController(),timer:setTimeout(clear,60000)}
      record.timer.unref()
      entry=record
      record.signal.addEventListener('abort',clear,{once:true})
      try{
        const pdf=await driver.print(values,record.ticket,record.abort.signal)
        if(entry!==record||check().error||record.until<=now())return fail('denied')
        if(!Buffer.isBuffer(pdf)||pdf.length>limit||pdf.length<16||
          pdf.subarray(0,5).toString()!=='%PDF-'||!pdf.subarray(-16).toString().trimEnd().endsWith('%%EOF'))
          throw Error()
        record.pdf=pdf
        record.busy=false
        return {ticket:record.ticket,mime:'application/pdf',content:pdf.toString('base64')}
      }catch{
        if(record===entry)clear()
        return fail('unavailable')
      }
    }
    if(action!=='attach'||!entry||entry.job!==job||entry.lock!==lock||
      ticket!==entry.ticket||entry.busy||!entry.pdf)return fail('denied')
    if(mime!=='application/pdf'||typeof content!=='string'||content.length>limit*4/3||
      content!==entry.pdf.toString('base64'))return fail('file_denied')
    const record=entry
    record.busy=true
    try{
      const attached=await driver.attach(record.pdf,record.abort.signal)
      if(record!==entry||check().error||now()>=record.until)return fail('denied')
      return attached===true?{attached:true}:fail('unavailable')
    }catch{return fail('unavailable')}
    finally{if(entry===record)clear()}
  }
  return {request,clear}
}
