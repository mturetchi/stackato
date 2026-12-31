import './sample-home.mjs'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { ticket } from '../scripts/ui.mjs'
import { app } from '../apps/server/index.ts'
import { Workspace } from '../apps/server/service.ts'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
// Test the current checkout with a fresh browser identity and isolated preferences.
const dir = mkdtempSync(join(tmpdir(), 'stackato-desktop-test-'))
const ws = new Workspace(dir)
const { roles } = await import('../scripts/core.mjs')
const { definition, sol, astra, codex } = await import('../scripts/models.mjs')
ws.agents = async () =>
  roles.map((role) => ({
    role,
    ...definition(role),
    auth: true,
    ready: true,
    skills: role === 'developer' ? ['bmad-agent-dev', 'bmad-code-review'] : [],
    adaptive: true,
  }))
ws.gateway = async ({ action }) =>
  action === 'health'
    ? { version: 'fixture' }
    : { provider: codex, status: 'authenticated', models: [sol, astra], inherited: true }
const task = {
  id: 'demo-alpha~t_example',
  root: 'demo-alpha~t_example',
  card: 't_example',
  role: 'reviewer',
  title: 'Check the sample',
  status: 'done',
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
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 200))
  })
  await page.route('**/api/projects/demo-alpha/tasks', (route) => route.fulfill({ json: [task] }))
  await page.route('**/api/tasks/demo-alpha~t_example', (route) =>
    route.fulfill({
      json: {
        workflow: 'review-change',
        cards: [task],
        head: '12345678',
        models: [],
        results: {},
        required: [],
        commits: [],
        files: ['example.txt'],
        checkpoints: [],
      },
    }),
  )
  await page.route('**/api/tasks/demo-alpha~t_example/diff?*', (route) =>
    route.fulfill({ json: { original: 'before', modified: 'after' } }),
  )
  await page.route('**/api/integrations/atlassian', (route) =>
    route.fulfill({ json: { state: 'connected' } }),
  )
  await page.goto(ticket().replace(':41768', ':' + port))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByText('Hermes connected').waitFor()
  await button('AlphaSample').first().click()
  await page.getByText('What can I help with?').waitFor()
  await page.getByText('Investigate a bug').click()
  assert.equal(await page.locator('textarea').inputValue(), 'Investigate why ')
  await button('Settings').click()
  await page.getByText('OpenAI Codex', { exact: true }).first().waitFor()
  await page.getByText('Compare Sol and Astra', { exact: true }).click()
  await button('Run comparison').waitFor()
  await page.getByText('Compare Sol and Astra', { exact: true }).click()
  await page.locator('.rolegrid button').filter({ hasText: 'Amelia' }).click()
  assert.equal(await page.locator('.rolegrid button').count(), 7)
  const modes = page.getByRole('group', { name: 'Amelia mode' })
  await modes.getByRole('button', { name: 'Code Review' }).click()
  assert.equal(await modes.getByRole('button', { name: 'Code Review' }).getAttribute('aria-pressed'), 'true')
  await page.locator('#model').waitFor()
  assert.equal(await page.locator('#model').inputValue(), 'gpt-6.3-astra')
  assert.equal(await page.getByLabel('Reasoning', { exact: false }).inputValue(), 'xhigh')
  assert.equal(await page.locator('.rolegrid button.selected').innerText(), 'Amelia')
  await page.screenshot({ path: '/tmp/stackato-settings.png', animations: 'disabled' })
  await button('Chat').click()
  assert.equal(await page.locator('textarea').inputValue(), 'Investigate why ')
  await page.locator('textarea').fill('Implementează fixul și fă push după review.')
  await page.getByText(/Reviewed push · Confirmation required/).waitFor()
  await page.locator('textarea').clear()
  await page.locator('.nav').filter({ hasText: 'Tasks' }).click()
  await page.locator('.tasktile').first().click()
  await page.locator('select[aria-label="Changed file"]').selectOption({ index: 1 })
  await page.locator('.monaco-diff-editor').first().waitFor()
  await page.screenshot({ path: '/tmp/stackato-diff.png' })
  if (process.env.ENGRAM_TEST_ARCHIVE) {
    const { install } = await import('../packages/engram-client/index.mjs')
    await install(false, (await import('node:fs')).readFileSync(process.env.ENGRAM_TEST_ARCHIVE))
  }
  await button('Memory').click()
  await page.getByText('Project memory', { exact: true }).waitFor()
  if (process.env.ENGRAM_TEST_ARCHIVE) {
    await button('New lesson').click()
    await page.getByPlaceholder('Title', {exact:true}).fill('Payment retries')
    await page.getByPlaceholder('What should the agent remember?').fill('Each payment needs the same identifier for every retry.')
    await button('Save for approval').click()
    const lesson = page.locator('article').filter({hasText:'Payment retries'})
    await lesson.getByRole('button', {name:'Approve',exact:true}).click()
    await lesson.getByRole('button', {name:'Invalidate'}).waitFor()
    if(process.env.STACKATO_MEMORY_SCREEN)await page.screenshot({path:process.env.STACKATO_MEMORY_SCREEN})
    await lesson.getByRole('button', {name:'Forget'}).click()
    await button('Forget permanently').click()
    await lesson.waitFor({state:'detached'})
  }
  await button('Agents').click()
  await page.getByText('Amelia can run Code Review.', { exact: false }).waitFor()
  await page.locator('.page h3').filter({ hasText: 'The BMad Agent' }).waitFor()
  const amelia = page.locator('.page .box').filter({ has: page.locator('h3', { hasText: 'Amelia' }) })
  assert.equal(await page.locator('.page .box h3').count(), 7)
  assert.deepEqual(await amelia.locator('.tag').allTextContents(), ['bmad-agent-dev', 'bmad-code-review'])
  const runJob = ws.run
  const demo = {
    uid: 'a'.repeat(64),
    project: 'demo-echo',
    workflow: 'review-change',
    key: 'demo-echo~t_metrics',
    start: Date.now() - 50000,
    end: Date.now() - 1000,
    status: 'done',
    write: false,
    approved: false,
    delivered: false,
    runs: [
      {
        uid: 'b'.repeat(64),
        role: 'reviewer',
        start: Date.now() - 30000,
        end: Date.now() - 5000,
        outcome: 'completed',
        tokens: 1200,
        card: 1,
        inputTokens: 1100,
        outputTokens: 100,
        reasoningTokens: 15,
        cacheRead: 8000,
        cacheWrite: 200,
      },
    ],
  }
  ws.run = async (job, data) =>
    job === 'metrics' ? { at: Date.now(), tasks: [structuredClone(demo)], warnings: [] } : runJob(job, data)
  await button('Metrics').click()
  await page.getByText('Results & ratings', { exact: true }).waitFor()
  await page.screenshot({ path: '/tmp/stackato-metrics.png' })
  await button('Token types').click()
  const metricsTable = page
    .locator('.metric-panel')
    .filter({ has: page.getByRole('heading', { name: 'Breakdown', exact: true }) })
  assert.match(await metricsTable.innerText(), /Cache writes/)
  assert.match(await metricsTable.innerText(), /8,000/)
  await button('Performance').click()
  await page.getByLabel('Sort results').selectOption('cycles')
  await button('Inspect cycles for demo-echo~t_metrics').click()
  const usageDialog = page.getByRole('dialog')
  await usageDialog.locator('.cycle-header').filter({ hasText: 'Cycle 1' }).waitFor()
  assert.match(await usageDialog.innerText(), /1 cycle · 0 retries/)
  await page.keyboard.press('Escape')
  await page.getByLabel('Metrics project').selectOption('demo-echo')
  await page.getByLabel('Metrics agent').selectOption('reviewer')
  await page.getByRole('button', { name: 'Agent runs', exact: true }).waitFor()
  assert.equal(
    await page
      .locator('.metric-panel')
      .filter({ has: page.getByRole('heading', { name: 'Breakdown', exact: true }) })
      .locator('tbody tr')
      .count(),
    1,
  )
  await page
    .getByLabel(/^Inspect tokens for/)
    .first()
    .click()
  await usageDialog.getByText('200', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByLabel('Agent generation').selectOption('bmad')
  await button('All time').click()
  await page.getByLabel('Agent generation').selectOption('')
  await page.getByLabel('Metrics project').selectOption('')
  await page.getByLabel('Metrics agent').selectOption('')
  const score = page.getByLabel(/^Rate /).first()
  await score.selectOption('correct')
  await page.getByText(/1 correct · 0 partial/).waitFor()
  await button('Agent runs').click()
  await page.getByLabel('Sort results').selectOption('tokens')
  await score.selectOption('partial')
  await page.waitForFunction(() => document.querySelector('select[aria-label^="Rate "]')?.value === 'partial')
  await button('Tasks').last().click()
  await page.getByLabel('Sort results').selectOption('recent')
  assert.equal(await score.inputValue(), 'correct')
  await button('Hide sidebar').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.surface').evaluate((el) => (el.scrollTop = 0))
  assert.equal(await page.locator('.scrim').count(), 0)
  await page.screenshot({ path: '/tmp/stackato-metrics-mobile.png' })
  assert.ok(await page.locator('.surface').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1366, height: 768 })
  await button('Show sidebar').click()
  ws.run = runJob
  await button('Explore projects').click()
  await button('Edit AlphaSample').waitFor()
  await button('Add project').click()
  await page.getByLabel('Project name').fill('Sample Project')
  assert.equal(await page.getByLabel('Project ID').inputValue(), 'sample-project')
  await button('Cancel').click()
  await button('Edit AlphaSample').click()
  assert.equal(await page.getByLabel('Project ID').isDisabled(), true)
  await button('Cancel').click()
  await button('Chat').click()
  await button('Toggle theme').click()
  await page.locator('.light').waitFor()
  await button('Toggle theme').click()
  const deliveries = []
  ws.notifications.deliver = async (...args) => {
    deliveries.push(args)
  }
  ws.notifications.scan(() => [])
  const card = ws.one("SELECT value FROM preferences WHERE key='project'")
  const project = card ? JSON.parse(card.value) : 'demo-alpha'
  const notices = [
    {
      project,
      card: task.root,
      title: 'Task completed · PR #77',
      message: 'Review the release handoff',
      kind: 'completed',
    },
    {
      project,
      card: task.root,
      title: 'Input needed · PR #76',
      message: 'Reviewer · Which timezone should the test use?',
      kind: 'input',
    },
    {
      project,
      card: task.root,
      title: 'Task error',
      message: 'Developer · A required check could not start.',
      kind: 'error',
    },
  ]
  for (const n of notices)
    ws.sql('INSERT INTO notifications(data) VALUES(?)', JSON.stringify({ ...n, at: Date.now() }))
  await page.reload()
  await page.getByText('What can I help with?').waitFor()
  await button('Notifications, 3 unread').click()
  await page.getByText('Input needed · PR #76').waitFor()
  await button('Test').click()
  await page.getByText('Test sent to your desktop.').waitFor()
  assert.equal(deliveries.length, 1)
  await page.screenshot({ path: '/tmp/stackato-alerts-desktop.png' })
  await page.getByText('Task completed · PR #77').click()
  await page.getByText('Changes & review', { exact: true }).first().waitFor()
  await button('Notifications, 2 unread').click()
  await button('Unread · 2').click()
  assert.equal(await page.locator('.notification-item').count(), 2)
  await button('Mark all as read').click()
  await page.getByText('No unread notifications', { exact: false }).waitFor()
  await page.keyboard.press('Escape')
  await button('Chat').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByText('What can I help with?').waitFor()
  await page.screenshot({ path: '/tmp/stackato-mobile.png' })
  await button('Notifications').click()
  await page.getByText('Task completed · PR #77').waitFor()
  await page.screenshot({ path: '/tmp/stackato-alerts-mobile.png' })
  assert.deepEqual(errors, [])
  console.log('Desktop and mobile browser flows passed.')
} finally {
  await browser.close()
  await api.close()
  ws.db.close()
  rmSync(dir, { recursive: true, force: true })
}
