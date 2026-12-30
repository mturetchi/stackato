import './sample-home.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { home } from '../scripts/core.mjs'
import { sandbox } from '../scripts/workspace.mjs'
import { temporalFiles, temporalMounts, temporalSetup } from '../scripts/temporal.mjs'
import { dotnetCounts, displayResults } from '../scripts/verification.mjs'

const fixture = join(home, 'fixture')
mkdirSync(join(fixture, '.git'), { recursive: true })
const directory = join(home, 'temporal')
mkdirSync(directory, { mode: 0o700 })
const binary = '#!/bin/sh\necho ready\n'
const digest = createHash('sha256').update(binary).digest('hex')
const config = { version: '2.3.4.0', cli: digest, testServer: digest }
const files = temporalFiles(config)

test('Only the pinned Temporal pair is visible and executable in the offline check', () => {
  assert.deepEqual(temporalMounts(), [])
  assert.equal(temporalSetup(), '')
  assert.throws(() => temporalMounts(config), /Missing/)
  assert.throws(() => temporalFiles({ ...config, version: '../tool' }), /version/)
  assert.throws(() => temporalFiles({ ...config, cli: 'invalid' }), /SHA-256/)
  for (const f of files) writeFileSync(f.path, binary, { mode: 0o700 })
  writeFileSync(join(directory, 'unrelated'), 'not mounted')
  const [cli, server] = files.map((f) => f.target)
  const run = (command, cache) => sandbox(fixture, false, command, undefined, undefined, false, 5000, cache)
  assert.equal(run('test ! -e ' + cli + ' && test ! -e ' + server).status, 0)
  const result = run(
    'set -eu\n' +
      temporalSetup(config) +
      cli +
      '\n' +
      server +
      '\n! touch ' +
      cli +
      '\ntest ! -f /tmp/unrelated',
    config,
  )
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /ready\nready/)
  assert.match(result.output, /Read-only file system/)
  writeFileSync(files[0].path, 'changed')
  const mismatch = run(temporalSetup(config) + 'echo unexpected', config)
  assert.notEqual(mismatch.status, 0)
  assert.match(mismatch.output, /digest mismatch/)
  assert.doesNotMatch(mismatch.output, /unexpected/)
  chmodSync(files[0].path, 0o755)
  assert.throws(() => temporalMounts(config), /unsafe/)
  unlinkSync(files[0].path)
  symlinkSync(files[1].path, files[0].path)
  assert.throws(() => temporalMounts(config), /unsafe/)
})

test('TRX failures, unexecuted tests and missing counters are distinct', () => {
  assert.deepEqual(dotnetCounts('<Counters total="20" executed="17" passed="15" failed="2" />'), {
    selected: 20,
    executed: 17,
    passed: 15,
    failed: 2,
    notRun: 3,
  })
  assert.equal(dotnetCounts('no TRX'), undefined)
  assert.equal(dotnetCounts('<Counters total="2" passed="2" failed="0" />').notRun, null)
  assert.equal(dotnetCounts('<Counters total="0" executed="0" passed="0" failed="0" />').selected, 0)
})

test('A changed check is stale in the UI without rewriting the original receipt', () => {
  const old = { policy: { name: 'policy', command: 'previous', outcome: 'failed', failed: 2 } }
  const shown = displayResults({ id: 'demo-foxtrot' }, old)
  assert.equal(shown.policy.outcome, 'stale')
  assert.match(shown.policy.diagnostic, /configuration changed/)
  assert.equal(shown.policy.failed, 2)
  assert.equal(old.policy.outcome, 'failed')
})
