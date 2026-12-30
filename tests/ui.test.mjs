import { samplePolicies } from './samples.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// Keep the HTTP tests independent of the operator's profiles, boards and repositories.
const home = mkdtempSync(join(tmpdir(), 'stackato-ui-home-'))
process.env.HOME = home
samplePolicies(home)
test.after(() => rmSync(home, { recursive: true, force: true }))
const { app } = await import('../apps/server/index.ts')
const { Workspace } = await import('../apps/server/service.ts')
const { ticket } = await import('../scripts/ui.mjs')
const { setFixtureRepo } = await import('./project-fixture.mjs')
const { roles, readRegistry, source, mkdir, save, home: root } = await import('../scripts/core.mjs')
mkdir(root)
save(
  join(root, 'projects.json'),
  Object.fromEntries(
    ['demo-alpha', 'demo-bravo', 'demo-charlie', 'demo-delta', 'demo-echo', 'demo-foxtrot'].map((id) => [
      id,
      { repo: source },
    ]),
  ),
)

const headers = { host: '127.0.0.1:41768', origin: 'http://127.0.0.1:41768' }
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-ui-'))
  const ws = new Workspace(dir)
  const server = app(ws)
  const launched = []
  const histories = {}
  ws.agents = async () => roles.map((role) => ({ role, ready: true, auth: true }))
  ws.run = async (job, data) => {
    assert.equal(job, 'launch')
    launched.push(data)
    return { card: 't_demo' }
  }
  ws.gateway = async (data, role, event) => {
    assert.equal(role || 'orchestrator', 'orchestrator')
    if (data.action === 'create') {
      histories[data.id] ??= []
      return { session: data.id }
    }
    if (data.action === 'history') return { messages: histories[data.session] }
    assert.equal(data.action, 'submit')
    histories[data.session].push({ role: 'user', text: data.text })
    event({ kind: 'delta', text: 'Hello' })
    histories[data.session].push({ role: 'assistant', text: 'Hello' })
    return { outcome: 'completed' }
  }
  const link = ticket().split('#')[1]
  const first = await server.inject({
    method: 'POST',
    url: '/api/session',
    headers,
    payload: { ticket: link },
  })
  assert.equal(first.statusCode, 200)
  const cookie = 'stackato=' + first.cookies[0].value
  const call = async (path, payload, code = 200, override = {}, method = payload ? 'POST' : 'GET') => {
    const r = await server.inject({
      url: '/api/' + path,
      method,
      headers: { ...headers, cookie, ...override },
      payload,
    })
    assert.equal(r.statusCode, code, r.body)
    return r.json()
  }
  t.after(async () => {
    await server.close()
    ws.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { ws, server, call, link, launched }
}
test('UI protects loopback, one-use authentication, origins and fixed actions', async (t) => {
  const { call, link } = await fixture(t)
  await call('session', { ticket: link }, 401)
  await call('projects', null, 401, { cookie: 'none' })
  await call('projects', null, 403, { host: 'outsider.test' })
  await call('preferences', { theme: 'light' }, 403, { origin: 'https://example.com' })
  await call('agents/developer/model', { model: 'hello; echo bad' }, 400)
  await call('conversations', { id: randomUUID(), project: '../../foo' }, 400)
  await call('tasks/t_fake/resume', { text: 'go' }, 400)
  await call('projects/demo-alpha/preview', { text: 'Please update demo-charlie' }, 400)
})
test('UI bilingual project conversations persist, deduplicate requests and enforce separate push consent', async (t) => {
  const { call, launched, ws } = await fixture(t)
  const ids = Object.keys(readRegistry())
  assert.ok(ids.length >= 6)
  for (const project of ids.slice(0, 6)) {
    const id = randomUUID()
    const path = 'conversations/' + id
    await call('conversations', { id, project })
    await call('conversations', { id, project: ids.find((n) => n !== project) }, 400)
    const readonly = { id: randomUUID(), text: 'Investigate the test fixture', mode: 'auto' }
    await Promise.all([call(path + '/messages', readonly), call(path + '/messages', readonly)])
    await call(path + '/messages', { ...readonly, text: 'New instruction' }, 400)
    const input = {
      id: randomUUID(),
      text: 'Verifică de ce căutarea întârzie, găsește cauza, implementează fixul și fă push după review.',
      mode: 'auto',
    }
    await call(path + '/messages', input)
    const thread = await call(path)
    assert.equal(thread.messages.length, 4)
    assert.equal(thread.messages[2].text, input.text)
    assert.equal(thread.requests[1].stage, 'confirm')
    const confirm = 'tasks/' + input.id + '/confirm'
    await call(confirm, { allow: true }, 400)
    await call(confirm, { allow: true, push: true, branch: 'main' }, 400)
    await Promise.all([
      call(confirm, { allow: true, push: true }),
      call(confirm, { allow: true, push: true }),
    ])
    const plain = { id: randomUUID(), text: 'Fix this and push', mode: 'chat' }
    await call(path + '/messages', plain)
    assert.equal((await call(path)).requests[2].stage, 'chat')
    assert.equal(ws.conversation(id).project, project)
  }
  assert.equal(launched.length, 12)
  assert.equal(launched.filter((l) => l.preview.push).length, 6)
})
test('decline, setup, and blocked retry never bypass user authorization', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const id = randomUUID(),
    body = { id: randomUUID(), text: 'Repair the broken assertion' }
  await call('conversations', { id, project: 'demo-alpha' })
  await call('conversations/' + id + '/messages', body)
  await call('tasks/' + body.id + '/retry', {})
  await call('tasks/' + body.id + '/confirm', { allow: false })
  await call('tasks/' + body.id + '/confirm', { allow: true })
  assert.equal(launched.length, 0)
  ws.agents = async () => [{ role: 'orchestrator', ready: true, auth: true }]
  const task = { id: randomUUID(), text: 'Investigate the issue' }
  await call('conversations/' + id + '/messages', task)
  await call('tasks/' + task.id + '/retry', {})
  assert.equal((await call('conversations/' + id)).requests[1].stage, 'setup')
  assert.equal(launched.length, 0)
})

test('Shared Codex APIs require a live catalog, pin models and pause at quota', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const { profiles } = await import('../scripts/core.mjs')
  const { settingsFile, definition } = await import('../scripts/models.mjs')
  const { hostConfig } = await import('../scripts/agents.mjs')
  mkdir(join(profiles, 'bmad-agent-dev'))
  save(settingsFile('developer'), hostConfig('developer'))
  const agents = roles.map((role) => ({ role, ready: true, adaptive: true, ...definition(role) }))
  ws.agents = Workspace.prototype.agents.bind(ws)
  ws.run = async (job) => {
    assert.equal(job, 'agents')
    return agents
  }
  let status = 'unverified'
  ws.gateway = async (data, role, emit) => {
    if (data.action === 'provider')
      return {
        status,
        provider: 'openai-codex',
        inherited: true,
        models: status === 'authenticated' ? ['gpt-6.3-astra', 'gpt-6.2-sol'] : [],
        windows: [],
        checked: Date.now(),
      }
    if (data.action === 'create') return { session: randomUUID() }
    if (data.action === 'submit') {
      emit({ kind: 'activity', tool: 'stackato_task', operation: 'probe' })
      return { outcome: 'completed', text: 'STACKATO_OK developer' }
    }
    throw Error('unexpected operation')
  }
  const base = 'providers/openai-codex'
  assert.equal((await call('providers'))[0].status, 'unverified')
  assert.equal((await call('agents/developer/model')).auth, false)
  const update = { model: 'gpt-6.2-sol', effort: 'high', adaptive: false }
  await call('agents/developer/model', update, 400)
  status = 'authenticated'
  await call(base + '/refresh', {})
  assert.equal((await call(base + '/models')).models.length, 2)
  assert.deepEqual((await call(base + '/usage')).windows, [])
  await call('agents/developer/model', { ...update, model: 'gpt-unknown' }, 400)
  assert.equal((await call('agents/developer/model', update)).adaptive, false)
  assert.equal((await call('agents/developer/model', { restore: true })).model, 'gpt-6.3-astra')
  await call('agents/developer/test', {})
  assert.ok((await call('agents/developer/model')).verified)
  status = 'rate-limited'
  await call(base + '/refresh', {})
  assert.equal((await call('agents/developer/model')).status, 'rate-limited')
  await call('agents/developer/test', {}, 400)
  assert.equal(launched.length, 0)
})

