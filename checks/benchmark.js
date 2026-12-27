import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createQueue} from '../local/queue.js'
import {invoiceFields} from '../local/driver.js'
import {agentCommand} from '../local/agent.js'
import {approvedResult} from '../local/result.js'
import {tool} from '../local/tool.js'
import {cases,fixture} from './cases.js'

const schema=JSON.stringify({tools:[tool]})
export const schemaBytes=Buffer.byteLength(schema)
export function median(values){
  const sorted=[...values].sort((a,b)=>a-b)
  const mid=Math.floor(sorted.length/2)
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2
}
export function correct(answer,expected){
  try{
    const data=JSON.parse(answer)
    return !!data&&typeof data==='object'&&!Array.isArray(data)&&
      Object.keys(data).length===Object.keys(expected).length&&
      Object.keys(expected).every(key=>data[key]===expected[key])
  }catch{return false}
}

export async function samples(){
  const dir=mkdtempSync(join(tmpdir(),'dumen-k09-'))
  let browser,q
  try{
    q=createQueue(join(dir,'queue.db'),()=>false)
    browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
    const page=await browser.newPage({javaScriptEnabled:false,serviceWorkers:'block'})
    page.setDefaultTimeout(3000)
    const tasks=[]
    for(const [i,[,,expected]] of cases.entries()){
      await page.setContent(fixture(i))
      const full=await page.locator('body').innerText()
      const fields=Object.keys(expected).join(',')
      const {job,rev}=agentCommand(q,'A',['start'])
      const h=q.take(job,rev)
      const preview=await q.preview(job,h.rev,h.lock,()=>invoiceFields(page))
      assert.ok(preview.preview)
      assert.equal(q.share(job,h.rev,h.lock,fields).state,'done')
      const compact=await approvedResult(args=>agentCommand(q,'A',args),['result',job])
      assert.deepEqual(compact,expected)
      const prefix='Ödenecek tutarı (amount) ve para birimini (currency) bul. Yalnızca şu anahtarları içeren bir JSON nesnesi döndür: '+fields+'. Değerleri dizge olarak aynen kopyala. Araç çağırma.\nAraç şeması: '+schema+'\nAraç yanıtı: '
      const prompt=text=>prefix+JSON.stringify({content:[{type:'text',text}],isError:false})
      tasks.push({id:i+1,expected,full:prompt(full),compact:prompt(JSON.stringify(compact))})
    }
    return tasks
  }finally{
    try{await browser?.close()}finally{q?.close();rmSync(dir,{recursive:true,force:true})}
  }
}

export function report(rows,metric){
  const med=mode=>median(rows.map(row=>row[mode][metric]))
  const full=med('full'),compact=med('compact')
  return {full,compact,reductionPercent:Number((100*(1-compact/full)).toFixed(2))}
}
