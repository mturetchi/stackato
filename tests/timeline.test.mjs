import assert from 'node:assert/strict'
import test from 'node:test'
import { chatTurns } from '../apps/web/src/timeline.ts'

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
