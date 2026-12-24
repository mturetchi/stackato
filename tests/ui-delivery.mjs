// Runs from hermes_integration.py with a disposable registry and a local bare origin.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Workspace } from '../apps/server/service.ts'
import { app } from '../apps/server/index.ts'
import { readRegistry, roles, git } from '../scripts/core.mjs'
import { ticket } from '../scripts/ui.mjs'
const repo = readRegistry()['hermes-style'].repo
assert.equal(repo, join(homedir(), 'checkout'))
assert.equal(git(repo, 'remote', 'get-url', '--push', 'origin'), join(homedir(), 'origin.git'))
const ws = new Workspace()
ws.agents = async () => roles.map((role) => ({ role, ready: true, auth: true }))
ws.gateway = async ({ action, id }) => (action === 'create' ? { session: id } : { outcome: 'completed' })
const api = app(ws)
const headers = { host: '127.0.0.1:41768', origin: 'http://127.0.0.1:41768' }
const call = async (url, payload, code = 200) => {
  const r = await api.inject({ url: '/api/' + url, method: payload ? 'POST' : 'GET', headers, payload })
  assert.equal(r.statusCode, code, r.body)
  if (r.cookies[0]) headers.cookie = 'stackato=' + r.cookies[0].value
  return r.json()
}
await call('session', { ticket: ticket().split('#')[1] })
const [, , op, card] = process.argv
if (op === 'start') {
  const id = crypto.randomUUID()
  const input = {
    id: crypto.randomUUID(),
    mode: 'task',
    text: 'Fix the policy bug and push the reviewed changes',
  }
  await call('conversations', { id, project: 'hermes-style' })
  const done = once(ws.events, id)
  await call('conversations/' + id + '/messages', input)
  await done
  await call('conversations/' + id + '/messages', input)
  const confirm = 'tasks/' + input.id + '/confirm'
  await call(confirm, { allow: true, push: false }, 400)
  assert.equal(ws.one('select stage from requests').stage, 'confirm')
  await call(confirm, { allow: true, push: true })
  await call(confirm, { allow: true, push: true })
  const r = ws.one('select * from requests')
  assert.equal(r.stage, 'assigned', r.error)
  const head = await call('tasks/' + r.card)
  assert(head.write && head.push)
  console.log(JSON.stringify({ root: head.cards[0].card, branch: head.branch }))
} else {
  const path = 'tasks/hermes-style~' + card
  if (op === 'rework' || op === 'triage') {
    const blocked = await call(path)
    assert.equal(blocked.corrections, op === 'triage' ? 3 : 2)
    assert.equal(blocked.cards.find((c) => c.card === card).status, op === 'triage' ? 'triage' : 'blocked')
    assert.equal(blocked.rework.key, 'hermes-style~' + card)
    const { run, fingerprint } = blocked.rework
    const grant = { run, fingerprint, push: true, confirm: true }
    for (const change of [
      { run: run - 1 },
      { fingerprint: '0'.repeat(64) },
      { confirm: false },
      { push: false },
    ])
      await call(path + '/rework', { ...grant, ...change }, 400)
    await call(path + '/rework', grant)
    await call(path + '/rework', grant, 400)
    const queued = await call(path)
    assert.equal(queued.corrections, blocked.corrections + 1)
    assert(queued.models.find((m) => m.run === run && m.outcome === 'blocked').authorizedAt)
    assert.equal(queued.rework, undefined)
    assert.equal(queued.branch, blocked.branch)
    assert.deepEqual(queued.results, {})
    assert.equal(queued.cards.find((c) => c.card === card).role, 'developer')
    assert.equal(queued.cards.find((c) => c.card === card).status, 'ready')
  }
  if (op === 'resume') {
    await call(path + '/resume', { text: 'Proceed.' }, 400)
    await call(path + '/resume', { text: 'Proceed with the synthetic fix.', allowWrite: true, push: true })
  }
  if (op === 'result') {
    const report = await call(path + '/evidence')
    const history = await call(path + '/models')
    assert(history.some((r) => r.role === 'reviewer' && r.effort === 'max'))
    assert(history.some((r) => r.role === 'developer' && r.effort === 'xhigh'))
    assert.equal(report.delivery.status, 'pushed')
    assert.equal(report.delivery.commit, report.approval.commit)
    assert(report.files.includes('new-file'))
    assert.match((await call(path + '/diff?file=new-file')).modified, /correction/)
    await call(path + '/diff?file=..%2Foutside', undefined, 400)
  }
  if (op === 'stale') {
    const report = await call(path + '/evidence')
    assert(report.stale && !report.approval && !report.delivery)
  }
}
await api.close()
ws.db.close()