test('A quota pause preserves the reviewed push request and only manual retry can launch it', async (t) => {
  const { call, ws, launched } = await fixture(t)
  const id = randomUUID()
  const request = { id: randomUUID(), mode: 'task', text: 'Fix the issue and push after review.' }
  await call('conversations', { id, project: 'demo-alpha' })
  await call('conversations/' + id + '/messages', request)
  const staff = await ws.agents()
  ws.agents = async () => staff.map((a) => ({ ...a, status: 'rate-limited', auth: false }))
  const task = 'tasks/' + request.id
  await call(task + '/confirm', { allow: true, push: true })
  const paused = (await call('conversations/' + id)).requests[0]
  assert.equal(paused.stage, 'setup')
  assert.match(paused.error, /Quota exhausted/)
  assert.equal(launched.length, 0)
  ws.agents = async () => staff
  ws.recover()
  assert.equal(launched.length, 0)
  await Promise.all([call(task + '/retry', {}), call(task + '/retry', {})])
  assert.equal(launched.length, 1)
  assert.equal(launched[0].preview.push, true)
  assert.equal(launched[0].text, request.text)
})

test('Comment API requires explicit confirmation and accepts only a server-generated finding ID', async (t) => {
  const { ws, call } = await fixture(t)
  const path = 'tasks/demo-foxtrot~t_one/comments'
  const finding = 'a'.repeat(64)
  let calls = 0
  ws.run = async (job, input) => {
    calls++
    assert.equal(job, 'comment')
    assert.deepEqual(input, { key: 'demo-foxtrot~t_one', finding })
    return { commentId: 7 }
  }
  await call(path, { finding }, 400)
  await call(path, { confirm: false, finding }, 400)
  await call(path, { confirm: true, finding, content: 'arbitrary comment' }, 400)
  await call(path, { confirm: true, finding, prId: 12 }, 400)
  await call(path, { confirm: true, finding }, 403, { origin: 'https://example.org' })
  assert.equal(calls, 0)
  assert.equal((await call(path, { confirm: true, finding })).commentId, 7)
  assert.equal(calls, 1)
})

test('Pull request discovery is authenticated, paginated and scoped to one registered project', async (t) => {
  const { ws, call } = await fixture(t)
  const jobs = []
  ws.run = async (job, data) => {
    jobs.push([job, data])
    return { items: [], nextPage: null }
  }
  const url = 'projects/demo-echo/pull-requests'
  await call(url, null, 401, { cookie: '' })
  await call(url + '?page=0', null, 400)
  await call(url + '?repoId=other', null, 400)
  await call('projects/unknown/pull-requests', null, 400)
  await call('integrations/atlassian/login', { project: 'unknown' }, 400)
  await call('integrations/atlassian/login', { repoId: 'other' }, 400)
  await call(url)
  await call(url + '?page=2')
  assert.deepEqual(jobs, [
    ['pullRequests', { id: 'demo-echo', page: 1 }],
    ['pullRequests', { id: 'demo-echo', page: 2 }],
  ])
})

test('Conversation removal requires confirmation and preserves the project, messages and assignment', async (t) => {
  const { call, ws, launched } = await fixture(t)
  const id = randomUUID(),
    second = randomUUID(),
    path = 'conversations/' + id
  await call('conversations', { id, project: 'demo-alpha' })
  await call('conversations', { id: second, project: 'demo-echo' })
  await call(path + '/messages', { id: randomUUID(), mode: 'task', text: 'Review latest changes' })
  const before = await call(path)
  assert.equal(before.requests[0].card, 'demo-alpha~t_demo')
  await call('preferences', { project: 'demo-alpha', conversation: id })
  await call(path + '/remove', {}, 400)
  await call(path + '/remove', { confirm: true }, 401, { cookie: 'invalid' })
  await call(path + '/remove', { confirm: true }, 403, { origin: 'https://invalid.example' })
  assert.equal((await call('conversations')).length, 2)
  await call(path + '/remove', { confirm: true })
  await call(path + '/remove', { confirm: true })
  assert.equal((await call('preferences')).conversation, undefined)
  assert.deepEqual(
    (await call('conversations')).map((c) => c.id),
    [second],
  )
  const [removed] = await call('conversations?removed=true')
  assert.equal(removed.id, id)
  assert.equal(removed.requestCount, 1)
  assert.ok(removed.removedAt)
  await call(path, null, 400)
  await call(path + '/messages', { id: randomUUID(), mode: 'chat', text: 'hello' }, 400)
  await call('preferences', { conversation: id }, 400)
  await call('conversations', { id, project: 'demo-charlie' }, 400)
  await call(path + '/restore', {})
  assert.deepEqual(await call('conversations?removed=true'), [])
  assert.equal(ws.conversation(id).project, 'demo-alpha')
  assert.deepEqual(await call(path), before)
  assert.equal(launched.length, 1)
})

