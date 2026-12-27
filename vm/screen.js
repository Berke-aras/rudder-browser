import {validInput} from './public/controls.js'
import {pack,indexColors} from './public/tiles.js'
// Only the synthetic X display. No arbitrary key combinations or shell input.
import {execFileSync} from 'node:child_process'
import {gzipSync} from 'node:zlib'
const run = (cmd,...args)=>execFileSync(cmd,args,{timeout:1500,maxBuffer:3200000,stdio:['ignore','pipe','ignore']})
const x = (...args)=>run('xdotool',...args)
function control(input){
  if(!validInput(input))process.exit(1)
  const [command,a,b,c,d]=input.split('/')
  if(command==='key')return x('key',a)
  if(command==='text'){
    return execFileSync('xdotool',['type','--delay','20','--file','-'],{
      timeout:2500,stdio:['pipe','ignore','ignore'],input:a,env:{...process.env,LC_ALL:'C.UTF-8'}
    })
  }
  if(command==='scroll')return x('mousemove',a,b,'click','--repeat','4',c==='up'?'4':'5')
  if(command==='drag')return x('mousemove',a,b,'mousedown','1','sleep','0.06',
    'mousemove',String(Math.floor((+a + +c)/2)),String(Math.floor((+b + +d)/2)),
    'sleep','0.06','mousemove',c,d,'sleep','0.06','mouseup','1')
  const button=command==='right'?'3':'1'
  x('mousemove',a,b,'mousedown',button,'mouseup',button)
}
let buf='', previous='', last
console.log('\nREADY')
process.stdin.on('data',chunk=>{
  buf+=chunk.toString()
  if(buf.length>512) process.exit(1)
  while(buf.includes('\n')){
    const line=buf.slice(0,buf.indexOf('\n'))
    buf=buf.slice(line.length+1)
    if(line==='frame'||line==='diff'){
      const name=x('search','--onlyvisible','--name','DUMEN ','getwindowname','%@').toString()
      const state=name.match(/DUMEN (practice|typed|dragged|scrolled|login)/)?.[1]??name.match(/DUMEN (waiting|human|review|done|cancelled|expired)/)?.[1]
      if(!state) process.exit(1)
      const group=value=>['practice','typed','dragged','scrolled'].includes(value)?'lab':value==='login'?'login':'main'
      if(!previous||group(state)!==group(previous)) x('search','--name','DUMEN '+state,'windowfocus')
      previous=state
      if(state==='done'){
        const data=JSON.parse(run('wget','-qO-','http://127.0.0.1:8080/agent').toString())
        if(data.state!=='done'||data.result?.currency!=='TRY'||!/^(?:0|[1-9]\d{0,8})\.\d{2}$/.test(data.result.amount))process.exit(1)
        console.log('RESULT '+data.result.amount+' TRY')
      }
      const raw=run('xwd','-root','-silent')
      const pixels=raw.subarray(raw.readUInt32BE(0)+12*raw.readUInt32BE(76))
      if(pixels.length!==1024*768*4) process.exit(1)
      let payload=pixels
      if(line==='diff'){
        payload=indexColors(pack(pixels,last))
        last=pixels
      }
      console.log('FRAME '+state+' '+gzipSync(payload,{level:line==='diff'?5:2}).toString('base64'))
    } else if(/^i [A-Za-z0-9+/]{1,130}={0,2}$/.test(line))control(Buffer.from(line.slice(2),'base64').toString())
    else if(/^(Tab|Return|space|BackSpace|[0-9])$/.test(line)) x('key',line)
    else if(/^p \d{1,4} \d{1,3}$/.test(line)){
      const [,a,b]=line.split(' ')
      if(+a<1024 && +b<768) x('mousemove',a,b,'mousedown','1','mouseup','1')
    }
  }
})
