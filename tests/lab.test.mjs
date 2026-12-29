import './sample-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Lab, totalTokens } from '../apps/lab/experiments.ts'
import { score } from '../apps/lab/fixture.ts'
import { lockId } from '../scripts/bmad.mjs'
import { app } from '../apps/server/index.ts'
import { Workspace, ui } from '../apps/server/service.ts'
import { createHash } from 'node:crypto'
const hash = (s) => createHash('sha256').update(s).digest('hex')
const origin = 'http://127.0.0.1:41768'
import { PolicyError } from '../apps/lab/codex.ts'

const defect = {
  scenario: 'B',
  file: 'shipping.py',
  line: 4,
  expected: 0,
  actual: 600,
  explanation: 'Threshold excludes exact match.',
  suggestion: 'Use >=.',
}
const output = JSON.stringify({ findings: [defect] })
const mock = (id) => ({
  id,
  async inspect() {
    return { id, status: 'authenticated', models: ['gpt-6.3-astra'] }
  },
  async review(p, progress) {
    progress('Usage', { input: 123, output: 35 })
    return output
  },
})
function setup(t, limit) {
  const dir = mkdtempSync(join(tmpdir(), 'lab-testing-'))
  const workflow = 'Synthetic BMAD test'
  writeFileSync(
    join(dir, 'review.json'),
    JSON.stringify({ workflow, lockId, hash: hash(workflow), version: 'test' }),
  )
  const clients = { codex: mock('codex'), hermes: mock('hermes') }
  const lab = new Lab(dir, clients, limit)
  t.after(() => {
    lab.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, clients, lab }
}
async function finish(lab, id) {
  for (let n = 0; lab.active && n < 100; n++) await wait(5)
  assert.equal(lab.active, undefined)
  return lab.get(id)
}
test('Lab grades exact evidence and penalizes duplicates, wrong lines and speculative defects', () => {
  const value = score(
    JSON.stringify({ findings: [defect, defect, { ...defect, line: 9 }, { ...defect, scenario: 'A' }] }),
  )
  assert.equal(value.precision, 0.25)
  assert.equal(value.recall, 1 / 3)
  assert.deepEqual(value.missed, ['C', 'E'])
  assert.equal(value.falsePositives, 3)
  assert.equal(score('{"findings":[]}').precision, null)
  assert.throws(() => score('{"findings":[{"scenario":"B"}]}'))
})
test('Lab comparison uses identical input sequentially, prevents duplicates and persists', async (t) => {
  const { dir, clients, lab } = setup(t)
  const calls = []
  for (const c of Object.values(clients))
    c.review = async (p, report) => {
      calls.push(c.id)
      assert.equal(hash(p.text), lab.sample.hash)
      assert.match(p.text, /diff --git/)
      assert.doesNotMatch(p.text, /answers|Matched cases|B:\[0,600/)
      report('Reported', { input: 742 })
      await wait(10)
      calls.push('done')
      return output
    }
  const id = randomUUID()
  lab.start(id, 'both')
  lab.start(id, 'both')
  assert.throws(() => lab.start(randomUUID(), 'codex'))
  assert.throws(() => lab.start(id, 'hermes'))
  const data = await finish(lab, id)
  assert.deepEqual(calls, ['codex', 'done', 'hermes', 'done'])
  assert.equal(data.runs[1].usage.input, 742)
  assert.equal(data.runs[0].status, 'completed')
  const restored = new Lab(dir, clients)
  assert.deepEqual(restored.get(id), data)
  assert.equal(restored.sample.hash, lab.sample.hash)
  restored.db.close()
})
test('Lab interrupted reports survive restart without resubmission', (t) => {
  const { dir, lab, clients } = setup(t)
  lab.save({
    id: 'original',
    runs: [{ engine: 'codex', status: 'running', usage: { input: 45 } }],
    created: 10,
    events: [],
  })
  const after = new Lab(dir, clients)
  assert.equal(after.get('original').runs[0].status, 'interrupted')
  assert.equal(after.get('original').runs[0].usage.input, 45)
  assert.equal(after.active, undefined)
  after.db.close()
})
test('Lab stop and timeout are scoped and never retry or start the queued engine', async (t) => {
  for (const stop of [true, false]) {
    const { lab, clients } = setup(t, stop ? 1000 : 40)
    let runs = 0
    clients.codex.review = async (_p, _report, signal) => {
      runs++
      await wait(2000, null, { signal })
    }
    clients.hermes.review = async () => {
      runs++
      return output
    }
    const id = randomUUID()
    lab.start(id, 'both')
    await wait(5)
    lab.stop(randomUUID())
    assert.equal(lab.active.abort.signal.aborted, false)
    if (stop) lab.stop(id)
    const data = await finish(lab, id)
    assert.deepEqual(
      data.runs.map((r) => r.status),
      [stop ? 'stopped' : 'timed-out', 'stopped'],
    )
    assert.equal(runs, 1)
  }
})
test('Lab rejects unsupported models, invalid reports and policy violations', async (t) => {
  const { lab, clients } = setup(t)
  clients.codex.inspect = async () => ({ status: 'authenticated', models: ['another-model'] })
  const run = async () => {
    const id = randomUUID()
    lab.start(id, 'codex')
    return (await finish(lab, id)).runs[0]
  }
  assert.match((await run()).error, /No fallback/)
  clients.codex.inspect = mock('codex').inspect
  clients.codex.review = async () => '{wrong}'
  assert.match((await run()).error, /invalid findings/)
  clients.codex.review = async () => {
    throw new PolicyError('Denied')
  }
  assert.equal((await run()).permissions, false)
})
test('Lab enforces one-time launch, local origin, request shape, report and SSE replay', async (t) => {
  const { dir, lab } = setup(t)
  const ws = new Workspace(dir)
  ws.run = async (name, { id, prId }) => {
    assert.equal(name, 'benchmarkPR')
    return {
      project: id,
      prId,
      files: 1,
      context: 'private discussion',
      base: 'a'.repeat(40),
      head: 'b'.repeat(40),
      branch: 'fix',
      destination: 'main',
      patch: 'private code',
    }
  }
  const api = app(ws, 41768, () => lab)
  t.after(() => api.close())
  const ticket = 'b'.repeat(64)
  writeFileSync(join(ui, 'launch', hash(ticket)), '')
  const headers = { host: new URL(origin).host, origin }
  const request = (url, payload) =>
    api.inject({ url: '/api/' + url, method: payload ? 'POST' : 'GET', headers, payload })
  assert.equal((await request('engines')).statusCode, 401)
  const res = await request('session', { ticket })
  assert.equal(res.statusCode, 200)
  assert.equal((await request('session', { ticket })).statusCode, 401)
  headers.cookie = res.headers['set-cookie'].split(';')[0]
  headers.origin = 'http://example.invalid'
  assert.equal((await request('engines')).statusCode, 403)
  headers.origin = origin
  const id = randomUUID()
  assert.equal((await request('experiments', { mode: 'codex', id, command: 'untrusted' })).statusCode, 400)
  assert.equal((await request('experiments', { mode: 'codex', id })).statusCode, 200)
  await finish(lab, id)
  assert.equal((await request('experiments/' + id + '/report')).json().runs[0].status, 'completed')
  const replay = await request('experiments/' + id + '/events')
  assert.match(replay.body, /Report ready/)
  assert.ok(!existsSync(join(ui, 'launch', hash(ticket))))
  const preview = (payload) => request('experiments/preview', payload)
  assert.equal((await preview({ scenario: 'large' })).json().scope.files, 104)
  assert.equal((await preview({ scenario: 'pr', project: 'example', prId: 3, repo: '/tmp' })).statusCode, 400)
  const first = (await preview({ scenario: 'pr', project: 'example', prId: 3 })).json()
  assert.doesNotMatch(JSON.stringify(first), /private|packet/)
  const body = { mode: 'both', id: randomUUID(), scenario: 'pr', hash: first.hash }
  assert.equal((await request('experiments', body)).statusCode, 409)
  body.confirmPR = true
  const second = (await preview({ scenario: 'pr', project: 'example', prId: 4 })).json()
  assert.equal((await request('experiments', body)).statusCode, 409)
  const submitted = []
  for (const c of Object.values(lab.clients))
    c.review = async (p) => {
      submitted.push(p.text)
      return '{"findings":[]}'
    }
  body.hash = second.hash
  assert.equal((await request('experiments', body)).statusCode, 200)
  const data = await finish(lab, body.id)
  assert.equal(submitted.length, 2)
  assert.equal(submitted[0], submitted[1])
  assert.match(submitted[0], /private discussion/)
  assert.doesNotMatch(JSON.stringify(data), /private/)
  assert.deepEqual(data.runs[0].observations, [])
  assert.equal(data.runs[0].result, undefined)
  assert.equal((await request('experiments', body)).statusCode, 200)
  assert.equal(submitted.length, 2)
})

test('Lab checks both accounts before spending, but native mode never requires Hermes', async (t) => {
  const { lab, clients } = setup(t)
  let calls = 0
  clients.hermes.inspect = async () => ({ status: 'unauthenticated', models: [] })
  clients.codex.review = async () => {
    calls++
    return output
  }
  const first = randomUUID()
  lab.start(first, 'both')
  assert.match((await finish(lab, first)).runs[0].error, /Hermes account/)
  assert.equal(calls, 0)
  clients.hermes.inspect = async () => {
    throw Error('Hermes should never be invoked')
  }
  const native = randomUUID()
  lab.start(native, 'codex')
  assert.equal((await finish(lab, native)).runs[0].status, 'completed')
  assert.equal(calls, 1)
})

test('Device codes stay in memory, cancellation releases the session', async (t) => {
  const { lab, clients } = setup(t)
  assert.throws(() => lab.login('hermes'), /shared OpenAI connection/)
  assert.equal(lab.loginSignals.size, 0)
  clients.codex.login = async (device, signal) => {
    device({ url: 'https://auth.openai.com/codex/device', code: 'sample-code' })
    await wait(3000, null, { signal })
  }
  lab.login('codex')
  assert.equal((await lab.inspect('codex')).device.code, 'sample-code')
  assert.throws(() => lab.start(randomUUID(), 'both'))
  lab.loginSignals.get('codex').abort()
  await wait(10)
  assert.equal((await lab.inspect('codex')).device, undefined)
  assert.equal(lab.list().length, 0)
})

test('Comparable totals include cache once, never add reasoning twice, and preserve unknowns', () => {
  const common = { output: 125, reasoning: 25, cached: 100, cacheWrite: 0 }
  assert.equal(totalTokens({ engine: 'codex', usage: { ...common, input: 1234 } }), 1359)
  assert.equal(totalTokens({ engine: 'hermes', usage: { ...common, input: 1134 } }), 1359)
  assert.equal(totalTokens({ engine: 'hermes', usage: { input: 10, output: 20 } }), undefined)
})

import { generate, executeCases } from '../apps/lab/scenarios.ts'
import { metadata } from '../apps/lab/fixture.ts'
test('Every synthetic oracle agrees with executable base and candidate and penalizes wrong locations', (t) => {
  const { lab } = setup(t)
  for (const [id, files, defects] of [
    ['small', 5, 5],
    ['medium', 30, 15],
    ['large', 104, 26],
    ['business', 6, 6],
    ['agentic', 6, 6],
  ]) {
    const sample = lab.synthetic(id)
    const data = generate(id)
    const a = executeCases(data, 'before'),
      b = executeCases(data, 'after')
    assert.equal(sample.scope.files, files)
    assert.equal(Object.keys(data.answers).length, defects)
    assert.deepEqual(
      Object.keys(a)
        .filter((k) => a[k] !== b[k])
        .sort(),
      Object.keys(data.answers).sort(),
    )
    assert.ok(Object.keys(a).length > defects)
    const findings = Object.entries(data.answers).map(([scenario, f]) => {
      assert.notEqual(
        data.before[f.file].split('\n')[f.lines[0] - 1],
        data.after[f.file].split('\n')[f.lines[0] - 1],
      )
      return {
        ...defect,
        scenario,
        file: f.file,
        line: f.lines[0],
        expected: a[scenario],
        actual: b[scenario],
      }
    })
    const grade = () => sample.grade(JSON.stringify({ findings })).result
    assert.equal(grade().recall, 1)
    assert.equal(grade().precision, 1)
    findings[0].file = 'wrong.py'
    assert.equal(grade().falsePositives, 1)
    assert.equal(grade().missed.length, 1)
    assert.doesNotMatch(JSON.stringify(metadata(sample)), /"answers":|"tools":|"packet":|\+def quote/)
  }
})
test('Agentic review executes bounded host tools, aggregates usage and isolates engines', async (t) => {
  const { lab, clients } = setup(t)
  const sample = lab.synthetic('agentic')
  for (const client of Object.values(clients)) {
    let turns = 0
    client.review = async (packet, notify) => {
      turns++
      notify('Review started', { tools: 0 })
      notify('Reported', { input: 20, output: 10, cached: 0, cacheWrite: 0 })
      if (turns === 1) {
        assert.doesNotMatch(packet.text, /def quote|answers/)
        return JSON.stringify({
          actions: [
            { tool: 'read', argument: 'retry.py' },
            { tool: 'search', argument: 'return' },
          ],
        })
      }
      assert.match(packet.text, /def quote/)
      if (turns === 2)
        return JSON.stringify({
          actions: [
            { tool: 'diff', argument: '*' },
            { tool: 'test', argument: '*' },
          ],
        })
      assert.match(packet.text, /test \*\n\{.*"L1":250/)
      return JSON.stringify({ findings: [] })
    }
  }
  const id = randomUUID()
  lab.start(id, 'both', sample)
  const data = await finish(lab, id)
  for (const r of data.runs) {
    assert.equal(r.status, 'completed', r.error)
    assert.equal(r.calls, 3)
    assert.equal(r.usage.tools, 4)
    assert.equal(r.totalTokens, 90)
    assert.ok(data.events.some((e) => e.engine === r.engine && e.message.includes('6/12 passed')))
  }
  assert.doesNotMatch(JSON.stringify(data), /def quote/)
  assert.throws(() => lab.start(id, 'both', lab.sample))
})
test('Agentic review stops on out-of-scope or repeated actions without invoking another engine', async (t) => {
  const { lab, clients } = setup(t)
  for (const arg of ['../../.env', 'retry.py']) {
    clients.codex.review = async () => JSON.stringify({ actions: [{ tool: 'read', argument: arg }] })
    const id = randomUUID()
    lab.start(id, 'both', lab.synthetic('agentic'))
    const data = await finish(lab, id)
    assert.equal(data.runs[0].status, 'failed')
    assert.equal(data.runs[0].calls, arg === 'retry.py' ? 2 : 1)
    assert.equal(data.runs[1].status, 'stopped')
  }
})