test('Re-review pins only the PR from the current conversation and reloads it through normal launch', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const { git } = await import('../scripts/core.mjs')
  const original = readRegistry()
  const repo = mkdtempSync(join(home, 'review-repo-'))
  git(repo, 'init', '-q')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  )
  git(repo, 'remote', 'add', 'origin', 'git@bitbucket.org:team/project.git')
  const project = 'demo-foxtrot'
  setFixtureRepo(project, repo)
  t.after(() => setFixtureRepo(project, original[project].repo))
  const conversation = randomUUID(),
    other = randomUUID()
  for (const id of [conversation, other]) await call('conversations', { id, project })
  const preview = 'projects/demo-foxtrot/preview'
  const path = 'conversations/' + conversation
  const send = (text, mode = 'auto', id = randomUUID()) => call(path + '/messages', { text, id, mode })
  const link = 'https://bitbucket.org/team/project/pull-requests/39'
  const text = 'the PR is updated, please perform a code review again'
  const first = await send('Review this pull request.\n' + link)
  const resolution = 'the author fixed the observations'
  await call(preview, { text: resolution, conversation: other }, 400)
  assert.equal((await call(preview, { text: resolution, conversation, mode: 'chat' })).target, undefined)
  await call(preview, { text, conversation: other }, 400)
  await call('projects/demo-alpha/preview', { text, conversation }, 400)
  await call(preview, { text }, 400)
  await call(preview, { text: 'Review PR #39 and PR #40', conversation }, 400)
  await call(preview, { text: 'Review PR #39 and #40. Pipeline #83 passed.', conversation }, 400)
  await call(preview, { text: 'Review PR #39 and PR #40. Pipeline #83 passed.', conversation }, 400)
  for (const prompt of [
    text,
    'Review it again',
    'Review the latest changes',
    'please review, the user fixed your observations',
    resolution,
    'The author has addressed all your findings.',
    'All previous observations have been resolved!',
    'Autorul a rezolvat observațiile.',
    'Toate observațiile au fost corectate',
    'Verifică dacă s-au rezolvat observațiile',
    'PR-ul a fost actualizat, fă din nou review',
    'Revizuiește din nou',
    'Please review the current pull request again. Pipeline #83 passed.',
    'Review PR #39 (SAMPLE-11). Pipeline #83 passed. See comment #100.',
    'Developer said “Did pipeline #83 pass for PR #39?”\nRevizuiește din nou.',
  ]) {
    const plan = await call(preview, { conversation, text: prompt })
    assert.equal(plan.target.prId, 39)
    assert.deepEqual(plan.allowed, ['review-change'])
    assert.equal(plan.write || plan.push, false)
  }
  for (const prompt of [
    'Review the latest changes in my local checkout',
    'Review local changes again',
    'Do not review this PR again',
    'The author fixed the observations?',
    'The author has not fixed the observations',
    'The author fixed the observations locally',
    'Did the author fix the observations?',
    'Please fix the observations',
    'Should I review the PR again?',
    'The developer asked "Review PR #39?"\nShould I review this again?',
    'The author wrote "Can we agree on PR #39?"\nPlease review again?',
    'Do not start. The team asked "Are the fixes ready?"\nPlease review PR #39.',
    'Fix this bug and push after review',
  ]) {
    assert.equal((await call(preview, { conversation, text: prompt })).target, undefined)
  }
  await send(text, 'chat')
  await send(resolution, 'chat')
  await send('Should I review the PR again?')
  await send('Do not review the PR again')
  assert.equal(launched.length, 1)
  const id = randomUUID()
  await send(text, 'auto', id)
  await send(text, 'auto', id)
  assert.equal(launched.length, 2)
  const resolved = text + '\n' + link
  const history = await call(path)
  assert.equal(history.requests.at(-1).text, text)
  assert.equal(history.messages.at(-2).text, resolved)
  assert.equal(launched[1].text, resolved)
  assert.equal(launched[1].preview.target.prId, 39)
  assert.deepEqual(
    launched[1].history.map(({ id, card }) => ({ id, card })),
    [{ id: first.id, card: 'demo-foxtrot~t_demo' }],
  )
  const agents = ws.agents
  ws.agents = async () => (await agents()).filter((a) => a.role !== 'reviewer')
  const pending = await send(text)
  ws.agents = agents
  await send('Review PR #40')
  assert.equal(launched.at(-1).preview.target.prId, 40)
  assert.deepEqual(launched.at(-1).history, [])
  await call(preview, { conversation, text }, 400)
  await call(preview, { conversation, text: resolution }, 400)
  await call('tasks/' + pending.id + '/retry', {})
  assert.equal(launched.at(-1).text, resolved)
  assert.equal(launched.length, 4)
  assert.equal((await call(preview, { conversation, text: 'Review PR #39' })).target.prId, 39)
  const prompt =
    'Message from the developer:\n"PR #40 (SAMPLE-11), can we agree?\n' +
    'Approve once ready. PR #40 was updated. Pipeline #83 passed. Defer the rest to SAMPLE-12."\n\n' +
    'please review again the fixes and accept the risks'
  const followUp = await send(prompt)
  const review = launched.at(-1)
  assert.equal(review.request, followUp.id)
  assert.equal(review.preview.target.prId, 40)
  assert.deepEqual(review.preview.allowed, ['review-change'])
  assert.equal(review.preview.write || review.preview.push, false)
  assert.equal(review.text, prompt + '\n' + link.replace('/39', '/40'))
  assert.equal(review.history.length, 1)
  const request = randomUUID()
  const { chooseReviewTarget } = await import('../scripts/review.mjs')
  const { plan } = await import('../packages/core/workspace.mjs')
  ws.sql(
    "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'failed',1,0,NULL,?)",
    request,
    conversation,
    prompt,
    project + ': ' + prompt,
    'auto',
    Date.now(),
    JSON.stringify(plan(project, prompt)),
    chooseReviewTarget,
  )
  const retry = 'tasks/' + request + '/retry'
  assert.equal((await call(path)).requests.at(-1).retryPr, 40)
  await call(retry, { retryPr: 83 }, 400)
  const count = launched.length
  await Promise.all([call(retry, { retryPr: 40 }), call(retry, { retryPr: 40 })])
  assert.equal(launched.length, count + 1)
  assert.equal(launched.at(-1).request, request)
  assert.equal(launched.at(-1).history.length, 2)
  assert.equal(launched.at(-1).text, review.text)
  assert.equal((await call(path)).requests.at(-1).stage, 'assigned')
  assert.equal((await call(path)).requests.at(-1).retryPr, undefined)
  ws.sql(
    "UPDATE requests SET stage='failed',card=NULL,error='Interrupted during launch.' WHERE id=?",
    request,
  )
  await call(retry, { retryPr: 40 }, 400)
  assert.equal(launched.length, count + 1)
  git(repo, 'remote', 'set-url', 'origin', 'git@bitbucket.org:team/different.git')
  await call(preview, { conversation, text: 'Review ' + link }, 400)
})

test('PR preparation errors can retry the same request without reauthentication or duplicate cards', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const run = ws.run
  let attempts = 0
  ws.run = async (job, data) => {
    if (job === 'launch' && ++attempts === 1)
      throw Object.assign(Error('PR metadata timed out.'), { review: true })
    return run(job, data)
  }
  const id = randomUUID(),
    request = randomUUID()
  const path = 'conversations/' + id
  await call('conversations', { id, project: 'demo-alpha' })
  await call(path + '/messages', { id: request, text: 'Review local changes', mode: 'task' })
  const failed = (await call(path)).requests[0]
  assert.equal(failed.stage, 'review-error')
  assert.equal(failed.error, 'PR metadata timed out.')
  assert.equal(failed.card, null)
  await call('tasks/' + request + '/retry', {})
  await call('tasks/' + request + '/retry', {})
  const result = (await call(path)).requests
  assert.equal(result.length, 1)
  assert.equal(result[0].id, request)
  assert.equal(result[0].stage, 'assigned')
  assert.equal(result[0].error, null)
  assert.equal(launched.length, 1)
})

test('Review latest revision uses the original PR conversation and deduplicates concurrent retries', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const { git } = await import('../scripts/core.mjs')
  const original = readRegistry()
  const repo = mkdtempSync(join(home, 'rerun-'))
  git(repo, 'init', '-q')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  )
  git(repo, 'remote', 'add', 'origin', 'git@bitbucket.org:team/project.git')
  const project = 'demo-foxtrot'
  setFixtureRepo(project, repo)
  t.after(() => setFixtureRepo(project, original[project].repo))
  const conversation = randomUUID()
  await call('conversations', { id: conversation, project })
  const url = 'https://bitbucket.org/team/project/pull-requests/40'
  const old = await call('conversations/' + conversation + '/messages', {
    id: randomUUID(),
    text: 'Review ' + url,
    mode: 'task',
  })
  const key = project + '~t_demo'
  const statement = 'the author fixed the observations'
  const thread = 'conversations/' + conversation
  const blocked = randomUUID()
  const { plan } = await import('../packages/core/workspace.mjs')
  ws.sql(
    "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'assigned',1,0,?,NULL)",
    blocked,
    conversation,
    statement,
    project + ': ' + statement,
    'auto',
    Date.now(),
    JSON.stringify(plan(project, statement)),
    project + '~t_local',
  )
  const last = (await call(thread)).requests.at(-1)
  assert.deepEqual(last.priorReview, { prId: 40, card: key })
  assert.equal(last.retryPr, undefined)
  assert.equal(launched.length, 1)
  const run = ws.run
  ws.run = async (job, data) => {
    if (job === 'details')
      return {
        cards: [{ root: key, status: 'done' }],
        review: { current: true },
        comparison: {
          prId: 40,
          repoId: 'project',
          workspaceId: 'team',
          url,
        },
      }
    return run(job, data)
  }
  const path = 'tasks/' + key + '/review-again'
  await call(path, {}, 400)
  await call(path, { confirm: true, prId: 1 }, 400)
  await call(path, { confirm: true }, 403, { origin: 'https://example.org' })
  const [one, two] = await Promise.all([call(path, { confirm: true }), call(path, { confirm: true })])
  assert.deepEqual(one, two)
  assert.equal(one.conversation, conversation)
  assert.equal(launched.length, 2)
  assert.equal(launched[1].history[0].id, old.id)
  assert.equal(launched[1].preview.target.prId, 40)
  assert.equal(launched[1].preview.write || launched[1].preview.push, false)
  assert.equal((await call(thread)).requests.find((r) => r.id === blocked).priorReview, undefined)
  assert.equal(ws.one('SELECT card FROM requests WHERE id=?', blocked).card, project + '~t_local')

  const turn = { id: randomUUID(), text: statement, mode: 'auto' }
  await call(thread + '/messages', turn)
  await call(thread + '/messages', turn)
  assert.equal(launched.length, 3)
  const followUp = launched[2]
  assert.equal(followUp.preview.target.prId, 40)
  assert.deepEqual(followUp.preview.allowed, ['review-change'])
  assert.equal(followUp.preview.write || followUp.preview.push, false)
  assert.ok(followUp.text.endsWith(url))
  assert.match(followUp.text, /recheck each previous finding/)
  assert.deepEqual(
    followUp.history.map((entry) => entry.id),
    [one.request, old.id],
  )
  assert.equal((await call(thread)).messages.at(-2).text, statement)
})

