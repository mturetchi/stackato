import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readRegistry } from '../scripts/core.mjs'
import { snapshot } from '../scripts/snapshot.mjs'
import { onboard } from '../scripts/memory.mjs'
import { sandbox } from '../scripts/workspace.mjs'

const local = { skip: process.env.STACKATO_PILOT !== '1' }
function storage(t) {
  const dir = mkdtempSync(join('/tmp', 'stackato-pilot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('registered snapshots and read-only discovery', local, (t) => {
  for (const id of Object.keys(readRegistry())) {
    const info = snapshot(id, readRegistry()[id].repo, {}, storage(t))
    const items = onboard(id, info.head, true)
    assert.ok(Array.isArray(items))
    assert.equal(sandbox(info.workspace, false, 'git ls-files | head -3; ! touch denied').status, 0)
    assert.ok(items.length)
  }
})
test('projects without trusted checks cannot be approved', async () => {
  const { gate } = await import('../scripts/verification.mjs')
  assert.throws(() => gate({ id: 'unconfigured-example' }, {}, {}), /No trusted checks/)
})
