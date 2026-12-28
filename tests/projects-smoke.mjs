import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'

// Use a real, empty Hermes home and a private Git fixture. No profiles or models are needed.
assert.equal(process.env.STACKATO_TEST_KANBAN, 'isolated', 'Run with npm run test:integration')
const home = mkdtempSync(join(tmpdir(), 'stackato-projects-'))
process.env.HOME = home
const { app } = await import('../apps/server/index.ts')
const { Workspace } = await import('../apps/server/service.ts')
const { git, readRegistry } = await import('../scripts/core.mjs')
const { ticket } = await import('../scripts/ui.mjs')
const ws = new Workspace()
ws.agents = async () => []
ws.gateway = async () => ({})
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const { port } = probe.address()
await new Promise((resolve) => probe.close(resolve))
const api = app(ws, port)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const repo = join(home, 'example')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-qm',
    'Fixture',
    '--allow-empty',
  )
  await api.listen({ port, host: '127.0.0.1' })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  await page.goto(ticket().replace(':41768', ':' + port))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const confirm = (name) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click()
  await click('Add project')
  await page.getByLabel('Project name').fill('Example App')
  await page.getByLabel('Local Git repository').fill(repo)
  await confirm('Add project')
  await click('Edit Example App')
  assert.ok(existsSync(join(home, '.hermes/kanban/boards/stackato-example-app/board.json')))
  await page.getByLabel('Project name').fill('Renamed project')
  await page.getByLabel('Agent instructions').fill('Test this checkout.')
  await confirm('Save changes')
  await click('Delete Renamed project')
  await confirm('Delete project')
  await page.getByText(/Deleted projects · 1/).waitFor()
  await page.reload()
  await page.getByText(/Deleted projects · 1/).click()
  assert.deepEqual(readRegistry(), {})
  await click('Restore Renamed project')
  await confirm('Restore project')
  await page.getByRole('button', { name: 'Edit Renamed project' }).waitFor()
  assert.equal(readRegistry()['example-app'].brief, 'Test this checkout.')
  await page.locator('section.box h3').click()
  await page.getByText('What can I help with?').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Empty setup, native board, project creation, editing, removal, reload, restoration and selection passed.',
  )
} finally {
  await browser.close()
  await api.close()
  ws.db.close()
  rmSync(home, { recursive: true, force: true })
}