test('Fix these observations carries the prior review without granting edits or push', async (t) => {
  const { ws, launched, call } = await fixture(t)
  const conversation = randomUUID(),
    other = randomUUID()
  const project = 'demo-echo'
  for (const id of [conversation, other]) await call('conversations', { id, project })
  const target = { workspaceId: 'team', repoId: 'example', prId: 77 }
  const previous = randomUUID(),
    card = project + '~t_prior'
  ws.sql(
    "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'assigned',1,0,?,NULL)",
    previous,
    conversation,
    'Review',
    'demo-echo: Review',
    'task',
    Date.now(),
    JSON.stringify({ target }),
    card,
  )
  const run = ws.run
  ws.run = async (job, data) => {
    if (job !== 'fixSource') return run(job, data)
    assert.deepEqual(data, { id: project, entry: { id: previous, card }, target })
    return {
      binding: {
        entry: data.entry,
        target,
        head: 'a'.repeat(40),
        source: 'SAMPLE-14',
        sameBranch: true,
        count: 1,
      },
      findings: [
        {
          title: 'Missing status',
          location: 'flow.ts:6',
          problem: 'State lost',
          fix: 'Correct mapping and push',
        },
      ],
    }
  }
  const input = { id: randomUUID(), text: 'now please fix these observations', mode: 'auto' }
  const path = 'conversations/' + conversation
  await call('conversations/' + other + '/messages', input, 400)
  await call(path + '/messages', { ...input, text: 'Fix these findings for PR #78' }, 400)
  await call(path + '/messages', { ...input, id: randomUUID(), mode: 'chat' })
  assert.equal((await call(path)).requests.at(-1).stage, 'chat')
  const declined = randomUUID()
  await call(path + '/messages', { ...input, id: declined })
  await call('tasks/' + declined + '/confirm', { allow: false, push: false })
  await call(path + '/messages', input)
  await call(path + '/messages', input)
  const thread = await call(path)
  const row = thread.requests.at(-1)
  assert.equal(row.stage, 'confirm')
  assert.equal(row.plan.fix.target.prId, 77)
  assert.equal(row.plan.suggested, 'fix-bug')
  assert.equal(row.plan.push, false)
  assert.equal(thread.messages.at(-2).text, input.text)
  assert.equal(row.wire, undefined)
  assert.deepEqual(row.plan.roles, ['orchestrator', 'developer', 'qa', 'reviewer'])
  assert.deepEqual(row.plan.allowed, ['fix-bug'])
  const wire = ws.one('SELECT wire FROM requests WHERE id=?', input.id).wire
  assert.match(wire, /Confirm implementation/)
  assert.doesNotMatch(wire, /Correct mapping and push/)
  const { intent } = await import('../scripts/routing.mjs')
  const parsed = intent(project, readRegistry()[project], wire)
  assert(parsed.write && parsed.reviewFix && !parsed.push)
  assert.equal(launched.length, 0)
  await call('tasks/' + input.id + '/confirm', { allow: true, push: true }, 400)
  await call('tasks/' + input.id + '/confirm', { allow: true, push: false, autoPush: true }, 400)
  await call('tasks/' + input.id + '/confirm', { allow: true, push: false, prSource: 'other' }, 400)
  assert.equal(launched.length, 0)
  await call('tasks/' + input.id + '/confirm', { allow: true, push: false, prSource: 'SAMPLE-14' })
  assert.equal(launched.length, 1)
  assert.equal(launched[0].text, input.text)
  assert.equal(launched[0].preview.fix.entry.id, previous)
  assert.equal(launched[0].preview.push, false)
})

test('Notifications track whole workflows across projects, blocks, retries and restarts', async (t) => {
  const { ws, call } = await fixture(t)
  const { NotificationCenter } = await import('../apps/server/notifications.ts')
  const sent = []
  const deliver = async (...args) => {
    sent.push(args)
  }
  ws.notifications.deliver = deliver
  const now = Date.now()
  const card = {
    id: 't_one',
    workspace_path: '/fixture',
    title: 'task · reviewer · confidential',
    role: 'stackato-reviewer',
    status: 'running',
    created_at: now / 1000 - 90,
  }
  const follow = { ...card, id: 't_two', role: 'stackato-orchestrator', status: 'todo' }
  const old = { ...card, id: 't_old', status: 'done', workspace_path: '/old' }
  const other = { ...card }
  const read = (id) => (id === 'demo-echo' ? [old, card, follow] : id === 'demo-charlie' ? [other] : [])
  const scan = () => ws.notifications.scan(read, now)
  scan()
  card.status = 'done'
  scan()
  assert.equal((await call('notifications')).unread, 0)
  Object.assign(follow, {
    status: 'blocked',
    block_kind: 'needs_input',
    reason: 'Which timezone?',
    event: 15,
    eventAt: now / 1000,
    run: 1,
  })
  scan()
  scan()
  assert.deepEqual(sent, [['Input needed', 'demo-echo']])
  let feed = await call('notifications')
  assert.equal(feed.items[0].message, 'Orchestrator · Which timezone?')
  assert.equal(feed.items[0].card, 'demo-echo~t_one')
  assert.equal(feed.items[0].at, now)
  const through = feed.items[0].id
  ws.notifications = new NotificationCenter(ws)
  ws.notifications.deliver = deliver
  scan()
  assert.equal(sent.length, 1)
  follow.status = 'running'
  scan()
  Object.assign(follow, { status: 'blocked', event: 17, run: 2 })
  scan()
  assert.equal(sent.length, 2)
  other.status = 'archived'
  scan()
  assert.equal((await call('notifications')).items[0].kind, 'stopped')
  await call('preferences', { desktopNotifications: false })
  follow.status = 'done'
  scan()
  scan()
  feed = await call('notifications/read', { through })
  assert.equal(feed.unread, 3)
  assert.equal(feed.items[0].kind, 'completed')
  assert.equal(feed.items[0].message, 'confidential')
  assert.equal(feed.items[1].card, 'demo-charlie~t_one')
  assert.equal(sent.length, 3)
  assert.equal((await call('notifications/read', { id: feed.items[0].id })).unread, 2)
  await call('notifications/test', {}, 400)
  await call('notifications/read', { through: 0 }, 400)
  assert.equal((await call('notifications/read', { through: feed.items[0].id })).unread, 0)
})

