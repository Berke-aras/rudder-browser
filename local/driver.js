import {createServer} from 'node:http'
import {chromium} from 'playwright'
import {labGateway} from './egress.js'

async function listen(server){
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  return server.address().port
}

export async function invoiceFields(page){
  const amount=await page.locator('#amount').innerText()
  const currency=await page.locator('#currency').innerText()
  return {amount,currency}
}

const actions=new Map([['demo.send','Gönder'],['demo.archive','Arşivle']])

// Each approved recipe runs in a new temporary browser with a fixed local fixture.
export const readInvoice=signal=>runDemo({recipe:'demo.invoice',signal})
export async function runDemo({recipe,signal}){
  const reading=recipe==='demo.invoice'
  const label=actions.get(recipe)
  if(!label&&!reading)return false
  const origin=createServer((req,res)=>{
    if(req.url!=='/task'){res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
    if(reading){
      res.end(`<!doctype html><html lang="tr"><title>Örnek fatura</title>
        <p>Özel not · örnek müşteri</p><b id="amount">420.00</b> <span id="currency">TRY</span></html>`)
      return
    }
    res.end(`<!doctype html><html lang="tr"><title>Örnek iş</title>
      <button>${label}</button><output>Bekliyor</output>
      <script>
        const statusText=document.querySelector('output')
        const button=document.querySelector('button')
        if(localStorage.getItem('used'))button.disabled=true
        button.onclick=()=>{
          localStorage.setItem('used','yes')
          button.disabled=true
          statusText.textContent=button.textContent+' tamamlandı'
        }
      </script></html>`)
  })
  let server,browser
  const stop=()=>{browser?.close().catch(()=>{})}
  signal?.addEventListener('abort',stop,{once:true})
  try{
    if(signal?.aborted)return false
    const port=await listen(origin)
    const ip='192.0.2.10'
    const gateway=labGateway({resolve:()=>[ip],ports:{[ip]:port}})
    server=gateway.server
    const proxy=await listen(server)
    browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,timeout:10000,
      proxy:{server:'http://127.0.0.1:'+proxy}})
    if(signal?.aborted)return false
    const page=await browser.newPage({serviceWorkers:'block',acceptDownloads:false})
    page.setDefaultTimeout(4000)
    const url='http://site.test/task'
    const response=await page.goto(url)
    if(response?.status()!==200||page.url()!==url||gateway.counts.allowed<1)return false
    if(reading){
      const fields=await invoiceFields(page)
      return page.url()===url&&fields
    }
    await page.getByRole('button',{name:label,exact:true}).click()
    return page.url()===url&&await page.locator('output').innerText()===label+' tamamlandı'
  }finally{
    signal?.removeEventListener('abort',stop)
    try{await browser?.close()}finally{
      for(const s of [server,origin]){
        if(s?.listening){s.closeAllConnections();s.close()}
      }
    }
  }
}

// Both pages are self-contained fixtures. No supplied HTML, URL or local path.
async function documentPage(signal,run){
  if(signal.aborted)throw Error()
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,timeout:10000})
  const stop=()=>browser.close().catch(()=>{})
  signal.addEventListener('abort',stop,{once:true})
  try{
    if(signal.aborted)throw Error()
    const page=await browser.newPage({serviceWorkers:'block',acceptDownloads:false})
    page.setDefaultTimeout(4000)
    return await run(page)
  }finally{
    signal.removeEventListener('abort',stop)
    await browser.close()
  }
}

export const documentDriver={
  print:(fields,receipt,signal)=>documentPage(signal,async page=>{
    await page.setContent(`<!doctype html><html lang="tr"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <title>Dümen · Örnek fatura</title>
      <style>body{font:18px system-ui;color:#143939;margin:56px}
      header{border-bottom:2px solid #145555;padding:22px 0}
      h1{margin-top:80px;font-size:42px}p{font-size:24px}footer{margin-top:120px;color:#486161}
      </style><header>DÜMEN　/　YEREL PROVA</header>
      <h1>Örnek fatura</h1>
      ${fields.amount?'<p>Tutar　'+fields.amount+'</p>':''}
      ${fields.currency?'<p>Para birimi　'+fields.currency+'</p>':''}
      <footer>Gerçek belge değildir. · ${receipt.slice(0,8)}</footer></html>`)
    return page.pdf({format:'A4',printBackground:true})
  }),
  attach:(buffer,signal)=>documentPage(signal,async page=>{
    await page.setContent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'">
      <label>Örnek belge<input type="file" accept="application/pdf"></label>`)
    const input=page.locator('input')
    await input.setInputFiles({name:'ornek.pdf',mimeType:'application/pdf',buffer})
    return input.evaluate(async (node,expected)=>{
      const file=node.files[0]
      if(node.files.length!==1||file.name!=='ornek.pdf'||file.type!=='application/pdf'||file.size!==expected)return false
      return await file.slice(0,5).text()==='%PDF-'
    },buffer.length)
  })
}
