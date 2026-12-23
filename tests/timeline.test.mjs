import assert from 'node:assert/strict'
import test from 'node:test'
import { chatTurns, activitySteps } from '../apps/web/src/timeline.ts'

const pr = 'https://bitbucket.org/fixture/project/pull-requests/226'
const row = (at, text) => ({ id: String(at), at, text, plan: { target: { prId: 226 } } })
const user = (at, text) => ({ role: 'user', at, text })
const reply = (at) => ({ role: 'assistant', at, text: 'Request received.' })

test('PR retries with no chat message stay between turns, even with repeated prompts', () => {
  const requests = [
    row(1, 'Review'),
    row(10, 'Review again'),
    row(20, 'Review again'),
    row(30, 'Review again'),
  ]
  const messages = [
    user(2, 'Review'),
    reply(3),
    user(11, 'Review again'),
    reply(12),
    user(31, 'Review again\n' + pr),
    reply(32),
    reply(33),
  ]
  const turns = chatTurns({ messages, requests })
  assert.deepEqual(
    turns.map((t) => t.request),
    requests,
  )
  assert.deepEqual(
    turns.map((t) => t.messages.map((m) => m.at)),
    [[2, 3], [11, 12], [], [31, 32, 33]],
  )
})

test('Unmatched turns, missing dates, and pending admissions never discard messages or requests', () => {
  const messages = [reply(2), user(4, 'Separate message'), reply(5), user(undefined, 'Next'), reply()]
  const requests = [row(1, 'Earlier'), row(6, 'Next'), row(9, 'Waiting')]
  const turns = chatTurns({ messages, requests })
  assert.deepEqual(
    turns.flatMap((t) => t.messages),
    messages,
  )
  assert.deepEqual(turns.map((t) => t.request).filter(Boolean), requests)
  assert.deepEqual(turns.at(-1).messages, [])
  assert.equal(turns.at(-2).messages[0].text, 'Next')
  assert.equal(turns.find((t) => t.messages[0]?.at === 4).request, undefined)
})

test('The same card keeps each owner, including pending handoffs and repeated corrections', () => {
  const cards = [
    {
      card: 'x',
      id: 'project~x',
      role: 'developer',
      created: 1000,
      started: 2000,
      status: 'ready',
      result: 'stale reason',
    },
  ]
  const models = [{ card: 'x', role: 'reviewer', model: 'planned' }]
  for (let i = 0; i < 4; i++) {
    const review = i % 2 === 1
    models.push({
      run: i + 1,
      card: 'x',
      role: review ? 'reviewer' : 'developer',
      at: new Date(2000 + 2000 * i).toISOString(),
      ended: 3000 + 2000 * i,
      summary: 'Run ' + (i + 1),
      outcome: review ? 'changes_requested' : 'review_requested',
    })
  }
  const steps = activitySteps({ cards, models })
  assert.deepEqual(
    steps.map((s) => s.role),
    ['developer', 'reviewer', 'developer', 'reviewer', 'developer'],
  )
  assert.deepEqual(
    steps.map((s) => s.to),
    ['reviewer', 'developer', 'reviewer', 'developer', undefined],
  )
  assert.deepEqual(
    steps.map((s) => s.status),
    ['review_requested', 'changes_requested', 'review_requested', 'changes_requested', 'ready'],
  )
  assert.equal(steps[3].round, 2)
  assert.equal(steps[4].started, undefined)
  assert.equal(steps[4].text, undefined)
  assert.equal(steps[4].pass, 3)
  cards[0].status = 'running'
  models.push({ run: 5, role: 'developer', card: 'x', at: new Date(12000).toISOString() })
  const live = activitySteps({ cards, models })
  assert.equal(live.length, 5)
  assert.equal(live[4].started, 12000)
  assert.equal(live[4].text, undefined)
  assert.equal(live[3].text, 'Run 4')
  assert.equal(live[3].ended, 9000)
})

test('QA handed work to the first Developer even after the card moves to Reviewer', () => {
  const cards = [
    { card: 'q', role: 'qa', status: 'done' },
    { card: 'i', role: 'reviewer', status: 'review' },
  ]
  const models = [
    { card: 'q', role: 'qa', run: 1, at: '2026-01-01T00:00:00Z', ended: 1000, outcome: 'completed' },
    {
      card: 'i',
      role: 'developer',
      run: 2,
      at: '2026-01-01T00:01:00Z',
      ended: 2000,
      outcome: 'review_requested',
    },
  ]
  const steps = activitySteps({ cards, models })
  assert.deepEqual(
    steps.map((s) => s.to),
    ['developer', 'reviewer', undefined],
  )
  assert.equal(steps[2].status, 'review')
  assert.equal(steps[2].started, undefined)
})
