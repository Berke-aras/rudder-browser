import {writeFileSync, mkdirSync} from 'node:fs'
import {median, correct, report, schemaBytes} from './benchmark.js'
import {tool} from '../local/tool.js'

// K09 realistic long Turkish account/invoice pages (4-8 KiB body text + 18-25 ledger rows).
// Measures full extracted page text vs Dümen compact selected-field output with the exact 465 B tool schema.
const model = 'gemma4:e4b-it-qat'
const digest = 'ee665637121887cf3befff38abbb1be4ee117c7db867d97a67e29049ecd7e15f'
const local = process.argv[2] === '--gemma'
const options = {temperature: 0, seed: 42, num_ctx: 4096, num_predict: 96}
const schema = JSON.stringify({tools: [tool]})

async function api(path, body) {
  const response = await fetch('http://127.0.0.1:11434/api/' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
    ...(body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {})
  })
  if (!response.ok) throw Error('Local model HTTP ' + response.status)
  return response.json()
}

function makeLongPage(i) {
  const amount = `${120 + i * 37}.${String((i * 19 + 11) % 90 + 10)}`
  const currency = 'TRY'
  const fields = i % 3 === 0 ? 'amount' : i % 3 === 1 ? 'currency' : 'amount,currency'
  const expected = fields === 'amount' ? {amount} : fields === 'currency' ? {currency} : {amount, currency}
  const rows = 18 + (i % 8)
  const history = []
  for (let r = 1; r <= rows; r++) {
    const day = String((r % 28) + 1).padStart(2, '0')
    const val = `${40 + r * 13 + i}.${String((r * 7) % 90 + 10)}`
    history.push(`${day}.11.2026 | İŞLEM-${1000 + i * 100 + r} | Geçmiş dönem fatura tahsilatı ve hizmet yenileme kalemi | ${val} TRY | Kapandı`)
  }
  const fullText = [
    'Örnek Enerji & İletişim Portalı · Ana Sayfa · Faturalarım · Abonelikler · Destek · Ayarlar · Çıkış',
    'Duyuru: Kasım ayı planlı bakım çalışması Pazar 03:00–05:00 saatleri arasında yapılacaktır. Otomatik ödeme talimatınızı Hesap Ayarları sekmesinden güncelleyebilirsiniz.',
    `Hesap Özeti · Müşteri No: M-840${String(i).padStart(3, '0')} · Tarife: Kurumsal Standart Paket · Sözleşme Bitiş: 31.12.2027 · Aktif Hat Sayısı: 3`,
    'Önceki dönem hareketleriniz bilgi amaçlı listelenmiştir; güncel ödeme için aşağıdaki son fatura özetini esas alın.',
    'Tarih | Belge No | Açıklama | Tutar | Durum',
    ...history,
    'Sık Sorulan Sorular: E-arşiv faturalarınız her ayın 1. iş günü e-posta adresinize gönderilir. İtiraz ve iptal talepleri 14 iş günü içinde sonuçlandırılır. Müşteri hizmetleri hafta içi 09:00–18:00 arasında hizmet verir.',
    `GÜNCEL ÖDENECEK FATURA · Dönem: Aralık 2026 · Son Ödeme: 05.01.2027 · Ödenecek tutar: ${amount} ${currency} · Durum: Ödeme bekliyor`,
    'Alt bilgi: © 2026 Örnek Portal A.Ş. · Aydınlatma Metni · Çerez Tercihleri · Güvenlik Bildirimi · Erişilebilirlik'
  ].join('\n')

  const prefix = `Ödenecek tutarı (amount) ve para birimini (currency) bul. Yalnızca şu anahtarları içeren bir JSON nesnesi döndür: ${fields}. Değerleri dizge olarak aynen kopyala. Araç çağırma.\nAraç şeması: ${schema}\nAraç yanıtı: `
  const wrap = text => prefix + JSON.stringify({content: [{type: 'text', text}], isError: false})
  return {id: i + 1, expected, full: wrap(fullText), compact: wrap(JSON.stringify(expected)), fullChars: fullText.length}
}

const tasks = Array.from({length: 20}, (_, i) => makeLongPage(i))
if (local) {
  const {models} = await api('tags')
  if (!models.some(m => m.name === model && m.digest === digest && !m.remote_model && !m.remote_host)) {
    throw Error('Expected local model missing or changed')
  }
}

const rows = []
try {
  for (const task of tasks) {
    const row = {id: task.id, fullPageChars: task.fullChars}
    for (const mode of task.id % 2 ? ['full', 'compact'] : ['compact', 'full']) {
      const prompt = task[mode]
      const entry = row[mode] = {bytes: Buffer.byteLength(prompt)}
      if (!local) continue
      const answer = await api('generate', {model, prompt, stream: false, think: false, format: 'json', options, keep_alive: '1m'})
      if (!answer.done || answer.model !== model || !Number.isInteger(answer.prompt_eval_count) || answer.prompt_eval_count < 1) {
        throw Error('Missing or invalid token counts')
      }
      entry.input = answer.prompt_eval_count
      entry.output = answer.eval_count
      entry.correct = correct(answer.response, task.expected)
    }
    rows.push(row)
    if (local) console.log(JSON.stringify(row))
  }
} finally {
  if (local) {
    await api('generate', {model, keep_alive: 0}).catch(() => {})
  }
}

const result = {
  tasks: rows.length,
  schemaBytes,
  images: 0,
  medianFullPageChars: median(rows.map(r => r.fullPageChars)),
  medianBytes: report(rows, 'bytes')
}
if (local) {
  const hits = mode => rows.filter(r => r[mode].correct).length
  result.model = model
  result.digest = digest
  result.options = options
  result.medianTokens = report(rows, 'input')
  result.hits = {full: hits('full'), compact: hits('compact')}
  result.targetMet = result.hits.compact >= result.hits.full && result.medianTokens.compact <= result.medianTokens.full * 0.4
}
console.log(JSON.stringify(result))
mkdirSync('.runtime', {recursive: true, mode: 0o700})
const outPath = local ? 'checks/k09-long-2026-12-27.json' : '.runtime/k09-long-bytes.json'
writeFileSync(outPath, JSON.stringify({result, rows}, null, 2) + '\n', {mode: 0o600})
