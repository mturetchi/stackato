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
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 200))
  })
  await page.goto(ticket().replace(':41768', ':' + port))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByText('Hermes connected').waitFor()
  await button('FXFeedMonitor').first().click()
  await page.getByText('What can I help with?').waitFor()
  await page.getByText('Investigate a bug').click()
  assert.equal(await page.locator('textarea').inputValue(), 'Investigate why ')
  await button('Settings').click()
  await page.getByText('OpenAI Codex', { exact: true }).first().waitFor()
  await page.getByText('Compare Sol and Astra', { exact: true }).click()
  await button('Run comparison').waitFor()
  await page.getByText('Compare Sol and Astra', { exact: true }).click()
  await page.locator('.rolegrid button').filter({ hasText: 'Reviewer' }).click()
  await page.locator('#model').waitFor()
  assert.equal(await page.locator('#model').inputValue(), 'gpt-6.3-astra')
  assert.equal(await page.getByLabel('Reasoning', { exact: false }).inputValue(), 'xhigh')
  assert.equal(await page.locator('.rolegrid button.selected').innerText(), 'Reviewer')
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
  await button('Memory').click()
  await page.getByText('Project memory', { exact: true }).waitFor()
  await button('Agents').click()
  await page.getByText('Eight specialists', { exact: false }).waitFor()
  await button('Explore projects').click()
  await page.locator('button.box').last().waitFor()
  assert.equal(await page.locator('button.box').count(), 6)
  await button('Chat').click()
  await button('Toggle theme').click()
  await page.locator('.light').waitFor()
  await button('Toggle theme').click()
  await page.reload()
  await page.getByText('What can I help with?').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByText('What can I help with?').waitFor()
  await page.screenshot({ path: '/tmp/stackato-mobile.png' })
  assert.deepEqual(errors, [])
  console.log('Desktop and mobile browser flows passed.')
} finally {
  await browser.close()
  await api.close()
  ws.db.close()
  rmSync(dir, { recursive: true, force: true })
}
