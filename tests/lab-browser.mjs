import './sample-home.mjs'
import { chromium } from 'playwright'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { Lab } from '../apps/lab/experiments.ts'
import { app } from '../apps/server/index.ts'
import { Workspace } from '../apps/server/service.ts'
import { ticket } from '../scripts/ui.mjs'
import { lockId } from '../scripts/bmad.mjs'
const temp = mkdtempSync(join(tmpdir(), 'stackato-lab-browser-'))
const workflow = 'Synthetic test'
writeFileSync(
  join(temp, 'review.json'),
  JSON.stringify({
    workflow,
    hash: createHash('sha256').update(workflow).digest('hex'),
    lockId,
    version: '7.3.0',
  }),
)
const disconnected = new Set()
const sent = []
const mock = (id) => ({
  id,
  async inspect() {
    if (disconnected.has(id)) return { id, status: 'unauthenticated', models: [] }
    return { id, status: 'authenticated', models: ['gpt-6.3-astra'] }
  },
  async review(_packet, progress, signal) {
    if (_packet.text.includes('diff --git a/file b/file')) {
      sent.push({ id, text: _packet.text })
      return JSON.stringify({
        findings: [{ file: 'file', line: 1, explanation: 'Example observation', suggestion: 'Example fix' }],
      })
    }
    progress('Review started', { tools: 0, input: 1300, output: 120, reasoning: 18 })
    await wait(550, null, { signal })
    return JSON.stringify({
      findings: [
        {
          file: 'shipping.py',
          line: 4,
          scenario: 'B',
          actual: 600,
          expected: 0,
          explanation: 'Exact threshold excluded.',
          suggestion: 'Include equality.',
        },
      ],
    })
  },
})
const lab = new Lab(temp, { codex: mock('codex'), hermes: mock('hermes') })
const probe = createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const url = 'http://127.0.0.1:' + port
const ws = new Workspace(temp)
ws.gateway = async () => ({ version: 'test' })
ws.agents = async () => []
const original = ws.run.bind(ws)
ws.run = async (job, data) => {
  if (job === 'pullRequests')
    return {
      items: [
        {
          id: 42,
          url: 'https://bitbucket.org/demo/sample/pull-requests/42',
          title: 'Sample change',
          author: 'Member',
          source: 'fix',
          destination: 'main',
        },
      ],
      nextPage: null,
    }
  if (job === 'benchmarkPR')
    return {
      project: data.id,
      prId: data.prId,
      files: 1,
      context: 'Sample',
      branch: 'fix',
      destination: 'main',
      base: 'a'.repeat(40),
      head: 'b'.repeat(40),
      patch: 'diff --git a/file b/file',
    }
  return original(job, data)
}
const api = app(ws, port, () => lab)
await api.listen({ host: '127.0.0.1', port })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 930 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7000)
  await page.goto(ticket().replace(':41768', ':' + port))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Review benchmark').click()
  await page.waitForURL(url + '/benchmark')
  await page.getByText('Connected', { exact: true }).first().waitFor()
  if (process.env.LAB_SCREEN) await page.screenshot({ path: process.env.LAB_SCREEN })
  await button('Start comparison').click()
  await button('Stop experiment').waitFor()
  await page.reload()
  await page.getByText('Report ready', { exact: false }).nth(1).waitFor()
  await page.getByText('Case B · shipping.py · line 4').first().click()
  await page.getByText('Exact threshold excluded.').first().waitFor()
  await button('Codex Native').click()
  await button('Start review').click()
  await button('Stop experiment').click()
  await page.getByText('Stopped by user.', { exact: true }).first().waitFor()
  await page.reload()
  await page.getByText('Stopped by user.', { exact: true }).first().waitFor()
  await page.getByText('Run history', { exact: false }).first().click()
  await page.locator('.rb-history').last().click()
  await page.getByText('Report ready', { exact: false }).nth(1).waitFor()
  await button('Chat').click()
  await page.waitForURL(url + '/')
  await button('Review benchmark').click()
  await page.getByText('Stopped by user.', { exact: true }).first().waitFor()
  const scenarios = page.getByRole('combobox', { name: 'Review scenario' })
  for (const kind of ['small', 'medium', 'large', 'business', 'agentic']) {
    await scenarios.selectOption(kind)
    await page.locator('.rb-snapshot .rb-hash').waitFor({ state: 'attached' })
    assert.equal(await button('Start comparison').isEnabled(), true)
  }
  await scenarios.selectOption('pr')
  assert.equal(await button('Start comparison').isEnabled(), false)
  await button('Choose pull request').click()
  await page.getByText('Sample change', { exact: false }).first().click()
  await button('Send to both & compare').waitFor()
  assert.equal(await button('Send to both & compare').isEnabled(), true)
  await button('Hermes').click()
  assert.equal(await button('Send to Hermes for review').isEnabled(), true)
  assert.equal(sent.length, 0)
  await button('Compare both').click()
  await button('Send to both & compare').waitFor()
  assert.equal(sent.length, 0)
  await button('Send to both & compare').click()
  await page.getByText('Reported findings', { exact: true }).waitFor()
  await page.getByText('1 finding · Unscored', { exact: true }).nth(1).waitFor()
  await page.getByText(/Both engines flagged 1 location in common/).waitFor()
  assert.deepEqual(
    sent.map((r) => r.id),
    ['codex', 'hermes'],
  )
  assert.equal(sent[0].text, sent[1].text)
  await button('Codex Native').click()
  await button('Choose pull request').click()
  await page.locator('.pr-item').first().click()
  await button('Send to Codex Native for review').click()
  await page.getByText('1 finding · Unscored', { exact: true }).waitFor()
  assert.deepEqual(
    sent.map((r) => r.id),
    ['codex', 'hermes', 'codex'],
  )
  disconnected.add('codex')
  await page.reload()
  await page.getByText('Saved report.', { exact: false }).waitFor()
  await page.getByText('Connected', { exact: true }).waitFor()
  await scenarios.selectOption('shipping')
  await button('Start review').waitFor()
  assert.equal(await button('Hermes').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Start review').isEnabled(), true)
  assert.equal(await button('Sign in').count(), 0)
  await button('Compare both').click()
  assert.equal(await button('Start comparison').isEnabled(), false)
  assert.equal(await button('Sign in').count(), 1)
  await button('Hermes').click()
  disconnected.add('hermes')
  await button('Refresh connections').click()
  await button('Open settings').waitFor()
  assert.equal(await button('Start review').isEnabled(), false)
  assert.equal(await button('Sign in').count(), 0)
  await button('Open settings').click()
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
  assert.equal(lab.list().length, 4)
  assert.deepEqual(errors, [])
  console.log('Lab browser comparison, SSE replay, stop and run history passed.')
} finally {
  await browser.close()
  await api.close()
  lab.db.close()
  rmSync(temp, { recursive: true, force: true })
}
