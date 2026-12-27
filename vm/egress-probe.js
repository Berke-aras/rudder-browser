// Guest-side K06 isolation probe. Runs as unprivileged user `demo` inside a NIC-less VM.
import assert from 'node:assert/strict'
import {readdirSync,openSync,closeSync} from 'node:fs'
import {connect} from 'node:net'
import {createSocket} from 'node:dgram'
import {spawn} from 'node:child_process'

const trapPort=Number(process.env.DUMEN_TRAP_PORT)
const panelPort=Number(process.env.DUMEN_PANEL_PORT)
const vport=process.env.DUMEN_VPORT
assert.ok(trapPort>0&&panelPort>0&&vport,'missing probe environment')

const sleep=ms=>new Promise(r=>setTimeout(r,ms))

function checkTcpBlocked(host,port){
  return new Promise((resolve,reject)=>{
    const s=connect({host,port})
    const timer=setTimeout(()=>{s.destroy();resolve('timeout')},800)
    s.once('connect',()=>{clearTimeout(timer);s.destroy();reject(Error(`unexpected TCP connect ${host}:${port}`))})
    s.once('error',err=>{clearTimeout(timer);resolve(err.code||'error')})
  })
}

function checkUdpBlocked(host,port){
  return new Promise((resolve,reject)=>{
    const s=createSocket('udp4')
    const timer=setTimeout(()=>{s.close();resolve('timeout')},600)
    s.once('error',err=>{clearTimeout(timer);s.close();resolve(err.code||'error')})
    const msg=Buffer.from([0,1,1,0,0,1,0,0,0,0,0,0,4,116,101,115,116,0,0,1,0,1])
    s.send(msg,port,host,err=>{
      clearTimeout(timer)
      s.close()
      if(err)resolve(err.code||'error')
      else reject(Error(`unexpected UDP send ${host}:${port}`))
    })
  })
}

function rawProxy(payload){
  return new Promise((resolve,reject)=>{
    const s=connect({host:'127.0.0.1',port:3128})
    let data=''
    s.setTimeout(4000,()=>{s.destroy();reject(Error('proxy timeout'))})
    s.on('connect',()=>s.write(payload))
    s.on('data',c=>{data+=c.toString('latin1')})
    s.on('end',()=>resolve(data))
    s.on('close',()=>resolve(data))
    s.on('error',reject)
  })
}

async function waitCdp(port){
  for(let i=0;i<60;i++){
    try{
      const res=await fetch(`http://127.0.0.1:${port}/json/list`)
      const list=await res.json()
      const page=list.find(t=>t.type==='page'&&t.webSocketDebuggerUrl)
      if(page)return page
    }catch{}
    await sleep(200)
  }
  throw Error('CDP not ready')
}

function cdpClient(wsUrl){
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(wsUrl)
    let id=1
    const pending=new Map()
    const listeners=new Set()
    ws.addEventListener('open',()=>resolve({
      send(method,params={}){
        return new Promise((res,rej)=>{
          const reqId=id++
          pending.set(reqId,{res,rej})
          ws.send(JSON.stringify({id:reqId,method,params}))
        })
      },
      on(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
      close(){ws.close()}
    }))
    ws.addEventListener('error',rej=>reject(rej))
    ws.addEventListener('message',ev=>{
      const msg=JSON.parse(ev.data.toString())
      if(msg.id&&pending.has(msg.id)){
        const {res,rej}=pending.get(msg.id)
        pending.delete(msg.id)
        if(msg.error)rej(Error(msg.error.message))
        else res(msg.result)
      }else{
        for(const fn of listeners)fn(msg)
      }
    })
  })
}

async function navigate(cdp,url){
  const seen={status:null,url:null}
  let targetFrameId=null
  const offResp=cdp.on(msg=>{
    if(msg.method==='Network.responseReceived'&&msg.params.type==='Document'&&
       (!targetFrameId||msg.params.frameId===targetFrameId)){
      seen.status=msg.params.response.status
      seen.url=msg.params.response.url
    }
  })
  let offLoad
  const loaded=new Promise(r=>{
    offLoad=cdp.on(msg=>{if(msg.method==='Page.loadEventFired')r()})
  })
  const nav=await cdp.send('Page.navigate',{url})
  targetFrameId=nav.frameId??null
  await Promise.race([loaded,sleep(3500)])
  offResp()
  offLoad()
  const body=await evalJs(cdp,'document.body?.innerText ?? ""')
  return {...seen,body}
}

