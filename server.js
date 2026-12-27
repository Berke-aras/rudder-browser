import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {createTask} from './controller.js'

export function demo() {
  const task = createTask()
  const key = randomUUID()
  const files = new Map(['index.html','app.js','practice.html','practice.js','style.css','login.html'].map(name =>
    ['/'+name, readFileSync(new URL('./public/'+name, import.meta.url))]))
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:'+server.address().port
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
    function send(status, data, type='application/json') {
      res.writeHead(status, {'Content-Type':type+'; charset=utf-8'})
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://'+host))
      return send(403,{error:'origin'})
    const path = req.url === '/' ? '/index.html' : req.url
    if (req.method === 'GET' && files.has(path))
      return send(200, files.get(path), path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html')
    if (req.method === 'GET' && path === '/agent') return send(200,task.agent())
    if (req.method !== 'POST' || path !== '/control') return send(404,{error:'unknown'})
    if (!req.headers.origin || req.headers.authorization !== 'Bearer '+key ||
        req.headers['content-type'] !== 'application/json') return send(403,{error:'denied'})
    try {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 512) return send(413,{error:'size'})
      }
      const body = JSON.parse(raw)
      if (Object.keys(body).sort().join() !== 'action,client,rev' || typeof body.client !== 'string')
        return send(400,{error:'schema'})
      const answer = task.handle(body.action,body.client,body.rev)
      send(answer.error ? 409 : 200,answer)
    } catch { send(400,{error:'invalid'}) }
  })
  return {server, key}
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {server,key} = demo()
  server.listen(8080,'127.0.0.1',()=>console.log('Yerel prova → http://127.0.0.1:8080/#'+key))
}
