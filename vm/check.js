import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
try {
  const boot=Date.now()
  const proc=spawn('sh',['vm/run.sh','view'],{stdio:['ignore','pipe','inherit'],detached:true})
  const exit=new Promise(resolve=>proc.on('exit',resolve))
  try{
    const url=await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('boot timeout')),35000)
      proc.stdout.on('data',b=>{
        const link=b.toString().match(/http:\S+/)?.[0]
        if(link){clearTimeout(timeout);resolve(link)}
      })
    })
    const origin=new URL(url).origin
    const denied=path=>fetch(origin+path,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+url.split('#')[1]}}).then(r=>r.status)
    assert.equal(await denied('/key/Tab'),403)
    const page=await browser.newPage({viewport:{width:390,height:844}})
    const wait=async state=>{
      await page.waitForSelector('canvas[data-state="'+state+'"]',{timeout:8000})
      console.log(state,Date.now()-boot,'ms')
    }
    await page.goto(url)
    await page.click('#take')
    await wait('waiting')
    assert.equal(await denied('/take'),403)
    assert.equal(await denied('/frame'),403)
    assert.equal(await denied('/key/Return'),403)
    // Find the wide mint demo button in the actual frame at mobile scale.
    const point=await page.evaluate(()=>{
      const c=document.querySelector('canvas'),r=c.getBoundingClientRect()
      const pixels=c.getContext('2d').getImageData(0,0,1024,768).data
      for(let y=0;y<740;y++){
        let count=0
        for(let x=0;x<1024;x++){
          const i=(y*1024+x)*4
          count=pixels[i]===146&&pixels[i+1]===239&&pixels[i+2]===210?count+1:0
          if(count===180)return {x:r.left+(x-30)*r.width/1024,y:r.top+(y+16)*r.height/768}
        }
      }
    })
    assert.ok(point)
    await page.mouse.click(point.x,point.y)
    await wait('human')
    for(const [keys,state] of [[['Tab','Enter'],'login'],[['Tab','4','8','2','6','Tab','Space','Tab','Enter'],'review'],[['Tab','Enter'],'done']]){
      for(const k of keys) await page.keyboard.press(k)
      await wait(state)
      if(state==='login' && process.argv.includes('--loss'))break
    }
    const start=Date.now()
    if(process.argv.includes('--loss')){
      // Suspend the viewer with a live socket. No pagehide, stop or TCP FIN.
      await page.evaluate(()=>{
        const post=window.fetch
        window.fetch=(path,options)=>path==='/frame'?new Promise(()=>{}):post(path,options)
      })
    }else await page.close()
    assert.equal(await Promise.race([exit,new Promise(r=>setTimeout(r,8000,-1).unref())]),0)
    const elapsed=Date.now()-start
    if(process.argv.includes('--loss')){
      assert.ok(elapsed>=5500 && elapsed<8000)
      await page.waitForSelector('canvas:not([data-state])')
    }
    await assert.rejects(fetch(origin))
    console.log('K01/03/11 local PASS · disconnect',elapsed,'ms')
  }finally{if(proc.exitCode===null)process.kill(-proc.pid,'SIGTERM')}
}finally{await browser.close()}