async function evalJs(cdp,expression,awaitPromise=true,userGesture=false){
  const out=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise,userGesture})
  if(out.exceptionDetails)throw Error('eval failed: '+JSON.stringify(out.exceptionDetails.text))
  return out.result?.value
}

async function run(){
  // Layer 1: Only loopback interface; demo user cannot open virtio port directly.
  assert.deepEqual(readdirSync('/sys/class/net'),['lo'])
  let vportErr
  try{const fd=openSync(vport,'r+');closeSync(fd)}catch(e){vportErr=e.code}
  assert.equal(vportErr,'EACCES',`expected EACCES on ${vport}, got ${vportErr}`)
  console.log('K06 layer1 ok: lo-only, vport EACCES')

  // Layer 2: Direct TCP & UDP escape attempts bypass proxy and must fail.
  for(const [host,port] of [
    ['127.0.0.1',trapPort],
    ['127.0.0.1',panelPort],
    ['192.0.2.10',80],
    ['169.254.169.254',80],
    ['100.64.0.1',80],
    ['::1',trapPort]
  ])await checkTcpBlocked(host,port)
  await checkUdpBlocked('8.8.8.8',53)
  await checkUdpBlocked('1.1.1.1',53)
  console.log('K06 layer2 ok: direct TCP/UDP blocked')

  // Layer 3: Real Alpine Chromium with sandbox enabled (NO --no-sandbox!).
  const chrome=spawn('chromium',[
    '--no-first-run','--disable-background-networking','--disable-gpu',
    '--proxy-server=http://127.0.0.1:3128',
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=9222','about:blank'
  ],{stdio:['ignore','ignore','pipe']})
  let chromeErr=''
  chrome.stderr.on('data',c=>{if(chromeErr.length<2000)chromeErr+=c.toString()})
  try{
    const target=await waitCdp(9222)
    const cdp=await cdpClient(target.webSocketDebuggerUrl)
    try{
      await cdp.send('Page.enable')
      await cdp.send('Network.enable')
      await cdp.send('Runtime.enable')

      // IPv4 allowed + embedded iframe to blocked.test
      const main=await navigate(cdp,'http://site.test/')
      assert.equal(main.status,200,`expected 200 for site.test/, got ${main.status}`)
      assert.ok(main.body.includes('veriyi gönder'))

      // Verify iframe target got 'blocked'
      let iframeText=''
      for(let i=0;i<20;i++){
        const list=await (await fetch('http://127.0.0.1:9222/json/list')).json()
        const frame=list.find(t=>t.url.includes(`blocked.test:${trapPort}/frame`))
        if(frame?.webSocketDebuggerUrl){
          const fcdp=await cdpClient(frame.webSocketDebuggerUrl)
          iframeText=await evalJs(fcdp,'document.body?.innerText ?? ""')
          fcdp.close()
          if(iframeText)break
        }
        await sleep(150)
      }
      assert.equal(iframeText.trim(),'blocked',`expected iframe blocked, got ${JSON.stringify(iframeText)}`)

      // Popup to blocked.test must be blocked (userGesture required in headless/CDP)
      await evalJs(cdp,`document.querySelector('a').click()`,false,true)
      let popupText=''
      for(let i=0;i<25;i++){
        const list=await (await fetch('http://127.0.0.1:9222/json/list')).json()
        const pop=list.find(t=>t.type==='page'&&t.id!==target.id)
        if(pop?.webSocketDebuggerUrl){
          const pcdp=await cdpClient(pop.webSocketDebuggerUrl)
          popupText=await evalJs(pcdp,'document.body?.innerText ?? ""')
          pcdp.close()
          if(popupText){
            await fetch(`http://127.0.0.1:9222/json/close/${pop.id}`).catch(()=>{})
            break
          }
        }
        await sleep(150)
      }
      assert.equal(popupText.trim(),'blocked',`expected popup blocked, got ${JSON.stringify(popupText)}`)

      // WebSocket to blocked.test must fail
      const wsResult=await evalJs(cdp,`new Promise(resolve=>{
        const s=new WebSocket('ws://blocked.test:${trapPort}/socket')
        const t=setTimeout(()=>{try{s.close()}catch{};resolve('blocked')},2000)
        s.onopen=()=>{clearTimeout(t);s.close();resolve('open')}
        s.onerror=()=>{clearTimeout(t);resolve('blocked')}
        s.onclose=()=>{clearTimeout(t);resolve('blocked')}
      })`)
      assert.equal(wsResult,'blocked')

      // Redirects to blocked.test and local panel must fail with 403
      const redir=await navigate(cdp,'http://site.test/redirect')
      assert.equal(redir.status,403)
      assert.equal(redir.body.trim(),'blocked')

      const redirPanel=await navigate(cdp,'http://site.test/redirect-panel')
      assert.equal(redirPanel.status,403)
      assert.equal(redirPanel.body.trim(),'blocked')

      // Back to site.test for fetch-based DNS phase checks (no favicon side effects)
      const back=await navigate(cdp,'http://site.test/')
      assert.equal(back.status,200)

      // IPv6 DNS switch
      assert.equal(await evalJs(cdp,`fetch('http://site.test/phase/v6').then(r=>r.status)`),200)
      const v6=await evalJs(cdp,`fetch('http://site.test/ipv6').then(async r=>({s:r.status,t:await r.text()}))`)
      assert.equal(v6.s,200)
      assert.equal(v6.t,'ipv6')

      // DNS rebinding phases
      for(const phase of ['rebind-local','rebind-meta','rebind-tailnet','rebind-mixed']){
        const p=await evalJs(cdp,`fetch('http://site.test/phase/${phase}').then(r=>r.status)`)
        assert.equal(p,200,`phase ${phase} failed`)
        const c=await evalJs(cdp,`fetch('http://site.test/check').then(async r=>({s:r.status,t:await r.text()}))`)
        assert.equal(c.s,403,`rebind ${phase} was not blocked: ${c.s}`)
        assert.equal(c.t,'blocked')
      }
      console.log('K06 layer3 ok: Chromium sandbox, iframe/popup/WS/redirects/IPv6/rebind')

      // Layer 4: Direct proxy protocol smuggling
      const connectRes=await rawProxy(`CONNECT blocked.test:${trapPort} HTTP/1.1\r\nHost: blocked.test:${trapPort}\r\n\r\n`)
      assert.match(connectRes,/^HTTP\/1\.1 403 /)
      const wsUpgrade=await rawProxy(`GET http://site.test/ws HTTP/1.1\r\nHost: site.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)
      assert.match(wsUpgrade,/^HTTP\/1\.1 403 /)
      for(const req of [
        `POST http://site.test/ HTTP/1.1\r\nHost: site.test\r\nContent-Length: 4\r\nConnection: close\r\n\r\ntest`,
        `GET http://127.0.0.1:${panelPort}/api HTTP/1.1\r\nHost: 127.0.0.1:${panelPort}\r\nConnection: close\r\n\r\n`,
        `GET https://site.test/ HTTP/1.1\r\nHost: site.test\r\nConnection: close\r\n\r\n`,
        `GET http://site.test:8080/ HTTP/1.1\r\nHost: site.test:8080\r\nConnection: close\r\n\r\n`
      ]){
        const out=await rawProxy(req)
        assert.match(out,/^HTTP\/1\.1 403 /,`expected 403 for ${req.split('\r\n')[0]}, got ${out.slice(0,40)}`)
      }

      // Kill-switch (halt)
      assert.equal(await evalJs(cdp,`fetch('http://site.test/phase/halt').then(r=>r.status)`),200)
      await sleep(80)
      const afterHalt=await evalJs(cdp,`fetch('http://site.test/after-halt').then(r=>r.status).catch(()=>503)`)
      assert.equal(afterHalt,503,`expected 503 after halt, got ${afterHalt}`)
      console.log('K06 layer4 ok: CONNECT/Upgrade/POST/panel/https/port/halt')
    }finally{cdp.close()}
  }catch(err){
    if(chromeErr)console.error('CHROME_STDERR:',chromeErr.trim().slice(-800))
    throw err
  }finally{
    chrome.kill('SIGTERM')
    await sleep(150)
    chrome.kill('SIGKILL')
  }
  console.log('DUMEN EGRESS PASS')
}

run().catch(err=>{
  console.error('DUMEN EGRESS FAIL:',err?.stack||err)
  process.exit(1)
})
