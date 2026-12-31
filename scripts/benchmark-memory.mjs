// Only synthetic documents, in a fresh local store. Ground truth stays outside Engram.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { connect, enabled } from '../packages/engram-client/index.mjs'
const corpus = [
  'Use a stable idempotency key to prevent duplicate payment charges.',
  'Retry shipment creation after a carrier timeout with a unique shipment identifier.',
  'Expire the authentication session when the account is locked.',
  'Use full UTC timestamps to order scheduled reminders.',
  'Preserve the existing database when a migration fails.',
  'Clear the cache after publishing a product price change.',
]
const cases = [
  ['Cum evităm plata de două ori?', 'payment idempotency', 0],
  ['如何避免重复扣款？', 'duplicate payment', 0],
  ['¿Cómo evito enviar dos veces un paquete?', 'shipment identifier', 1],
  ['Quand faut-il invalider la connexion ?', 'authentication session', 2],
  ['What timezone do reminders use?', 'reminders timestamps', 3],
  ['Cum recuperăm datele când migrarea eșuează?', 'database migration', 4],
  ['Wann müssen wir den Preis-Cache leeren?', 'cache price', 5],
  ['كيف نمنع تكرار الشحنات؟', 'shipment creation', 1],
  ['Как упорядочить напоминания?', 'order reminders', 3],
  ['How do I change the color of a button?', 'button color', -1],
]
if (!enabled()) throw Error('Install and enable Engram first.')
function score(predictions) {
  let selected = 0,
    correct = 0,
    wrong = 0
  predictions.forEach((p, i) => {
    if (p >= 0) selected++
    if (p === cases[i][2]) correct++
    else if (p >= 0) wrong++
  })
  return {
    cases: cases.length,
    correct,
    selected,
    wrong,
    precision: selected ? (selected - wrong) / selected : null,
    recall: (selected - wrong) / cases.filter((c) => c[2] >= 0).length,
  }
}
const dir = mkdtempSync(join(tmpdir(), 'stackato-evaluation-'))
try {
  const report = { Disabled: score(cases.map(() => -1)) }
  await connect(dir, async (call) => {
    const ids = []
    for (const [index, content] of corpus.entries())
      ids.push(
        (await call('mem_save', { title: 'Procedure ' + index, content, topic_key: 'sample/' + index })).id,
      )
    for (const [i, mode] of ['Engram original terms', 'Engram curated English terms'].entries()) {
      const predicted = []
      for (const input of cases) {
        const query = input[i].replace(/[^\p{L}\p{N} ]/gu, ' ')
        const hits = await call('mem_search', { query, limit: 3, response_format: 'compact' })
        predicted.push(ids.indexOf(hits.results?.[0]?.id))
      }
      report[mode] = score(predicted)
    }
  })
  if (process.argv.includes('--embeddings')) {
    const input = JSON.stringify({ corpus, queries: cases.map(([q]) => q) })
    report['Experimental multilingual E5'] = score(
      JSON.parse(
        execFileSync('uv', ['run', '--script', 'scripts/benchmark-embeddings.py'], {
          input,
          encoding: 'utf8',
          timeout: 240000,
        }),
      ),
    )
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
