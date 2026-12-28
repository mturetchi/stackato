// Optional. Run against an installed gateway. The model fixture listens on a
// random loopback port and the turn uses an explicit synthetic credential.
import { profileFor, readRegistry } from '../scripts/core.mjs'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { bridge } from '../packages/hermes-client/index.ts'
import { profiles, home, roles } from '../scripts/core.mjs'

import { Workspace } from '../apps/server/service.ts'
let seen, tools, probeRole
const model = createServer(async (req, res) => {
  let input = ''
  for await (const chunk of req) input += chunk
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"data":[]}')
    return
  }
  const request = JSON.parse(input)
  if (input.includes('SYNTHETIC_STOP_TEST')) await wait(3000)
  if (request.tools) tools = request.tools.map((t) => t.function?.name)
  const reply =
    request.messages?.find((m) => m.role === 'tool') ||
    (!request.messages || !request.tools?.length ? {} : null)
  if (reply?.content) seen = reply.content
  const call = {
    index: 0,
    id: 'call_project',
    type: 'function',
    function: {
      name: !probeRole || probeRole === 'orchestrator' ? 'stackato_orchestrate' : 'stackato_task',
      arguments: JSON.stringify({ operation: probeRole ? 'probe' : 'projects' }),
    },
  }
  const base = { id: 'chatcmpl-fixture', model: request.model, created: Math.floor(Date.now() / 1000) }
  if (request.stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const delta of reply
      ? [{ role: 'assistant', content: 'STACKATO' }, { content: '_OK' }, {}]
      : [{ role: 'assistant', tool_calls: [call] }, {}]) {
      res.write(
        'data: ' +
          JSON.stringify({
            ...base,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta,
                finish_reason: delta.content || delta.tool_calls ? null : reply ? 'stop' : 'tool_calls',
              },
            ],
          }) +
          '\n\n',
      )
      await wait(100)
    }
    res.end('data: [DONE]\n\n')
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: reply
              ? { role: 'assistant', content: 'STACKATO_OK' }
              : { role: 'assistant', content: null, tool_calls: [call] },
            finish_reason: reply ? 'stop' : 'tool_calls',
          },
        ],
      }),
    )
  }
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
async function fixtureSession(role) {
  const profile = profileFor(role)
  const env = { ...process.env, HERMES_PROFILE: profile, HERMES_HOME: join(profiles, profile) }
  const [python, ...args] = JSON.parse(
    execFileSync('hermes', ['--print-runtime-command'], { encoding: 'utf8', env }),
  )
  const bootstrap = args.pop().split('runpy.run_module(')[0]
  const proc = spawn(
    python,
    [
      ...args,
      bootstrap +
        `
import asyncio,uuid
from hermes_cli.gateway_client import connect_gateway
async def create():
    async with connect_gateway(sessions_only=True) as c:
        result=await c.rpc("session.create",source="gui",request_id=uuid.uuid4().hex,
                provider="custom",base_url="http://127.0.0.1:${model.address().port}/v1",model="synthetic-test",
                api_key="local-fixture",toolsets=["stackato"],client={"name":"stackato","kind":"webapp"})
        print(result["session_id"])
asyncio.run(create())
`,
    ],
    { cwd: home, env, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  let session = ''
  for await (const line of proc.stdout) session += line
  session = session.trim()
  assert(session.startsWith('local-'))
  return session
}
try {
  const session = await fixtureSession('orchestrator')
  const input = crypto.randomUUID()
  const [project, ...other] = Object.keys(readRegistry())
  assert.ok(project, 'Register a test project first.')
  const text = project + ': Synthetic connection check. List projects and reply with STACKATO_OK.'
  const ws = new Workspace()
  const id = crypto.randomUUID()
  ws.sql(
    'INSERT INTO conversations VALUES(?,?,?,?,?)',
    id,
    session,
    project,
    'Gateway fixture',
    Date.now(),
  )
  ws.sql(
    'INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,1,NULL,NULL)',
    input,
    id,
    text,
    text,
    'chat',
    Date.now(),
    '{}',
    'chat',
    0,
  )
  try {
    const events = []
    const result = await bridge({ action: 'submit', session, input, text }, 'orchestrator', (event) =>
      events.push(event.kind),
    )
    console.log('Gateway events', events, 'outcome', result.outcome)
    assert.deepEqual(tools, ['stackato_orchestrate'])
    assert.ok(events.includes('activity') && events.includes('delta'))
    assert.equal(result.text, 'STACKATO_OK')
    assert.ok(String(seen).includes(project))
    for (const id of other) assert.ok(!String(seen).includes(id))
    const history = await bridge({ action: 'history', session })
    assert.deepEqual(
      history.messages.map((m) => m.text),
      [text, 'STACKATO_OK'],
    )
    const retried = await bridge({ action: 'submit', session, input, text })
    assert.equal(retried.text, 'STACKATO_OK')
    assert.equal((await bridge({ action: 'history', session })).messages.length, 2)
    console.log('Native gateway stream, history and exact retry passed.')
  } finally {
    ws.sql('DELETE FROM requests WHERE id=?', input)
    ws.sql('DELETE FROM conversations WHERE id=?', id)
    ws.db.close()
  }
  const stopSession = await fixtureSession('orchestrator')
  const admitted = Promise.withResolvers()
  const pending = bridge(
    {
      action: 'submit',
      session: stopSession,
      input: crypto.randomUUID(),
      text: 'SYNTHETIC_STOP_TEST',
    },
    'orchestrator',
    (event) => {
      if (event.kind === 'accepted') admitted.resolve(event.admission)
    },
  )
  const admission = await Promise.race([
    admitted.promise,
    pending.then(() => {
      throw Error('No admission')
    }),
  ])
  const cancelled = await bridge({ action: 'stop', session: stopSession, admission })
  assert.equal(cancelled.stopped, true)
  assert.notEqual((await pending).outcome, 'completed')
  console.log('Native gateway cancelled a specific synthetic admission.')
  for (const role of roles) {
    seen = null
    probeRole = role
    const sid = await fixtureSession(role)
    const activities = []
    const result = await bridge(
      {
        action: 'submit',
        input: crypto.randomUUID(),
        session: sid,
        text: 'Synthetic probe. Use the Stackato probe operation.',
      },
      role,
      (event) => {
        if (event.kind === 'activity')
          activities.push(event.operation === 'probe' ? event.tool : 'unexpected')
      },
    )
    assert.equal(result.outcome, 'completed')
    assert.deepEqual(activities, [role === 'orchestrator' ? 'stackato_orchestrate' : 'stackato_task'])
    assert.deepEqual(JSON.parse(seen), { agent: role, ok: true })
    console.log(role, 'used the permitted probe through the native gateway.')
  }
} finally {
  model.closeAllConnections()
  model.close()
}
