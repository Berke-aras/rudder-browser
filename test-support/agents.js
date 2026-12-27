import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createQueue} from '../local/queue.js'
import {panel} from '../local/panel.js'

export async function setup(t,driver,reader,pair=false){
  const dir=mkdtempSync(join(tmpdir(),'dumen-cli-'))
  let effects=0
  const q=createQueue(join(dir,'queue.db'),driver??(()=>{effects++;return true}))
  const {server,keys}=panel(q,undefined,Date.now,false,false,undefined,reader,pair)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  t.after(()=>{server.close();q.close();rmSync(dir,{recursive:true,force:true})})
  const sizes=[]
  async function cli(role,...args){
    const child=spawn(process.execPath,['local/cli.js',...args.map(String)])
    const closed=new Promise(resolve=>child.once('close',resolve))
    let out='',err=''
    child.stdout.on('data',b=>out+=b)
    child.stderr.on('data',b=>err+=b)
    child.stdin.end(origin+'/#'+keys[role]+'\n')
    const code=await closed
    assert.equal(err,'')
    for(const key of Object.values(keys))assert.ok(!out.includes(key))
    assert.ok(!out.includes('permit'))
    const result=JSON.parse(out)
    assert.equal(code,result.error?1:0)
    sizes.push(Buffer.byteLength(out))
    assert.ok(sizes.at(-1)<=2048)
    return result
  }
  return {server,url:role=>origin+"/#"+keys[role],cli,q,sizes,effects:()=>effects,operator:async()=>{
    const res=await fetch(origin+'/agent',{method:'POST',headers:{Origin:origin,
      Authorization:'Bearer '+keys.operator,'Content-Type':'application/json'},body:'["start"]'})
    return res.status
  }}
}