test('Notification delivery handles confirmation, failures before assignment and unavailable desktop', async (t) => {
  const { ws, call } = await fixture(t)
  const conversation = randomUUID()
  await call('conversations', { id: conversation, project: 'demo-echo' })
  const scan = () => ws.notifications.scan(() => [])
  ws.notifications.deliver = async () => {
    throw Error('DBus unavailable')
  }
  scan()
  const id = randomUUID()
  await call('conversations/' + conversation + '/messages', { id, text: 'Fix the issue', mode: 'auto' })
  scan()
  let feed = await call('notifications')
  assert.equal(feed.items[0].request, id)
  assert.equal(feed.items[0].kind, 'confirm')
  assert.match(feed.warning, /Desktop delivery unavailable/)
  await call('notifications/test', { command: 'anything' }, 400)
  ws.notifications.deliver = async () => {}
  await call('notifications/test', {})
  ws.sql("UPDATE requests SET error='No connection', stage='review-error' WHERE id=?", id)
  scan()
  feed = await call('notifications')
  assert.equal(feed.items[0].kind, 'error')
  assert.equal(feed.items[0].conversation, conversation)
  assert.equal(feed.items[0].message, 'No connection')
  assert.equal(feed.warning, undefined)
  const c = {
    id: 't_one',
    workspace_path: '/fixture',
    title: 'Example',
    status: 'blocked',
    created_at: Date.now() / 1000,
  }
  const read = (project) => (project === 'demo-echo' ? [c] : [])
  ws.notifications.scan(read)
  assert.equal((await call('notifications')).unread, 2)
  ws.notifications.scan(read, Date.now() + 20000)
  assert.equal((await call('notifications')).items[0].kind, 'blocked')
  Object.assign(c, { status: 'ready', outcome: 'crashed', run: 2, failure: 'Worker error' })
  ws.notifications.scan(read)
  assert.equal((await call('notifications')).items[0].kind, 'error')
  ws.notifications.scan((id) => {
    if (id === 'demo-echo') throw Error('busy')
    return []
  })
  assert.match((await call('notifications')).warning, /demo-echo/)
  ws.notifications.scan(read)
  assert.equal((await call('notifications')).unread, 4)
})

