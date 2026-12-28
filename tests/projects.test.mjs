import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

test('SQLite migration rolls back invalid input and never reimports after a restart, even with no active projects', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'stackato-migration-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  process.env.HOME = home
  const { projectHome, projectDatabase, readRegistry, removedProjects, saveProject } =
    await import('../scripts/project-store.mjs')
  const { source, mkdir, save } = await import('../scripts/core.mjs')
  mkdir(projectHome)
  const file = join(projectHome, 'projects.json')
  const first = { example: { repo: source, brief: 'Test' } }
  save(file, { ...first, invalid: { repo: 'relative' } })
  assert.throws(() => readRegistry(), /Invalid repository/)
  save(file, first)
  assert.deepEqual(readRegistry().example, { ...first.example, name: 'example', revision: 1 })
  assert.equal(statSync(projectDatabase).mode & 0o777, 0o600)
  saveProject('remove', { id: 'example', revision: 1 })
  writeFileSync(file, 'this must not be read again')
  const cli = () =>
    execFileSync(process.execPath, [join(source, 'scripts/stackato.mjs'), 'projects'], {
      encoding: 'utf8',
    }).trim()
  assert.equal(cli(), '')
  assert.equal(removedProjects()[0].id, 'example')
  saveProject('restore', { id: 'example', revision: 2 }, () => {})
  assert.equal(cli(), 'example ' + source)
})

test('an empty install never picks up sibling projects or checkout policies', () => {
  const home = mkdtempSync(join(tmpdir(), 'stackato-empty-'))
  try {
    const run = (code) =>
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import {projectPolicy} from './scripts/project-policy.mjs';import {readRegistry} from './scripts/project-store.mjs';" +
            code,
        ],
        { encoding: 'utf8', env: { ...process.env, HOME: home }, stdio: 'pipe' },
      )
    assert.deepEqual(
      JSON.parse(run("console.log(JSON.stringify([readRegistry(),projectPolicy('example')]))")),
      [{}, {}],
    )
    const config = join(home, '.local/share/stackato/project-policies.json')
    writeFileSync(config, JSON.stringify({ example: { sensitive: true } }), { mode: 0o600 })
    assert.equal(run("console.log(projectPolicy('example').sensitive)").trim(), 'true')
    execFileSync('chmod', ['644', config])
    assert.throws(() => run(''), /owner-only/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
