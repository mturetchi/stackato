import './sample-home.mjs'
// Exercise the browser's SSE, refresh and consent paths without launching a real assignment.
import { chromium } from 'playwright'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { app } from '../apps/server/index.ts'
import { Workspace } from '../apps/server/service.ts'
import { ticket } from '../scripts/ui.mjs'
import { codex, astra, sol, definition } from '../scripts/models.mjs'
import { roles } from '../scripts/core.mjs'

const dir = mkdtempSync(join(tmpdir(), 'stackato-ui-browser-'))
const ws = new Workspace(dir)
const history = []
const launches = []
const staff = roles.map((role) => ({
  role,
  ready: true,
  auth: true,
  skills: [],
  adaptive: true,
  ...definition(role),
}))
ws.agents = async () => staff
const choices = []
ws.gateway = async ({ action, id, text, provider, model, reasoning }, role, emit) => {
  if (action === 'provider')
    return { status: 'authenticated', provider: codex, inherited: true, models: [sol, astra] }
  if (action === 'create') return { session: id }
  if (action === 'health') return { version: 'fixture' }
  if (action === 'history') return { messages: history }
  assert.equal(action, 'submit')
  choices.push([provider, model, reasoning])
  history.push({ role: 'user', text, at: Date.now() })
  await wait(300)
  emit({ kind: 'delta', text: 'Streaming fixture' })
  await wait(800)
  history.push({ role: 'assistant', text: 'Finished preview', at: Date.now() })
  return { outcome: 'completed' }
}
ws.run = async (job, data) => {
  if (job === 'pullRequests') {
    assert.equal(data.id, 'demo-alpha')
    const id = data.page === 1 ? 39 : 40
    return {
      items: [
        {
          id,
          title: 'Check timing ' + id,
          author: 'QA fixture',
          created: Date.now(),
          source: 'fix',
          destination: 'main',
          url: 'https://bitbucket.org/team/project/pull-requests/' + id,
        },
      ],
      nextPage: id === 39 ? 2 : null,
    }
  }
  if (job === 'launch') {
    launches.push(data)
    return { card: 't_browser' }
  }
  assert.equal(job, 'details')
  return {
    workflow: 'fix-bug',
    cards: [],
    results: {},
    files: [],
    required: [],
    commits: [],
    checkpoints: [],
  }
}
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const { port } = probe.address()
await new Promise((resolve) => probe.close(resolve))
const api = app(ws, port)
await api.listen({ port, host: '127.0.0.1' })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 800 } })
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  const reviewTasks = '**/api/projects/demo-alpha/tasks'
  const reviewCard = {
    id: 'demo-alpha~t_review',
    title: 'Synthetic review',
    card: 't_review',
    stopToken: 'running:14',
    role: 'reviewer',
    status: 'running',
    model: astra,
    effort: 'xhigh',
  }
  const integration = '**/api/integrations/atlassian'
  await page.route(integration, (route) => route.fulfill({ json: { state: 'connected' } }))
  await page.route(reviewTasks, (route) => route.fulfill({ json: [reviewCard] }))
  await page.goto(ticket().replace(':41768', ':' + port))
  await page.getByText('Hermes connected').waitFor()
  const team = page.locator('.agentlist')
  const amelia = team.getByRole('button', { name: /Amelia/ })
  await amelia.getByText('Code Review · Read-only', { exact: true }).waitFor()
  assert.equal(await team.getByRole('button').count(), 7)
  assert.match(await page.locator('.railbody .group').first().innerText(), /team\s*7/i)
  assert.equal(await amelia.locator('.agent-status').innerText(), 'Running')
  assert.match(await amelia.innerText(), /gpt-6.3-astra · xhigh/)
  await page.locator('.activity').screenshot({ path: '/tmp/stackato-amelia-review.png' })
  const stops = []
  await page.route('**/api/tasks/demo-alpha~t_review/stop', (route) => {
    stops.push(route.request().postDataJSON())
    return route.fulfill({ json: { stopped: true } })
  })
  const stopReview = page.getByRole('button', { name: 'Stop Code Review', exact: true })
  await stopReview.click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(stops.length, 0)
  await stopReview.click()
  await page.getByRole('button', { name: 'Stop assignment' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(stops, [{ token: 'running:14' }])
  await amelia.click()
  const modes = page.getByRole('group', { name: 'Amelia mode' })
  await modes.getByRole('button', { name: 'Code Review', pressed: true }).waitFor()
  await modes.getByRole('button', { name: 'Development' }).click()
  await modes.getByRole('button', { name: 'Development', pressed: true }).waitFor()
  // A fresh page isolates the Settings provider cache from the OAuth tests below.
  await page.unroute(reviewTasks)
  await page.unroute(integration)
  await page.reload()
  await page.getByText('Hermes connected').waitFor()
  const input = page.getByLabel('Request', { exact: true })
  assert.equal(await page.getByText('Select PR', { exact: true }).count(), 0)
  await page.getByRole('button', { name: /Investigate a bug/ }).click()
  assert.equal(await page.getByRole('dialog').count(), 0)
  await input.clear()
  await page.getByRole('button', { name: /Review code/ }).click()
  await page.getByText('Check timing 39', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Load more' }).click()
  await page.locator('.pr-item').nth(1).waitFor()
  await page.locator('.modal').screenshot({ path: '/tmp/stackato-pr-picker.png' })
  await page.getByLabel('Search pull requests').fill('#40')
  await page.getByRole('button', { name: /Check timing 40/ }).click()
  assert.match(await input.inputValue(), /Review this pull request/)
  assert.equal(launches.length + history.length, 0)
  const projectButton = (name) => page.locator('.sidebar').getByRole('button', { name, exact: true })
  await projectButton('Echo Sample').click()
  assert.equal(await page.getByLabel('Remove pull request').count(), 0)
  await page.route('**/api/projects/demo-echo/quality', (route) =>
    route.fulfill({
      json: {
        pilots: 2,
        approved: 2,
        firstPass: 1,
        meanSeconds: 360,
        rounds: 3,
        fixed: 1,
        reworkFixes: 1,
        regressions: 1,
        missed: 0,
        disputed: 0,
        total: 1,
        corrections: 1,
        reopened: 0,
        tokens: 9000,
        perFix: 9000,
        missing: 0,
        roles: [],
        legacyRuns: 0,
        unavailable: 0,
      },
    }),
  )
  await projectButton('Agents').click()
  await page.getByText('Echo Sample · Engineering quality').waitFor()
  await page.getByText('50%', { exact: true }).waitFor()
  await projectButton('Chat').click()
  let access = false
  let attempts = 0
  await page.route('**/api/projects/demo-echo/pull-requests*', (route) =>
    route.fulfill(
      access
        ? { json: { items: [], nextPage: null } }
        : { status: 400, json: { error: 'Missing repository access' } },
    ),
  )
  const challenge = 'https://auth.atlassian.com/authorize?fixture=1'
  await page
    .context()
    .route(challenge, (route) => route.fulfill({ contentType: 'text/html', body: 'Consent fixture' }))
  await page.route('**/api/integrations/atlassian/login', (route) => {
    assert.deepEqual(route.request().postDataJSON(), { project: 'demo-echo' })
    return route.fulfill({ json: { state: 'waiting', authorize: challenge } })
  })
  await page.route('**/api/integrations/atlassian', (route) => {
    if (++attempts === 1)
      return route.fulfill({
        json: {
          state: 'error',
          error: 'Signed in. Bitbucket returned 404. Your previous connection is unchanged.',
        },
      })
    access = true
    return route.fulfill({ json: { state: 'connected' } })
  })
  await page.getByRole('button', { name: /Review code/ }).click()
  await page.getByText('Missing repository access').waitFor()
  const tabOpened = page.context().waitForEvent('page', { timeout: 7000 })
  const initialUrl = page.url()
  await page.getByText('Sign in to Atlassian', { exact: true }).click()
  const consent = await tabOpened
  await consent.getByText('Consent fixture').waitFor({ timeout: 5000 })
  assert.equal(consent.url(), challenge)
  assert.equal(await consent.evaluate(() => window.opener === null), true)
  assert.equal(page.url(), initialUrl)
  await consent.close()
  await page.getByText(/Signed in. Bitbucket returned 404/).waitFor()
  assert.equal(await page.getByText('Missing repository access').count(), 0)
  const secondTab = page.context().waitForEvent('page', { timeout: 7000 })
  await page.getByText('Sign in to Atlassian', { exact: true }).click()
  const retryConsent = await secondTab
  await retryConsent.getByText('Consent fixture').waitFor({ timeout: 5000 })
  await retryConsent.close()
  await page.bringToFront()
  await page.getByText('No open pull requests in this repository.').waitFor()
  await page.getByText('Review local changes', { exact: true }).click()
  assert.match(await input.inputValue(), /Review the latest changes/)
  await projectButton('AlphaSample').click()
  const previewConflict = async (route) => {
    const { text } = route.request().postDataJSON()
    if (!text.startsWith('Resolve merge conflicts')) return route.continue()
    const prId = Number(text.split('/').at(-1))
    return route.fulfill({
      json: {
        resolveConflicts: true,
        conflictTarget: { prId },
        write: true,
        push: false,
        suggested: 'build',
      },
    })
  }
  await page.route('**/api/projects/*/preview', previewConflict)
  await page.getByRole('button', { name: /Resolve merge conflicts/ }).click()
  await page.getByText('Choose a PR to check for conflicts.', { exact: false }).waitFor()
  assert.equal(await page.getByText('Review local changes', { exact: true }).count(), 0)
  await page.getByRole('button', { name: /Check timing 39/ }).click()
  assert.equal(await input.inputValue(), 'Resolve merge conflicts for this pull request.')
  await page.getByText('Confirm before edits').waitFor()
  await page.getByText('Resolve merge conflicts · PR #39', { exact: false }).waitFor()
  await page.getByTitle('Change pull request').click()
  await page.getByRole('button', { name: 'Load more' }).click()
  await page.getByRole('button', { name: /Check timing 40/ }).click()
  await page.getByText('Resolve merge conflicts · PR #40', { exact: false }).waitFor()
  await page.getByLabel('Remove pull request').click()
  assert.equal(await input.inputValue(), '')
  assert.equal(launches.length, 0)
  await page.unroute('**/api/projects/*/preview', previewConflict)
  await input.fill('Verifică logica.')
  await page.getByRole('button', { name: /Review code/ }).click()
  await page.getByRole('button', { name: /Check timing 39/ }).click()
  assert.equal(await input.inputValue(), 'Verifică logica.')
  await page.getByText('Read-only review').waitFor()
  await page.getByLabel('Remove pull request').click()
  assert.equal(await input.inputValue(), 'Verifică logica.')
  await page.getByRole('button', { name: /Review code/ }).click()
  await page.getByRole('button', { name: /Check timing 39/ }).click()
  const engine = page.getByLabel('Execution engine')
  assert.equal(await engine.inputValue(), 'hermes')
  await engine.selectOption('codex')
  const sent = []
  const engines = []
  const intercept = async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    if (route.request().url().endsWith('/messages')) {
      engines.push(route.request().postDataJSON().engine)
      sent.push(route.request().postDataJSON().text)
      return route.fulfill({ status: 400, json: { error: 'Stopped before submission' } })
    }
    return route.fulfill({ json: {} })
  }
  await page.route('**/api/conversations', intercept)
  await page.route('**/api/conversations/*/messages', intercept)
  await page.route('**/api/projects/*/preview', intercept)
  await input.press('Enter')
  await page.getByText('Stopped before submission').waitFor()
  assert.deepEqual(engines, ['codex'])
  assert.ok(!page.url().includes('benchmark'))
  await engine.selectOption('hermes')
  assert.deepEqual(sent, ['Verifică logica.\nhttps://bitbucket.org/team/project/pull-requests/39'])
  await page.unrouteAll()
  ws.notifications.deliver = async () => {}
  ws.notifications.scan(() => [])
  await page.getByText('New request', { exact: true }).click()
  await input.fill('Repară eroarea de concurență și fă push după review.')
  await input.press('Enter')
  await page.getByText('Streaming fixture', { exact: false }).waitFor()
  const spinner = page.locator('.sidebar .chat-spinner')
  await spinner.waitFor()
  assert.equal(await spinner.evaluate((el) => getComputedStyle(el).animationName), 'spin')
  await page.reload()
  await page.getByText('Finished preview').waitFor()
  await spinner.waitFor({ state: 'detached' })
  ws.notifications.scan(() => [])
  await page.getByText('New request', { exact: true }).click()
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await page.locator('.notification-item').getByText('Confirmation needed').click()
  const confirm = page.getByRole('button', { name: 'Confirm implementation' })
  await confirm.waitFor()
  assert.equal(await confirm.isDisabled(), true)
  assert.equal(launches.length, 0)
  await page.getByText(/Allow push to origin/).click()
  await confirm.click()
  await page.getByText('View assignment').waitFor()
  await page.reload()
  await page.getByText('View assignment').waitFor()
  assert.equal(launches.length, 1)
  assert.equal(launches[0].preview.push, true)
  await page.getByLabel('Routing mode').selectOption('chat')
  await input.fill('Explain this result.')
  await input.press('Enter')
  await page.getByText('Finished preview').nth(1).waitFor()
  assert.deepEqual(choices, [
    [codex, astra, 'xhigh'],
    [codex, sol, 'medium'],
  ])
  assert.ok(!('chatModel' in launches[0].preview))
  assert.equal(history.length, 4)
  const turns = page.locator('.chat-turn')
  assert.equal(await turns.count(), 2)
  assert.equal(await turns.first().locator('.preview').count(), 1)
  assert.equal(await turns.last().locator('.preview').count(), 0)
  assert.equal(launches.length, 1)
  const saved = ws.one('SELECT id FROM conversations')
  const followUp = 'the PR is updated, please perform a code review again'
  await page.getByLabel('Routing mode').selectOption('auto')
  await input.fill(followUp)
  await page.getByRole('button', { name: 'Choose PR', exact: true }).click()
  await page.getByRole('button', { name: /Check timing 39/ }).click()
  assert.equal(await input.inputValue(), followUp)
  await page.getByLabel('Remove pull request').click()
  await input.clear()
  const observations = 'please review, the user fixed your observations'
  await page.route('**/api/projects/demo-alpha/preview', (route) => {
    assert.deepEqual(route.request().postDataJSON(), {
      text: observations,
      conversation: saved.id,
      mode: 'auto',
    })
    return route.fulfill({ json: { suggested: 'review-change', target: { prId: 39 }, write: false } })
  })
  await input.fill(observations)
  await page.getByText(/Atlassian MCP · PR #39 · Latest revision/).waitFor()
  await page.unrouteAll()
  assert.equal(launches.length, 1)
  for (let i = 0; i < 7; i++) {
    const id = crypto.randomUUID()
    ws.sql(
      'INSERT INTO conversations VALUES(?,?,?,?,?)',
      id,
      id,
      i === 6 ? 'demo-echo' : 'demo-alpha',
      'Saved conversation ' + i,
      Date.now() - 60000 * (i + 1),
    )
  }
  const intake = { id: 't_browser', status: 'done', title: 'test', created_at: 1, workspace_path: '/test' }
  const specialist = { ...intake, id: 't_specialist', status: 'running' }
  const scan = () =>
    ws.notifications.scan((project) => (project === 'demo-alpha' ? [intake, specialist] : []))
  scan()
  await page.reload()
  const chatRows = page.locator('.sidebar .conversation-link')
  await chatRows.nth(6).waitFor()
  assert.equal(await chatRows.count(), 7)
  await chatRows.first().locator('.chat-spinner').waitFor()
  assert.equal(await spinner.count(), 1)
  await page.locator('.sidebar .remove-chat').first().click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await chatRows.count(), 7)
  await page.getByRole('button', { name: 'All conversations' }).click()
  const library = page.getByRole('dialog', { name: 'Conversation history' })
  assert.equal(await library.locator('.conversation-link').count(), 8)
  await library.locator('.chat-spinner').waitFor()
  specialist.status = 'blocked'
  scan()
  await library.locator('.chat-spinner').waitFor({ state: 'detached' })
  assert.equal(await spinner.count(), 0)
  await library.getByLabel('Filter by project').selectOption('demo-echo')
  assert.equal(await library.locator('.conversation-link').count(), 1)
  await library.getByLabel('Filter by project').selectOption('')
  await library.getByLabel('Search conversations').fill('Explain this result')
  assert.equal(await library.locator('.conversation-link').count(), 1)
  await library.locator('.remove-chat').click()
  await page.getByRole('button', { name: 'Remove conversation', exact: true }).click()
  await library.getByText('No matching conversations.').waitFor()
  await page.reload()
  await page.getByText('What can I help with?').waitFor()
  assert.equal(ws.one('SELECT count(*) AS n FROM requests WHERE conversation=?', saved.id).n, 2)
  await page.keyboard.press('Control+k')
  await library.getByRole('button', { name: 'Removed', exact: true }).click()
  await library.getByRole('button', { name: 'Restore', exact: true }).click()
  await library.getByText('Conversation restored to its project.').waitFor()
  await library.getByRole('button', { name: 'All conversations' }).click()
  await library.screenshot({ path: '/tmp/stackato-history-fixture.png' })
  const originalReply = history.at(-1).text
  history.at(-1).text = 'A longer paragraph in this conversation.\n\n'.repeat(36) + originalReply
  const transcript = page.locator('.transcript')
  const expectLatest = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.transcript')
      return (
        el && el.scrollHeight > el.clientHeight + 150 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2
      )
    })
  await library.locator('.conversation-link').first().click()
  await page.locator('.message.user').first().waitFor()
  assert.equal(await page.locator('.message').count(), 4)
  await expectLatest()
  await page.getByRole('button', { name: 'Messages', exact: true }).click()
  assert.equal(await transcript.evaluate((el) => el.scrollTop), 0)
  await page.getByRole('button', { name: 'Latest', exact: true }).click()
  await expectLatest()
  await page.reload()
  await expectLatest()
  await transcript.evaluate((el) => {
    el.scrollTop = 100
  })
  await page.getByRole('button', { name: 'Latest', exact: true }).waitFor()
  await page.setViewportSize({ width: 1366, height: 650 })
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  assert.equal(await transcript.evaluate((el) => el.scrollTop), 100)
  await chatRows.first().click()
  await expectLatest()
  await chatRows.nth(1).click()
  await page.locator('.sidebar .conversation-row.selected').getByText('Saved conversation 0').waitFor()
  await chatRows.first().click()
  await expectLatest()
  await page.setViewportSize({ width: 1366, height: 800 })
  history.at(-1).text = originalReply
  console.log(
    'Opening from history, reloading, reading older messages and reopening from the sidebar passed.',
  )
  await page.locator('.sidebar').screenshot({ path: '/tmp/stackato-chats-fixture.png' })
  assert.equal(launches.length, 1)
  console.log('History, filtering, removal, reload and transcript restoration passed.')
  const started = Date.now() - 1200000
  let live = true
  let count = 1234
  const posted = []
  let moved = true
  let interrupted = true
  const at = Date.UTC(2026, 11, 22, 14, 38)
  ws.run = async (job, data) => {
    if (job === 'commentStatus')
      return moved
        ? {
            current: false,
            message: 'PR #1 moved from 12345678 to abcd2222. Review the latest revision before posting.',
            canRefresh: true,
          }
        : { current: true, message: '', canRefresh: false }
    if (job === 'comment') {
      if (data.finding.startsWith('b') && interrupted) {
        interrupted = false
        throw Error('Remote verification interrupted.')
      }
      posted.push(data.finding)
      return { commentId: 100 }
    }
    assert.equal(job, 'details')
    return {
      workflow: 'review-change',
      cards: [
        {
          id: data.key,
          card: 't_browser',
          role: 'reviewer',
          created: at - 18000,
          model: astra,
          effort: 'xhigh',
          started: live ? started : at - 10000,
          ended: live ? undefined : at,
          status: live ? 'running' : 'done',
        },
      ],
      models: [
        {
          role: 'reviewer',
          model: astra,
          effort: 'xhigh',
          card: 't_browser',
          run: 1,
          at: new Date(live ? started : at - 10000).toISOString(),
          ended: live ? undefined : at,
          duration: 10,
          tokens: count,
          inputTokens: 1200,
          outputTokens: count - 1200,
          tools: 15,
          calls: 7,
          compactions: 1,
          cacheRead: 3100,
          cacheWrite: 0,
          reasoningTokens: 14,
          heartbeat: Date.now() - 2000,
          events: [
            {
              at: started + 200000,
              kind: 'progress',
              text: 'Confirmed the timing regression in the search index.',
            },
            { at: started + 480000, kind: 'check', text: 'Diagnostics passed · 10 tests selected' },
            { at: started + 600000, kind: 'tool', text: 'Workspace command completed', count: 4 },
          ],
        },
      ],
      head: '12345678',
      previousReview: { revision: 'abcd1111', files: 28, titles: ['Old check', 'Old guard'] },
      results: {},
      files: ['path.md'],
      required: [],
      commits: [],
      checkpoints: [{ at: new Date(at).toISOString(), role: 'reviewer', note: 'Fixture note' }],
      comparison: {
        url: 'https://bitbucket.org/fixture/test/pull-requests/1',
        prId: 1,
        files: 719,
        discussion: { available: true, count: 3, threads: [{ id: 123, resolved: false }] },
        excluded: ['.env'],
        source: 'example',
        destination: 'main',
      },
      review: live
        ? undefined
        : {
            at,
            reported: at + 1000,
            verdict: 'changes-required',
            current: true,
            discussion: [{ threadId: 123, status: 'open', evidence: 'Reproduced after the reply.' }],
            reassessment: [
              {
                title: 'Old check',
                status: 'fixed',
                evidence: 'The updated check now fails on the old input.',
              },
              { title: 'Old guard', status: 'open', evidence: 'The guard still skips empty lists.' },
            ],
            checks: ['Passed'],
            limits: [],
            evidence: [],
            findings: ['a', 'b', 'c'].map((k, i) => ({
              id: k.repeat(64),
              location: 'path.md:10',
              threadId: i === 2 ? 123 : undefined,
              anchor:
                i === 2 ? { parentCommentId: 123 } : i ? { path: 'path.md' } : { path: 'path.md', line: 10 },
              severity: 'medium',
              related: [],
              problem: 'Example problem',
              title: 'Finding ' + (i + 1),
              fix: 'Proposed fix',
              eligible: true,
              body: 'Example comment ' + (i + 1),
              posted: posted.includes(k.repeat(64)) ? 100 : undefined,
            })),
          },
    }
  }
  await page.reload()
  await page.getByRole('button', { name: 'View assignment' }).click()
  const run = page.locator('.run-activity').first()
  await run.getByText('1,234 tokens').waitFor()
  await run.getByText(/Heartbeat .* ago/).waitFor()
  await run.getByText(/Workspace command completed × 4 · 10m/).waitFor()
  await run.getByText('Activity & usage', { exact: false }).click()
  await run.getByText(/Confirmed the timing regression/).waitFor()
  await run.screenshot({ path: '/tmp/stackato-live-run.png' })
  count = 2345
  await run.getByText('2,345 tokens').waitFor({ timeout: 11000 })
  assert.equal(await run.getByText(/Confirmed the timing regression/).isVisible(), true)
  live = false
  await page.reload()
  const review = page.getByRole('region', { name: 'Review findings' })
  await review.waitFor()
  await expectLatest()
  await review.getByText('Changes required').waitFor()
  await review.getByText('Partial review · 718 of 719 files available').waitFor()
  await page.getByRole('button', { name: 'Fix findings' }).click()
  assert.equal(await input.inputValue(), 'Please fix these review findings.')
  await page.getByText(/Fix findings · Edits and commits · Confirmation required/).waitFor()
  assert.equal(launches.length, 1)
  await input.fill('')
  await review.getByText('Prior findings · 1 of 2 fixed since abcd1111').waitFor()
  await review.getByText('The guard still skips empty lists.').waitFor()
  assert.equal(await review.locator('article').count(), 3)
  await review.getByText('Thread assessments · 1').click()
  await review.getByText('Reproduced after the reply.').waitFor()
  assert.ok((await page.locator('.message time').count()) >= 4)
  assert.equal(
    await review.getByText(/^Created ·/).getAttribute('datetime'),
    new Date(at - 18000).toISOString(),
  )
  assert.equal(await review.getByText(/^Reviewed ·/).getAttribute('datetime'), new Date(at).toISOString())
  assert.equal(
    await review.getByText(/^Final report ·/).getAttribute('datetime'),
    new Date(at + 1000).toISOString(),
  )
  const preview = review.getByRole('button', { name: 'Preview comments' })
  await preview.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Inline · path.md:10').waitFor()
  await dialog.getByText('File · path.md').waitFor()
  await dialog.getByText('Reply to thread #123').waitFor()
  const reply = dialog.getByRole('checkbox').last()
  assert.equal(await reply.isChecked(), false)
  await reply.check()
  await reply.uncheck()
  assert.equal(await dialog.getByText('General PR comment').count(), 0)
  await dialog.getByText(/PR #1 moved from/).waitFor()
  await dialog.getByRole('button', { name: 'Review latest revision' }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /^Post/ }).count(), 0)
  moved = false
  await page.getByRole('button', { name: 'Cancel' }).click()
  assert.deepEqual(posted, [])
  await preview.click()
  await page.getByRole('button', { name: 'Post 2 comments', exact: true }).click()
  await dialog.getByText(/1 of 2 confirmed. Remote verification interrupted/).waitFor()
  assert.deepEqual(posted, ['a'.repeat(64)])
  await page.getByRole('button', { name: 'Post 1 comment', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await review.getByText('Posted to Bitbucket').nth(1).waitFor()
  await page.reload()
  await review.getByText('Posted to Bitbucket').nth(1).waitFor()
  assert.deepEqual(posted, ['a'.repeat(64), 'b'.repeat(64)])
  await page.getByRole('button', { name: 'View assignment' }).click()
  await page.getByText('Agent activity · 1 assignment').click()
  await page
    .getByText(/Started ·/)
    .first()
    .waitFor()
  await page.getByText('Work notes · 1').click()
  await page.getByText('Fixture note').waitFor()
  console.log(
    'Review presentation, local timestamps, confirmation, cancellation, selection and persisted receipt passed.',
  )
  const details = ws.run
  ws.run = async (job, data) => {
    const result = await details(job, data)
    if (job !== 'details') return result
    const base = { card: 't_browser', model: astra, effort: 'xhigh', provider: codex }
    return {
      ...result,
      review: undefined,
      comparison: undefined,
      previousReview: undefined,
      cards: [
        {
          ...result.cards[0],
          role: 'developer',
          status: 'running',
          result: 'Missing edge case',
          ended: undefined,
        },
      ],
      models: [
        {
          ...base,
          role: 'developer',
          run: 1,
          at: new Date(at - 20000).toISOString(),
          ended: at - 14000,
          duration: 6,
          tokens: 4000,
          outcome: 'review_requested',
          summary: 'Submitted the fix at abcd3333.',
        },
        {
          ...base,
          role: 'reviewer',
          run: 2,
          at: new Date(at - 12000).toISOString(),
          ended: at - 3000,
          duration: 9,
          tokens: 2000,
          outcome: 'changes_requested',
          summary: 'Missing edge case. F1: The handler drops valid items. F2: The retry changes the order.',
          reviewNotes: [{ id: 3, at: at - 4000, text: '**Reproduction** open a second session.' }],
        },
        { ...base, role: 'developer', run: 3, at: new Date(at - 2000).toISOString(), tokens: 500 },
      ],
    }
  }
  await page.reload()
  const rail = page.locator('.activity')
  await rail.locator('.rail-handoff').waitFor()
  assert.equal(await rail.locator('.flowstep').count(), 3)
  await rail.locator('.rail-handoff').click()
  const steps = page.locator('.agent-step')
  await steps.nth(2).getByText('Run 2').waitFor()
  assert.equal(await steps.count(), 3)
  await steps.first().getByText('4,000 tokens').waitFor()
  assert.equal(
    await steps
      .last()
      .getByText(/Missing edge case/)
      .count(),
    0,
  )
  await page.getByRole('button', { name: /Changes requested/ }).click()
  await steps.nth(1).getByText('Reviewer comments · 1').click()
  await steps.nth(1).getByText('Reproduction').waitFor()
  await page.locator('.agent-timeline').screenshot({ path: '/tmp/stackato-rounds.png' })
  console.log('Per-run roles, review handoffs, reasons and reviewer comments passed.')
  const priorRun = ws.run
  const grants = []
  let triage = false
  let localFix = false
  ws.run = async (job, data) => {
    if (job === 'rework') {
      grants.push(data)
      return { ok: true }
    }
    const result = await priorRun(job, data)
    if (job !== 'details') return result
    const card = result.cards[0]
    return {
      ...result,
      write: true,
      push: false,
      corrections: triage ? 3 : 2,
      quality: {
        deep: true,
        locked: true,
        risks: ['Recovery'],
        criteria: [
          { id: 'AC1', rule: 'One active timer', probe: 'Simulate a lost response.', source: 'Request' },
        ],
        comparison: { before: '12345678', current: 'abcdefgh', incremental: true, files: ['example.cs'] },
        history: [],
        findings: [
          {
            id: 'F1',
            title: 'Duplicate timer',
            status: 'open',
            severity: 'high',
            origin: 'regression',
            criterion: 'AC1',
            location: 'example.cs:1',
            proof: 'Two timers exist.',
          },
        ],
      },
      rework: {
        key: card.id,
        run: triage ? 6 : 4,
        fingerprint: 'c'.repeat(64),
        localReview: localFix
          ? { commit: 'f'.repeat(40), base: 'd'.repeat(40), summary: 'Repaired the session match.' }
          : undefined,
        recovery:
          triage && !localFix
            ? {
                digest: 'a'.repeat(64),
                expected: 9,
                scope: ['Recheck timeout recovery.'],
                commit: 'd'.repeat(40),
              }
            : undefined,
      },
      cards: [
        {
          ...card,
          role: 'reviewer',
          status: triage ? 'triage' : 'blocked',
          result: 'F1 remains after two corrections.',
        },
      ],
    }
  }
  await page.reload()
  const grant = page.getByRole('button', { name: 'Authorize one more round' })
  await grant.waitFor()
  await page.getByText('Code Review’s reason').click()
  await page.getByText('F1 remains after two corrections.').first().waitFor()
  assert.equal(grants.length, 0)
  await grant.click()
  await page.getByText('Developer queued for one more round.').waitFor()
  assert.equal(grants.length, 1)
  assert.deepEqual(grants[0], {
    key: 'demo-alpha~t_browser',
    run: 4,
    confirm: true,
    push: false,
    fingerprint: 'c'.repeat(64),
  })
  triage = true
  await page.reload()
  await page.getByText('Decision needed').first().waitFor()
  await page.getByText('Focused recovery after 3 rounds').waitFor()
  await page.getByText('Recheck timeout recovery.').waitFor()
  const focused = page.getByRole('button', { name: 'Authorize focused recovery' })
  await focused.waitFor()
  await page.getByRole('button', { name: 'View assignment' }).last().click()
  await page.getByText('Changes & review').first().waitFor()
  await page.getByText('Rules and test scenarios').click()
  await page.getByText('AC1 · One active timer').waitFor()
  await page.getByText('Two timers exist.').waitFor()
  assert((await page.locator('.quality .row').boundingBox()).height < 100)
  await focused.click()
  await page.getByText('Developer queued for one more round.').waitFor()
  assert.equal(grants.length, 2)
  assert.equal(grants[1].run, 6)
  assert.equal(grants[1].recoveryDigest, 'a'.repeat(64))
  localFix = true
  await page.reload()
  await page.getByText('Repaired the session match.').waitFor()
  assert.equal(await grant.count(), 0)
  await page.getByRole('button', { name: 'Review local fix' }).click()
  await page.getByText('Independent review queued.').waitFor()
  assert.equal(grants[2].reviewCommit, 'f'.repeat(40))
  assert.equal(grants[2].push, false)
  const publishes = []
  let sameBranch = false
  let conditional = false
  const commit = 'e'.repeat(40)
  ws.run = async (job, data) => {
    if (job === 'publish') {
      publishes.push(data)
      return { status: 'pushed' }
    }
    const result = await priorRun(job, data)
    if (job !== 'details') return result
    return {
      ...result,
      write: true,
      push: false,
      stale: false,
      approval: { commit },
      comparison: undefined,
      review: { verdict: 'approve', findings: [], checks: [], limits: [], evidence: [], at },
      cards: result.cards.map((c) => ({ ...c, status: 'done' })),
      commits: ['eeeeeeee Repair fixture'],
      mergeComparison: conditional
        ? {
            status: 'known',
            digest: 'c'.repeat(64),
            known: [{ case: 'aaa', test: 'Existing failure', status: 'fail', check: 'registered' }],
          }
        : undefined,
      deliveryPlan: publishes.length
        ? undefined
        : {
            commit,
            comparison: conditional ? 'c'.repeat(64) : undefined,
            branch: sameBranch ? 'example' : 'codex/example',
            base: 'b'.repeat(40),
            count: 1,
            digest: 'a'.repeat(64),
            pr: { id: 77, source: 'example', url: 'https://bitbucket.org/fixture/test/pull-requests/77' },
          },
      delivery: publishes.length
        ? {
            status: 'pushed',
            commit,
            branch: 'example',
            prId: '77',
            prUrl: 'https://bitbucket.org/fixture/test/pull-requests/77',
          }
        : undefined,
    }
  }
  await page.reload()
  await page.getByRole('button', { name: 'Push separate branch' }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(publishes.length, 0)
  sameBranch = true
  await page.reload()
  await page.getByRole('button', { name: 'Update PR #77' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Push separate branch' }).count(), 0)
  await page.getByRole('button', { name: 'Update PR #77' }).click()
  await page.getByRole('button', { name: 'Confirm push' }).click()
  await page.getByText('Pushed to origin/example').waitFor()
  await page.locator('a[href="https://bitbucket.org/fixture/test/pull-requests/77"]').first().waitFor()
  assert.equal(publishes.length, 1)
  assert.equal(publishes[0].destination, 'pr')
  assert.equal(publishes[0].digest, 'a'.repeat(64))
  assert.equal(publishes[0].acceptComparison, undefined)
  publishes.length = 0
  conditional = true
  await page.reload()
  await page.getByRole('button', { name: 'Accept known failures & push' }).click()
  const modal = page.getByRole('dialog')
  const confirmKnown = modal.getByRole('button', { name: 'Confirm push' })
  assert.equal(await confirmKnown.isDisabled(), true)
  await modal.getByRole('checkbox').check()
  await confirmKnown.click()
  await page.getByText('Pushed to origin/example').waitFor()
  assert.equal(publishes.length, 1)
  assert.equal(publishes[0].destination, 'pr')
  assert.equal(publishes[0].acceptComparison, 'c'.repeat(64))
  ws.run = priorRun
  console.log('Explicit single-round authorization from a blocked review passed.')
  // A failed re-review must not borrow an older card, report or activity panel.
  const yesterday = Date.now() - 86400000
  const today = Date.now()
  const url = 'https://bitbucket.org/fixture/test/pull-requests/76'
  const plan = { suggested: 'review-change', roles: ['orchestrator', 'reviewer'], target: { prId: 76 } }
  const latest = crypto.randomUUID()
  let recovered = false
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({
      json: {
        messages: [
          { role: 'user', text: 'Review the PR', at: yesterday + 10 },
          { role: 'assistant', text: 'Original review', at: yesterday + 20 },
          { role: 'user', text: recovered ? 'Review again' : 'Review again\n' + url, at: today + 10 },
          { role: 'assistant', text: 'Scheduling is unconfirmed', at: today + 20 },
        ],
        requests: [
          {
            id: 'original',
            at: yesterday,
            text: 'Review the PR',
            stage: 'assigned',
            card: 'demo-alpha~t_browser',
            plan,
          },
          {
            id: latest,
            at: today,
            text: 'Review again',
            stage: recovered ? 'failed' : 'review-error',
            retryPr: recovered ? 76 : undefined,
            plan: recovered ? { ...plan, target: undefined } : plan,
            error: recovered
              ? 'Choose a pull request or paste its Bitbucket link to review the latest revision.'
              : 'Atlassian MCP · Connect Atlassian in Settings, complete browser consent and retry.',
          },
        ],
        stream: '',
      },
    }),
  )
  await page.reload()
  await turns.last().getByText('PR preparation failed').waitFor()
  const schedulingReply = turns.last().getByText('Scheduling is unconfirmed')
  assert.equal(await schedulingReply.isVisible(), false)
  await turns.last().getByText('Original reply before scheduling').click()
  await schedulingReply.waitFor()
  await turns.first().getByText('View assignment').waitFor()
  assert.equal(await turns.last().locator('button').getByText('View assignment').count(), 0)
  assert.equal(await turns.last().locator('.message').count(), 2)
  assert.equal(await review.count(), 0)
  assert.equal(await page.getByText('Current workflow').count(), 0)
  let retryCount = 0
  let retryBody
  await page.route('**/api/tasks/' + latest + '/retry', (route) => {
    retryCount++
    retryBody = route.request().postDataJSON()
    return route.fulfill({ json: {} })
  })
  await turns.last().getByRole('button', { name: 'Retry' }).click()
  await turns.last().getByRole('button', { name: 'Retry', disabled: false }).waitFor()
  assert.equal(retryCount, 1)
  assert.deepEqual(retryBody, {})
  recovered = true
  await page.reload()
  const retryReview = turns.last().getByRole('button', { name: 'Retry review of PR #76' })
  await retryReview.waitFor()
  assert.equal(
    await turns
      .last()
      .getByText(/Choose a pull request/)
      .count(),
    0,
  )
  await retryReview.click()
  await turns.last().getByRole('button', { name: 'Retry review of PR #76', disabled: false }).waitFor()
  assert.deepEqual(retryBody, { retryPr: 76 })
  assert.equal(retryCount, 2)
  const fixId = crypto.randomUUID()
  const text = 'Please fix these review findings.'
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({
      json: {
        messages: [{ role: 'user', text, at: today + 10 }],
        requests: [
          {
            id: fixId,
            at: today,
            text,
            stage: 'confirm',
            plan: {
              suggested: 'fix-bug',
              write: true,
              push: false,
              roles: ['orchestrator', 'developer', 'qa', 'reviewer'],
              fix: { head: commit, source: 'SAMPLE-13', target: { prId: 78 }, count: 10, sameBranch: true },
            },
          },
        ],
        stream: '',
      },
    }),
  )
  let branchConsent
  await page.route('**/api/tasks/' + fixId + '/confirm', (route) => {
    branchConsent = route.request().postDataJSON()
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  const update = page.getByRole('checkbox', { name: /Automatically update PR #78 on origin\/SAMPLE-13/ })
  await update.waitFor()
  assert.equal(await update.isChecked(), false)
  assert.equal(await page.getByText(/separate task branch/).count(), 0)
  await update.check()
  const branchConfirmed = page.waitForResponse((r) => r.url().endsWith('/' + fixId + '/confirm'))
  await confirm.click()
  await branchConfirmed
  assert.deepEqual(branchConsent, { allow: true, push: false, autoPush: true, prSource: 'SAMPLE-13' })
  // A failed inventory check must never navigate away from the current chat.
  const healthy = staff[0]
  staff[0] = {
    ...healthy,
    installed: true,
    ready: false,
    auth: false,
    installationIssue: 'Local SOUL.md differs from the managed copy.',
  }
  await page.reload()
  await page.getByText('Agents ready', { exact: true }).waitFor()
  await input.fill('hello')
  await input.press('Enter')
  await page.getByText(/The BMad Agent · Local SOUL.md/).waitFor()
  assert.equal(await input.inputValue(), 'hello')
  assert.equal(await page.getByRole('heading', { name: 'Settings' }).count(), 0)
  staff[0] = healthy
  const retry = page.waitForResponse((r) => r.url().endsWith('/' + saved.id + '/messages') && r.ok())
  await input.press('Enter')
  await retry
  await page.getByText('All agents connected').waitFor()
  await page.waitForFunction(() => document.querySelector('textarea')?.value === '')
  for (let i = 0; i < 100 && ws.live.has(saved.id); i++) await wait(50)
  assert.equal(ws.live.has(saved.id), false)
  assert.equal(history.at(-2).text.endsWith('hello'), true)
  const originalId = crypto.randomUUID()
  const reportText = 'Stop.cs:42 — Only one event persisted.\nPlease solve it.'
  const originalRow = {
    id: originalId,
    text: reportText,
    at: today,
    stage: 'assigned',
    canPrepareFix: true,
    card: 'demo-alpha~t_browser',
    plan: { suggested: 'verify-change', roles: ['orchestrator', 'qa'], write: false, head: commit },
  }
  let prepared = false
  await page.route('**/api/tasks/demo-alpha~t_browser', (route) =>
    route.fulfill({
      json: {
        workflow: 'verify-change',
        cards: [
          {
            id: originalRow.card,
            root: originalRow.card,
            card: 't_browser',
            role: 'orchestrator',
            status: 'blocked',
            result: 'Needs implementation access.',
          },
        ],
        write: false,
        models: [],
        required: [],
        results: {},
        commits: [],
        checkpoints: [],
        files: [],
        head: commit,
      },
    }),
  )
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({
      json: {
        messages: [{ role: 'user', text: reportText, at: today + 10 }],
        requests: prepared
          ? [
              originalRow,
              {
                id: fixId,
                at: today + 1000,
                text: reportText,
                stage: 'confirm',
                plan: {
                  replaces: originalId,
                  suggested: 'fix-bug',
                  roles: ['orchestrator', 'developer', 'qa', 'reviewer'],
                  write: true,
                  push: false,
                  fix: {
                    target: { prId: 78 },
                    head: commit,
                    source: 'SAMPLE-13',
                    destination: 'development',
                    merged: true,
                    reported: true,
                    count: 1,
                  },
                },
              },
            ]
          : [originalRow],
        stream: '',
      },
    }),
  )
  await page.route('**/api/tasks/' + originalId + '/prepare-fix', (route) => {
    prepared = true
    return route.fulfill({ json: { id: fixId } })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Prepare implementation' }).click()
  await page.getByRole('button', { name: 'Confirm implementation' }).waitFor()
  await page.getByText(/Merged · development at/).waitFor()
  await page.getByText(/One user-reported defect/).waitFor()
  assert.equal(await page.getByText('The BMad Agent blocked').count(), 0)
  assert.equal(await page.locator('.preview input[type="checkbox"]').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Confirm implementation' }).count(), 1)
  console.log('Read-only blocker recovery on a merged PR stops at local implementation consent.')
  await page.unrouteAll()
  const blockedReviewCard = 'demo-alpha~t_review'
  const reviewRequest = {
    ...originalRow,
    canPrepareFix: false,
    text: 'Review PR #82',
    plan: { suggested: 'review-change', roles: ['orchestrator', 'reviewer'], write: false, head: commit },
  }
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({ json: { messages: [], requests: [reviewRequest], stream: '' } }),
  )
  let resumed = 0
  await page.route('**/api/tasks/' + reviewRequest.card, (route) =>
    route.fulfill({
      json: {
        workflow: 'review-change',
        head: commit,
        write: false,
        push: false,
        stale: false,
        comparison: { prId: 82, source: 'feature', destination: 'main', files: 2 },
        cards: [
          {
            id: blockedReviewCard,
            root: reviewRequest.card,
            role: 'reviewer',
            status: resumed ? 'running' : 'blocked',
            result: 'NU1101',
          },
        ],
        preliminary: [
          {
            title: 'Broken binding',
            location: 'ui.ts:1',
            severity: 'high',
            problem: 'Missing a required field.',
          },
        ],
        models: [],
        required: ['discussion'],
        results: { discussion: { role: 'reviewer', selected: 0, outcome: 'failed' } },
        commits: [],
        checkpoints: [],
        files: [],
      },
    }),
  )
  await page.route('**/api/tasks/' + blockedReviewCard + '/resume', (route) => {
    const payload = route.request().postDataJSON()
    assert.equal(payload.allowWrite, false)
    assert.equal(payload.push, false)
    resumed++
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  await page.getByText('Preliminary findings · 1').click()
  await page.getByText(/Broken binding/).click()
  await page.getByText('Missing a required field.').waitFor()
  assert.equal(await page.getByText('Load request for a fresh review').count(), 0)
  assert.equal(await page.getByRole('button', { name: /Post|Fix findings/ }).count(), 0)
  const resumeReview = page.getByRole('button', { name: 'Resume review on this snapshot' })
  await resumeReview.click()
  await resumeReview.waitFor({ state: 'detached' })
  assert.equal(resumed, 1)
  await page.unrouteAll()
  console.log('Blocked review keeps preliminary notes separate and resumes only the same read-only card.')
  const mergeRequest = {
    ...originalRow,
    canPrepareFix: false,
    text: 'Resolve merge conflicts for this pull request.',
    plan: {
      suggested: 'build',
      resolveConflicts: true,
      roles: ['orchestrator', 'developer', 'reviewer'],
      head: commit,
      write: true,
      autoPush: true,
      fix: {
        target: { prId: 82 },
        head: commit,
        source: 'feature',
        destination: 'main',
        destinationHead: 'b'.repeat(40),
        sameBranch: true,
        merge: true,
        count: 0,
        conflicts: ['src/shipping.ts'],
      },
    },
  }
  let mergeResumes = 0
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({ json: { messages: [], requests: [mergeRequest], stream: '' } }),
  )
  await page.route('**/api/tasks/' + mergeRequest.card, (route) =>
    route.fulfill({
      json: {
        workflow: 'task',
        head: commit,
        branch: 'feature',
        write: true,
        push: true,
        stale: false,
        required: ['unit'],
        results: {
          unit: {
            name: 'unit',
            role: 'developer',
            outcome: 'stale',
            selected: 12,
            passed: 8,
            failed: 3,
            notRun: 1,
            diagnostic: 'Runner changed.',
          },
        },
        commits: [],
        checkpoints: [],
        files: [],
        cards: [
          {
            id: mergeRequest.card,
            root: mergeRequest.card,
            role: 'orchestrator',
            status: mergeResumes ? 'running' : 'blocked',
            result: 'Cannot load pinned source.',
          },
        ],
      },
    }),
  )
  await page.route('**/api/tasks/' + mergeRequest.card + '/resume', (route) => {
    assert.deepEqual(route.request().postDataJSON(), { allowWrite: true, push: true })
    mergeResumes++
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  await page.getByRole('heading', { name: 'Resolve merge conflicts', exact: true }).waitFor()
  await page.getByText('8 passed · 3 failed · 1 not run').waitFor()
  await page.getByText('Runner changed.').waitFor()
  await page.getByText('Conflicted files · 1').click()
  await page.getByText('src/shipping.ts', { exact: true }).waitFor()
  assert.equal(await page.getByText(/0 review findings attached/).count(), 0)
  const resumeMerge = page.getByRole('button', { name: 'Resume conflict resolution', exact: true })
  await resumeMerge.click()
  await page.getByText(/Stackato will push to origin\/feature/).waitFor()
  assert.equal(mergeResumes, 0)
  await page.getByRole('button', { name: 'Confirm resume', exact: true }).click()
  await resumeMerge.waitFor({ state: 'detached' })
  assert.equal(mergeResumes, 1)
  await page.unrouteAll()
  console.log(
    'Blocked conflict intake preserves the PR, reveals conflict paths and requires confirmation to resume.',
  )
  const mergeOwner = 'demo-alpha~t_merge'
  let repair = false
  const transfer = []
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({ json: { messages: [], requests: [mergeRequest], stream: '' } }),
  )
  await page.route('**/api/tasks/' + mergeRequest.card, (route) =>
    route.fulfill({
      json: {
        workflow: 'build',
        head: commit,
        branch: 'feature',
        write: true,
        push: false,
        stale: false,
        cards: [
          {
            id: mergeOwner,
            root: mergeRequest.card,
            role: transfer.length ? (repair ? 'qa' : 'reviewer') : 'developer',
            status: transfer.length ? 'review' : 'blocked',
            result: 'Verification failed.',
          },
        ],
        mergeReview: transfer.length
          ? undefined
          : { key: mergeOwner, run: 9, fingerprint: 'a'.repeat(64), next: repair ? 'qa' : undefined },
        mergeComparison: {
          kind: repair ? 'fix' : 'merge',
          status: 'known',
          digest: 'c'.repeat(64),
          commit,
          known: [{ check: 'unit', case: '123', test: 'Example.Failure', status: 'fail' }],
          suites: [
            {
              name: 'unit',
              counts: (repair ? ['a', 'b'] : ['a', 'b', 'c']).map((c) => ({
                revision: c.repeat(40),
                passed: 11,
                failed: 1,
                notRun: 0,
              })),
            },
          ],
        },
        required: ['unit'],
        results: {},
        commits: [],
        checkpoints: [],
        files: [],
      },
    }),
  )
  await page.route('**/api/tasks/' + mergeOwner + '/merge-review', (route) => {
    transfer.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.reload()
  const startReview = page.getByRole('button', { name: 'Start independent review' })
  await startReview.click()
  assert.equal(transfer.length, 0)
  await page.getByRole('button', { name: 'Review this commit' }).click()
  await startReview.waitFor({ state: 'detached' })
  assert.deepEqual(transfer, [
    { confirm: true, run: 9, fingerprint: 'a'.repeat(64), comparison: 'c'.repeat(64) },
  ])
  assert.equal(await page.getByRole('button', { name: /Accept known failures|Update PR/ }).count(), 0)
  repair = true
  transfer.length = 0
  await page.reload()
  const startQA = page.getByRole('button', { name: 'Continue to independent QA' })
  await startQA.click()
  assert.equal(transfer.length, 0)
  await page.getByRole('button', { name: 'Start QA' }).click()
  await startQA.waitFor({ state: 'detached' })
  assert.deepEqual(transfer, [
    { confirm: true, run: 9, fingerprint: 'a'.repeat(64), comparison: 'c'.repeat(64), next: 'qa' },
  ])
  await page.unrouteAll()
  console.log('Independent merge review binds to the developer run and cannot publish before approval.')
  const misrouted = {
    ...originalRow,
    canPrepareFix: false,
    text: 'the author fixed the observations',
    priorReview: { card: 'demo-alpha~t_previous', prId: 81 },
    plan: { suggested: 'investigate', roles: ['orchestrator', 'architect'], write: false, head: commit },
  }
  await page.route('**/api/conversations/' + saved.id, (route) =>
    route.fulfill({ json: { messages: [], requests: [misrouted], stream: '' } }),
  )
  await page.route('**/api/tasks/' + misrouted.card, (route) =>
    route.fulfill({
      json: {
        workflow: 'investigate',
        write: false,
        needsComparison: true,
        head: commit,
        cards: [
          {
            id: misrouted.card,
            root: misrouted.card,
            role: 'architect',
            status: 'blocked',
            result: 'Please provide the updated PR URL.',
          },
        ],
        models: [],
        required: [],
        results: {},
        commits: [],
        checkpoints: [],
        files: [],
      },
    }),
  )
  let rechecks = 0
  await page.route('**/api/tasks/demo-alpha~t_previous/review-again', (route) => {
    assert.deepEqual(route.request().postDataJSON(), { confirm: true })
    rechecks++
    return route.fulfill({ json: { conversation: saved.id, request: crypto.randomUUID() } })
  })
  await page.reload()
  const fresh = page.getByRole('button', { name: 'Re-review PR #81' })
  await fresh.waitFor()
  assert.equal(await page.getByText('Please provide the updated PR URL.').count(), 0)
  assert.equal(rechecks, 0)
  await fresh.click()
  await page.getByRole('button', { name: 'Re-review PR #81', disabled: false }).waitFor()
  assert.equal(rechecks, 1)
  await page.unrouteAll()
  console.log('A misrouted follow-up opens a fresh review from the original PR card on demand.')
  await page.getByText('New request', { exact: true }).click()
  const realGateway = ws.gateway
  const slowReply = Promise.withResolvers()
  const beforeStop = launches.length
  ws.gateway = async (data, role, emit) => {
    if (data.action === 'submit') {
      emit({ kind: 'accepted', admission: 'slow-admission' })
      return slowReply.promise
    }
    if (data.action === 'stop') {
      assert.equal(data.admission, 'slow-admission')
      slowReply.resolve({ outcome: 'interrupted' })
      return { stopped: true }
    }
    if (data.action === 'history') return { messages: [] }
    return realGateway(data, role, emit)
  }
  await input.fill('Investigate the synthetic failure')
  await input.press('Enter')
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await page.getByText('Stopped by you. No task was started.').waitFor()
  await page.reload()
  await page.getByText('Stopped by you. No task was started.').waitFor()
  await page.getByRole('button', { name: 'Send request' }).waitFor()
  assert.equal(launches.length, beforeStop)
  console.log('Stopping an admitted reply prevents dispatch and survives reload.')
  assert.deepEqual(errors, [])
  console.log('Streaming, consent, follow-up and in-chat recovery from a stale agent check passed.')
} finally {
  await browser.close()
  await api.close()
  ws.db.close()
  rmSync(dir, { recursive: true, force: true })
}