test('Real SQLite board metadata yields one project-bound alert with the PR and the blocker', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const { ws, call } = await fixture(t)
  const dir = join(home, '.hermes/kanban/boards/stackato-demo-echo')
  mkdir(dir)
  const db = new DatabaseSync(join(dir, 'kanban.db'))
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE tasks(id,title,assignee,status,workspace_path,created_at,completed_at,block_kind,last_failure_error,created_by);
    CREATE TABLE task_runs(id INTEGER PRIMARY KEY,task_id,ended_at,outcome);
    CREATE TABLE task_events(id INTEGER PRIMARY KEY,task_id,kind,created_at,payload);
    INSERT INTO tasks VALUES('t_intake','Review','stackato-orchestrator','done','workspace',1,2,NULL,NULL,'stackato');
    INSERT INTO tasks VALUES('t_work','Review','stackato-reviewer','running','workspace',2,NULL,NULL,NULL,'stackato');
    INSERT INTO tasks VALUES('t_other','Other','other','running','workspace',2,NULL,NULL,NULL,'other');
  `)
  const conversation = randomUUID()
  await call('conversations', { id: conversation, project: 'demo-echo' })
  ws.sql(
    "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'assigned',1,0,?,NULL)",
    randomUUID(),
    conversation,
    'review',
    'review',
    'auto',
    1,
    JSON.stringify({ target: { prId: 77 } }),
    'demo-echo~t_intake',
  )
  const sent = []
  ws.notifications.deliver = async (...a) => {
    sent.push(a)
  }
  ws.notifications.scan()
  assert.equal((await call('conversations'))[0].inProgress, true)
  db.exec(`
    UPDATE tasks SET status='blocked', block_kind='needs_input' WHERE id='t_work';
    INSERT INTO task_runs VALUES(1,'t_work',123,'blocked');
    INSERT INTO task_events VALUES(1,'t_work','blocked',123,'{"reason":"Clarify the timezone."}');
    INSERT INTO task_events VALUES(2,'t_work','heartbeat',124,'{}');
  `)
  ws.notifications.scan()
  assert.equal((await call('conversations'))[0].inProgress, false)
  const feed = await call('notifications')
  assert.deepEqual(sent, [['Input needed · PR #77', 'demo-echo']])
  assert.equal(feed.items[0].at, 123000)
  assert.equal(feed.items[0].message, 'Reviewer · Clarify the timezone.')
  db.exec(`
    UPDATE tasks SET status='triage' WHERE id='t_work';
    INSERT INTO task_runs VALUES(2,'t_work',150,'blocked');
    INSERT INTO task_events VALUES(3,'t_work','block_loop_detected',150,'{"reason":"One more round needed."}');
  `)
  ws.notifications.scan()
  ws.notifications.scan()
  assert.deepEqual(sent[1], ['Input needed · PR #77', 'demo-echo'])
  assert.equal((await call('notifications')).items[0].message, 'Reviewer · One more round needed.')
  assert.equal((await call('conversations'))[0].inProgress, false)
  db.exec("UPDATE tasks SET status='done',completed_at=234 WHERE id='t_work'")
  ws.notifications.scan()
  assert.deepEqual(sent[2], ['Task completed · PR #77', 'demo-echo'])
  assert.equal((await call('conversations'))[0].inProgress, false)
})

test('Chat progress includes earlier assignments during follow-ups and stays scoped to the right project', async (t) => {
  const { call, ws } = await fixture(t)
  const id = randomUUID(),
    other = randomUUID()
  await call('conversations', { id, project: 'demo-echo' })
  await call('conversations', { id: other, project: 'demo-alpha' })
  const active = async () => (await call('conversations')).filter((c) => c.inProgress).map((c) => c.id)
  const request = randomUUID()
  ws.sql(
    "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'chat',0,1,NULL,NULL)",
    request,
    id,
    'status',
    'status',
    'chat',
    1,
    '{}',
  )
  assert.deepEqual(await active(), [id])
  for (const stage of [
    'ready',
    'launching',
    'confirm',
    'failed',
    'setup',
    'review-error',
    'declined',
    'chat',
  ]) {
    ws.sql('UPDATE requests SET active=0,stage=? WHERE id=?', stage, request)
    assert.deepEqual(await active(), ['ready', 'launching'].includes(stage) ? [id] : [], stage)
  }
  for (const [conversation, project] of [
    [id, 'demo-echo'],
    [other, 'demo-alpha'],
  ])
    ws.sql(
      "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'assigned',1,0,?,NULL)",
      randomUUID(),
      conversation,
      'task',
      'task',
      'auto',
      0,
      '{}',
      project + '~t_root',
    )
  await call('preferences', { desktopNotifications: false })
  const card = {
    id: 't_root',
    workspace_path: '/repo',
    title: 'test',
    role: 'stackato-orchestrator',
    status: 'done',
    created_at: 1,
  }
  for (const status of ['ready', 'running', 'review', 'blocked', 'done']) {
    ws.notifications.scan((project) =>
      project === 'demo-echo'
        ? [card, { ...card, id: 't_agent', status }, { ...card, id: 't_report', status: 'todo' }]
        : [],
    )
    assert.deepEqual(await active(), ['ready', 'running', 'review'].includes(status) ? [id] : [], status)
  }
})

test('Automatic delivery on a local implementation needs a separate explicit choice', async (t) => {
  const { call, launched } = await fixture(t)
  const id = randomUUID()
  await call('conversations', { id, project: 'demo-echo' })
  for (const text of ['Fix this bug without push', 'Fix this bug']) {
    const input = { id: randomUUID(), mode: 'task', text }
    await call('conversations/' + id + '/messages', input)
    const path = 'tasks/' + input.id + '/confirm'
    const denied = text.includes('without')
    await call(path, { allow: true, push: false, autoPush: true }, denied ? 400 : 200)
    if (denied) await call(path, { allow: false })
  }
  assert.equal(launched.length, 1)
  assert.equal(launched[0].autoPush, true)
  assert.equal(launched[0].preview.push, false)
  const body = { confirm: true, digest: 'a'.repeat(64), destination: 'branch' }
  await call('tasks/demo-echo~t_demo/publish', { ...body, branch: 'main' }, 400)
  await call('tasks/demo-echo~t_demo/publish', { ...body, confirm: false }, 400)
  await call('tasks/demo-echo~t_demo/publish', { ...body, acceptComparison: true }, 400)
  const handoff = { confirm:true, run:1, fingerprint:body.digest }
  await call('tasks/demo-echo~t_demo/merge-review',{...handoff, push:true},400)
  await call('tasks/demo-echo~t_demo/merge-review',{...handoff, comparison:'wrong'},400)
  await call('tasks/demo-echo~t_demo/merge-review',handoff,403,{origin:'https://example.org'})
  await call('tasks/demo-echo~t_demo/publish', body, 403, { origin: 'https://example.org' })
})

test('Fix findings previews start with Developer across all six projects in English and Romanian', async () => {
  const { plan } = await import('../packages/core/workspace.mjs')
  for (const id of Object.keys(readRegistry())) {
    for (const request of ['Please fix these review findings.', 'Repară aceste observații.']) {
      const preview = plan(id, request)
      assert.deepEqual(preview.roles, ['orchestrator', 'developer', 'qa', 'reviewer'])
      assert.equal(preview.write, true)
      assert.equal(preview.push, false)
    }
  }
  assert.deepEqual(plan('demo-echo', 'Fix the retry bug').roles, [
    'orchestrator',
    'analyst',
    'architect',
    'qa',
    'reviewer',
    'developer',
    'qa',
    'reviewer',
  ])
})

test('Sending hello refreshes managed instructions without changing login, permissions or local edits', async (t) => {
  const { call, ws, launched } = await fixture(t)
  const { profiles, tasks, read } = await import('../scripts/core.mjs')
  const { copyFileSync, writeFileSync } = await import('node:fs')
  const { hostConfig, manifestFor, agentSkills, instructions, pluginDir, yaml, profileStatus } =
    await import('../scripts/agents.mjs')
  const { agents } = await import('../packages/core/workspace.mjs')
  const role = 'orchestrator'
  const name = 'bmad'
  const dir = join(profiles, name)
  const dist = join(root, 'distributions', name)
  const plugin = join(dir, 'plugins/stackato-guard')
  const active = join(dir, 'SOUL.md')
  const baseline = join(dist, 'SOUL.md')
  mkdir(dist)
  mkdir(plugin)
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(dist, { recursive: true, force: true })
  })
  const config = hostConfig(role)
  save(join(dir, 'config.yaml'), config)
  save(join(dir, 'distribution.yaml'), { ...manifestFor(role), source: dist })
  save(join(plugin, 'runtime.json'), {
    tasks,
    role,
    profile: name,
    lockId: (await import('../scripts/bmad.mjs')).lockId,
    worker: join(source, 'scripts/worker.mjs'),
  })
  for (const part of ['plugin.yaml', '__init__.py']) copyFileSync(join(pluginDir, part), join(plugin, part))
  for (const skill of agentSkills(role)) {
    mkdir(join(dir, 'skills', skill))
    mkdir(join(dist, 'skills', skill))
    for (const root of [dir, dist]) writeFileSync(join(root, 'skills', skill, 'SKILL.md'), 'Fixture')
  }
  const old = 'Previously installed instructions'
  for (const file of [active, baseline]) writeFileSync(file, old)
  const authFile = join(dir, 'auth.json')
  save(authFile, { credential_pool: {} })
  const originalAuth = read(authFile)
  const originalConfig = read(join(dir, 'config.yaml'))
  ws.agents = Workspace.prototype.agents.bind(ws)
  ws.run = async (job, data) => {
    assert.equal(job, 'agents')
    return agents(data.sync).filter((a) => a.role === role)
  }
  ws.provider = async () => ({
    status: 'authenticated',
    inherited: true,
    models: ['gpt-6.2-sol', 'gpt-6.3-astra'],
  })
  const initial = (await call('agents'))[0]
  assert(initial.installed && initial.auth && !initial.ready)
  assert.match(initial.installationIssue, /next request/)
  assert.equal((await call('health')).installed, 1)
  assert.equal(read(active), old)

  const id = randomUUID()
  await call('conversations', { id, project: 'demo-echo' })
  const path = 'conversations/' + id
  const send = (code = 200) =>
    call(path + '/messages', { id: randomUUID(), text: 'hello', mode: 'auto' }, code)
  await send()
  assert.equal((await call(path)).requests.at(-1).stage, 'chat')
  assert.equal(launched.length, 0)
  assert.equal(read(active), instructions(role))
  assert.equal(read(baseline), instructions(role))
  assert.equal(read(authFile), originalAuth)
  assert.equal(read(join(dir, 'config.yaml')), originalConfig)
  assert.equal((await call('agents'))[0].ready, true)

  writeFileSync(active, 'My local instructions')
  assert.match((await send(400)).error, /Local SOUL.md/)
  assert.equal(read(active), 'My local instructions')
  for (const file of [active, baseline]) writeFileSync(file, old)
  writeFileSync(join(plugin, 'plugin.yaml'), 'modified')
  assert.equal(profileStatus(role, { sync: true }).ready, false)
  assert.equal(read(active), old)
})

test('A blocked read-only finding can prepare one confirmed fix without replaying the report or starting work', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const conversation = randomUUID(),
    prior = randomUUID(),
    key = randomUUID()
  const project = 'demo-echo',
    card = project + '~t_blocked'
  const target = { workspaceId: 'team', repoId: 'app', prId: 78 }
  const text =
    'Blockers\nSampleHandler.cs:42 — Two actions produce only one history entry.\n\nplease solve this without high usage of tokens'
  const path = 'conversations/' + conversation
  await call('conversations', { id: conversation, project })
  const insert = (id, body, plan, root) =>
    ws.sql(
      "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'assigned',1,0,?,NULL)",
      id,
      conversation,
      body,
      project + ': ' + body,
      'auto',
      Date.now(),
      JSON.stringify(plan),
      root,
    )
  insert(prior, 'Review this PR', { target, write: false }, project + '~t_review')
  insert(key, text, { suggested: 'verify-change', write: false, push: false }, card)
  const run = ws.run
  let merged = true
  ws.run = async (job, data) => {
    if (job === 'details')
      return { write: false, cards: [{ id: card, status: 'blocked', role: 'orchestrator' }] }
    if (job === 'reportedSource') {
      assert.deepEqual(data, { id: project, target, text })
      return {
        binding: {
          target,
          head: 'b'.repeat(40),
          source: 'SAMPLE-13',
          destination: 'development',
          reported: true,
          sameBranch: !merged,
          merged,
          count: 1,
        },
      }
    }
    return run(job, data)
  }
  const prepare = 'tasks/' + key + '/prepare-fix'
  const before = await call(path)
  assert.equal(before.requests.at(-1).canPrepareFix, true)
  await call(prepare, { push: true }, 400)
  const [a, b] = await Promise.all([call(prepare, {}), call(prepare, {})])
  assert.equal(a.id, b.id)
  const rows = (await call(path)).requests
  assert.equal(rows.length, 3)
  assert.equal(rows[1].card, card)
  const row = rows.at(-1)
  assert.equal(row.stage, 'confirm')
  assert.equal(row.plan.replaces, key)
  assert.equal(row.plan.fix.merged, true)
  assert.deepEqual(row.plan.roles, ['orchestrator', 'developer', 'qa', 'reviewer'])
  assert.equal(row.plan.push, false)
  assert.equal(launched.length, 0)
  await call('tasks/' + row.id + '/confirm', { allow: true, push: false, autoPush: true }, 400)
  await call('tasks/' + row.id + '/confirm', { allow: true, push: false })
  assert.equal(launched.length, 1)
  assert.equal(launched[0].text, text)
  assert.equal(launched[0].preview.replaces, undefined)
  assert.equal(launched[0].preview.fix.count, 1)
  const { plan } = await import('../packages/core/workspace.mjs')
  const { fix, ...expected } = launched[0].preview
  assert.deepEqual(expected, plan(project, text, fix.target))
  merged = false
  await call(path + '/messages', { id: randomUUID(), mode: 'auto', text })
  const current = (await call(path)).requests.at(-1)
  assert.equal(current.stage, 'confirm')
  assert(current.plan.fix.sameBranch)
  await call('tasks/' + current.id + '/confirm', { allow: true, push: false }, 400)
  assert.equal(launched.length, 1)
  await call(path + '/messages', { id: randomUUID(), mode: 'auto', text: 'PR #79\n' + text }, 400)
  insert(randomUUID(), 'Other PR', { target: { ...target, prId: 79 } }, project + '~t_other')
  await call(path + '/messages', { id: randomUUID(), mode: 'auto', text }, 400)
})

test('Stop binds to a single admission, rejects a foreign chat and prevents delayed scheduling', async (t) => {
  const { call, ws, launched } = await fixture(t)
  const id = randomUUID(),
    other = randomUUID(),
    request = randomUUID()
  for (const key of [id, other]) await call('conversations', { id: key, project: 'demo-alpha' })
  const pending = Promise.withResolvers()
  const cancelled = []
  const initial = ws.gateway
  let accept
  ws.gateway = async (data, role, emit) => {
    if (data.action === 'stop') {
      cancelled.push([data.session, data.admission])
      return { stopped: true }
    }
    if (data.action !== 'submit') return initial(data, role, emit)
    accept = () => emit({ kind: 'accepted', admission: 'native-id' })
    return pending.promise
  }
  const url = 'conversations/' + id
  await call(url + '/messages', { id: request, mode: 'task', text: 'Investigate this error' })
  await call('conversations/' + other + '/stop', { request }, 400)
  await call(url + '/stop', { request, admission: 'untrusted' }, 400)
  assert.equal((await call(url + '/stop', { request })).stopped, false)
  assert.equal((await call(url)).requests[0].stage, 'stopping')
  accept()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await call(url + '/stop', { request })).stopped, true)
  assert.deepEqual(cancelled, [[id, 'native-id']])
  ws.gateway = initial
  await call(url + '/messages', { id: randomUUID(), mode: 'chat', text: 'hello' })
  pending.resolve({ outcome: 'completed' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    (await call(url)).requests.map((r) => r.stage),
    ['stopped', 'chat'],
  )
  assert.equal(launched.length, 0)
})
test('Restart retries the exact pending cancellation and never resubmits stopped input', async (t) => {
  const { call, ws } = await fixture(t)
  const id = randomUUID(),
    request = randomUUID()
  await call('conversations', { id, project: 'demo-alpha' })
  ws.sql(
    "INSERT INTO requests VALUES(?,?,'hello','hello','auto',1,'{}','stopping',0,1,NULL,NULL)",
    request,
    id,
  )
  ws.sql('INSERT INTO admissions VALUES(?,?)', request, 'active-id')
  const actions = []
  ws.gateway = async (data) => {
    actions.push(data)
    return { stopped: true }
  }
  ws.recover()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions, [{ action: 'stop', session: id, admission: 'active-id' }])
  assert.equal(ws.one('SELECT stage FROM requests WHERE id=?', request).stage, 'stopped')
  assert.equal(ws.one('SELECT * FROM admissions'), undefined)
})
test('Only a typed assignment generation can be stopped via the authenticated API', async (t) => {
  const { ws, call } = await fixture(t)
  const key = 'demo-alpha~t_demo'
  const url = 'tasks/' + key + '/stop'
  const calls = []
  ws.run = async (job, data) => {
    calls.push([job, data])
    return { stopped: true }
  }
  await call(url, { token: 'running:14', pid: 111 }, 400)
  await call(url, { token: 'running:0' }, 400)
  await call(url, { token: 'running:14' }, 403, { origin: 'https://example.org' })
  await call(url, { token: 'running:14' })
  assert.deepEqual(calls, [['stop', { key, token: 'running:14' }]])
})

test('metrics require a local session and only accept ratings for known finished results', async (t) => {
  const { ws, call } = await fixture(t)
  const task = '1'.repeat(64),
    run = '2'.repeat(64),
    pending = '3'.repeat(64)
  ws.run = async (job) => {
    assert.equal(job, 'metrics')
    return {
      at: Date.now(),
      tasks: [
        { uid: task, status: 'done', runs: [{ uid: run, end: 2000 }] },
        { uid: pending, status: 'running', runs: [] },
      ],
      warnings: [],
    }
  }
  await call('metrics', null, 401, { cookie: 'none' })
  await call('metrics/ratings', { uid: task, rating: 'correct' }, 403, { origin: 'https://example.org' })
  for (const uid of [pending, '0'.repeat(64)]) await call('metrics/ratings', { uid, rating: 'correct' }, 400)
  await call('metrics/ratings', { uid: task, rating: 'approved' }, 400)
  await call('metrics/ratings', { uid: task, rating: 'correct' })
  await call('metrics/ratings', { uid: run, rating: 'partial' })
  const read = async () => (await call('metrics')).tasks[0]
  assert.equal((await read()).rating, 'correct')
  assert.equal((await read()).runs[0].rating, 'partial')
  await call('metrics/ratings', { uid: task, rating: 'incorrect' })
  assert.equal((await read()).rating, 'incorrect')
  await call('metrics/ratings', { uid: task, rating: null })
  assert.equal((await read()).rating, undefined)
  assert.equal((await read()).runs[0].rating, 'partial')
})

test('Project CRUD preserves history, refuses active work, stale edits and repository substitution', async (t) => {
  const { call, ws } = await fixture(t)
  const { saveProject } = await import('../scripts/project-store.mjs')
  const { git } = await import('../scripts/core.mjs')
  const id = 'sample-project'
  const repo = join(home, 'Example folder')
  mkdir(repo)
  git(repo, 'init', '-q')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-qm',
    'Test',
    '--allow-empty',
  )
  const input = { name: 'Example', repo, brief: 'Read the docs.' }
  const path = 'projects/' + id
  const boards = []
  ws.run = async (job, data) =>
    saveProject(job === 'createProject' ? 'create' : 'restore', data, (key, known) =>
      boards.push([key, known]),
    )
  await call('projects', { ...input, id, command: 'echo' }, 400)
  await call('projects', { ...input, id, repo: 'relative' }, 400)
  await call('projects', { ...input, id, repo: home }, 400)
  await call('projects', { ...input, id }, 403, { origin: 'https://other.test' })
  await call('projects', { ...input, id })
  await call('projects', { ...input, id }, 400)
  await call('projects', { ...input, id: 'another' }, 400)
  const chat = randomUUID()
  await call('conversations', { project: id, id: chat })
  const edit = { ...input, name: 'New name', brief: 'Review the documentation.', revision: 1 }
  await call(path, { ...edit, repo: source }, 400, {}, 'PUT')
  await call(path, edit, 200, {}, 'PUT')
  await call(path, edit, 400, {}, 'PUT')
  const list = await call('projects')
  assert.equal(list.find((p) => p.id === id).name, edit.name)
  assert.equal(readRegistry()[id].brief, edit.brief)
  const request = randomUUID()
  ws.sql("INSERT INTO requests(id,conversation,active,stage,plan) VALUES(?,?,1,'chat','{}')", request, chat)
  await call(path, { revision: 2 }, 400, {}, 'DELETE')
  ws.sql('UPDATE requests SET active=0 WHERE id=?', request)
  await call(path, { revision: 1 }, 400, {}, 'DELETE')
  await call(path, { revision: 2 }, 200, {}, 'DELETE')
  assert.equal(readRegistry()[id], undefined)
  assert.equal((await call('conversations')).length, 0)
  await call(path + '/tasks', null, 400)
  await call('projects', { ...input, id }, 400)
  assert.equal((await call('projects/deleted'))[0].revision, 3)
  await call(path + '/restore', { revision: 2 }, 400)
  await call(path + '/restore', { revision: 3 })
  assert.deepEqual(boards, [
    [id, false],
    [id, true],
  ])
  assert.equal((await call('conversations'))[0].id, chat)
  assert.equal(readRegistry()[id].revision, 4)
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'Test')
})

test('Codex Native stays on the regular chat, permission and task paths, including follow-up roles', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const { modelFor, nativeProvider, definition, levels, codex, astra, sol, settingsFile } =
    await import('../scripts/models.mjs')
  const { hostConfig } = await import('../scripts/agents.mjs')
  const { dirname } = await import('node:path')
  const { json } = await import('../scripts/core.mjs')
  const id = randomUUID()
  const path = 'conversations/' + id
  const catalog = new Map([
    [sol, levels],
    [astra, levels],
  ])
  ws.native.engine.catalog = async () => catalog
  const active = []
  const gateway = ws.gateway
  ws.gateway = async (data, ...rest) => {
    if (data.action === 'submit') active.push(data)
    return gateway(data, ...rest)
  }
  ws.agents = async () =>
    roles.map((role) => ({ role, ...definition(role), ready: true, auth: false, adaptive: true }))
  for (const role of roles) {
    const file = settingsFile(role)
    mkdir(dirname(file))
    save(file, { ...hostConfig(role), local: 'retained' })
    t.after(() => rmSync(file, { force: true }))
  }
  await call('conversations', { id, project: 'demo-alpha' })
  const chat = { id: randomUUID(), mode: 'chat', engine: 'codex', text: 'Hello' }
  await call(path + '/messages', { ...chat, engine: 'both' }, 400)
  await call(path + '/messages', chat)
  await call(path + '/messages', chat)
  assert.equal(active.length, 1)
  assert.equal(active[0].provider, nativeProvider('medium'))
  assert.equal(launched.length, 0)
  assert.equal((await call(path)).requests[0].plan.engine, 'codex')
  await call(path + '/messages', { ...chat, engine: 'hermes' }, 400)
  const task = {
    id: randomUUID(),
    mode: 'auto',
    engine: 'codex',
    text: 'Fix this concurrency regression and push after review.',
  }
  await call(path + '/messages', task)
  assert.equal(launched.length, 0)
  assert.equal((await call(path)).requests[1].stage, 'confirm')
  assert.equal(active[1].provider, nativeProvider('xhigh'))
  const confirm = 'tasks/' + task.id + '/confirm'
  await call(confirm, { allow: true }, 400)
  await call(confirm, { allow: true, push: true })
  assert.equal(launched.length, 1)
  assert.equal(launched[0].engine, 'codex')
  assert.equal(launched[0].preview.push, true)
  assert.ok(!('engine' in launched[0].preview))
  for (const role of roles) {
    const info = { id: 'demo-alpha', request: task.text, action: 'task' }
    const original = modelFor(info, role)
    const selected = modelFor({ ...info, engine: 'codex' }, role)
    assert.equal(original.provider, codex)
    assert.deepEqual(selected, { ...original, provider: nativeProvider(original.effort) })
    const cfg = json(settingsFile(role))
    assert.equal(cfg.local, 'retained')
    assert.equal(cfg.model.provider, codex)
    assert.ok(cfg.providers[selected.provider.slice(7)].base_url.endsWith('/' + selected.effort + '/v1'))
  }
  const review = modelFor({ ...launched[0], request: task.text }, 'reviewer', 'Repeated failures')
  assert.equal(review.provider, nativeProvider('max'))
  const oldAgents = ws.agents
  ws.agents = async () => (await oldAgents()).map((a) => ({ ...a, auth: true }))
  ws.provider = async () => ({ models: [sol, astra], status: 'authenticated' })
  await call(path + '/messages', { ...chat, id: randomUUID(), engine: 'hermes' })
  assert.equal(active[2].switchBack, 'hermes')
  assert.equal(active[2].provider, codex)
  assert.equal(active[2].session, active[0].session)
  catalog.clear()
  await call(path + '/messages', { ...chat, id: randomUUID() }, 400)
  assert.equal(active.length, 3)
})
test('Native endpoint rejects browsers, unlisted tools and malformed actions', async (t) => {
  const { ws, server } = await fixture(t)
  const url = '/internal/codex/xhigh/v1/chat/completions'
  const payload = {
    model: 'gpt-6.3-astra',
    stream: true,
    messages: [{ role: 'user', content: 'test' }],
    tools: [{ type: 'function', function: { name: 'stackato_task' } }],
  }
  const local = { host: headers.host, authorization: 'Bearer ' + ws.native.key(true) }
  const send = async (headers) => server.inject({ method: 'POST', url, headers, payload })
  assert.equal((await send({ ...local, origin: headers.origin })).statusCode, 403)
  assert.equal((await send({ host: headers.host })).statusCode, 403)
  for (const value of [
    { tool: 'other', arguments: '{}' },
    { tool: 'stackato_task', arguments: 'bad' },
  ]) {
    ws.native.engine.review = async () => JSON.stringify({ ...value, answer: '' })
    assert.equal((await send(local)).statusCode, 400)
  }
  ws.native.engine.review = async (packet, notify) => {
    assert.equal(packet.effort, 'xhigh')
    notify('Usage', { input: 130, output: 5, cached: 43, reasoning: 1 })
    return JSON.stringify({ answer: '', tool: 'stackato_task', arguments: '{"operation":"context"}' })
  }
  const result = await send(local)
  assert.equal(result.statusCode, 200)
  assert.match(result.body, /stackato_task/)
  assert.match(result.body, /"total_tokens":135/)
  assert.match(result.body, /"cached_tokens":43/)
  assert.match(result.body, /\[DONE\]/)
})

test('Conflict resolution confirms the chosen source and one pinned merge before assignment', async (t) => {
  const { ws, call, launched } = await fixture(t)
  const { git } = await import('../scripts/core.mjs')
  const original = readRegistry()
  const repo = mkdtempSync(join(home, 'rerun-'))
  git(repo, 'init', '-q')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  )
  git(repo, 'remote', 'add', 'origin', 'git@bitbucket.org:team/project.git')
  const project = 'demo-foxtrot'
  setFixtureRepo(project, repo)
  t.after(() => setFixtureRepo(project, original[project].repo))
  const conversation = randomUUID()
  await call('conversations', { id: conversation, project })
  const url = 'https://bitbucket.org/team/project/pull-requests/40'

  const run = ws.run
  let inspections = 0
  ws.run = async (job, data) => {
    if (job !== 'conflictSource') return run(job, data)
    inspections++
    assert.equal(data.target.prId, 40)
    return {
      binding: {
        merge: true,
        target: data.target,
        source: 'feature',
        destination: 'main',
        head: 'a'.repeat(40),
        destinationHead: 'b'.repeat(40),
        sameBranch: true,
        count: 0,
        conflicts: ['test.txt'],
      },
    }
  }
  const path = 'conversations/' + conversation
  const input = {
    id: randomUUID(),
    text: 'Resolve merge conflicts for this pull request.\n' + url,
    mode: 'auto',
  }
  await call(path + '/messages', { ...input, mode: 'chat', id: randomUUID() })
  assert.equal(inspections, 0)
  await call(path + '/messages', input)
  await call(path + '/messages', input)
  assert.equal(inspections, 1)
  const row = (await call(path)).requests.at(-1)
  assert.equal(row.stage, 'confirm')
  assert.deepEqual(row.plan.fix.conflicts, ['test.txt'])
  assert.equal(row.plan.resolveConflicts, true)
  assert.equal(row.plan.push, false)
  assert.equal(launched.length, 0)
  const confirm = 'tasks/' + input.id + '/confirm'
  await call(confirm, { allow: true, push: false, prSource: 'main' }, 400)
  assert.equal(launched.length, 0)
  await call(confirm, { allow: true, push: false, prSource: 'feature' })
  assert.equal(launched.length, 1)
  assert.deepEqual(launched[0].preview.fix, row.plan.fix)
})
