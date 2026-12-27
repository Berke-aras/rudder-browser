// Standalone test child. The external effect survives a hard kill.
import {appendFileSync} from 'node:fs'
import {createQueue} from './queue.js'
const [file,effects,phase]=process.argv.slice(2)
const q=createQueue(file,()=>{
  if(phase==='after') appendFileSync(effects,'sent\n',{flush:true})
  process.kill(process.pid,'SIGKILL')
})
const {job,rev}=q.enqueue()
const {rev:version,permit}=q.approve(job,rev,'demo.send')
await q.act({job,rev:version,permit,key:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',recipe:'demo.send'})
