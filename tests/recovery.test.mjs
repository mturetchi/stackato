import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, save } from '../scripts/core.mjs'
import { recoveryOffer, recoveryChecks } from '../scripts/recovery.mjs'
import { required, gate, verify } from '../scripts/verification.mjs'
import { rework } from '../packages/contracts/index.ts'
import { gzipSync } from 'node:zlib'

test('Local recovery is scoped to the blocked run, clean commit, project and test digest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'repo')
  mkdirSync(workspace)
  git(workspace, 'init', '-q')
  git(
    workspace,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-qm',
    'initial',
    '--allow-empty',
  )
  const info = { workspace, id: 'synthetic', mode: 'worktree', cards: { t_1: 'developer' } }
  const card = 't_1',
    run = 6,
    fingerprint = '1'.repeat(64)
  const draft = {
    project: info.id,
    commit: git(workspace, 'rev-parse', 'HEAD'),
    card,
    run,
    fingerprint,
    scope: ['Safe recovery.'],
    dotnet: 'tests/Synthetic',
    filter: 'Critical_',
    expected: 9,
    patch: gzipSync('fixture').toString('base64'),
  }
  const path = join(dir, 'recovery-6.json')
  save(path, draft)
  assert.equal(recoveryOffer(info, card, 7, fingerprint), undefined)
  assert.throws(() => recoveryOffer(info, card, run, 'a'.repeat(64)))
  assert.throws(() => recoveryOffer({ ...info, id: 'other' }, card, run, fingerprint))
  assert.throws(() => recoveryOffer(info, 't_2', run, fingerprint))
  const proposal = recoveryOffer(info, card, run, fingerprint)
  assert.equal(proposal.patch, undefined)
  const body = { push: false, confirm: true, run, fingerprint, recoveryDigest: proposal.digest }
  assert.deepEqual(rework.parse(body), body)
  assert.throws(() => rework.parse({ ...body, patch: draft.patch }))
  assert.deepEqual(required(info.id, info), [])
  writeFileSync(join(workspace, 'extra'), 'changed')
  assert.throws(() => recoveryOffer(info, card, run, fingerprint))
  info.recovery = { ...proposal, card, run }
  assert.deepEqual(required(info.id, info), ['recovery'])
  const actor = { card, role: 'reviewer', run: 8 }
  const { receipt } = verify(info, 'recovery', actor)
  assert.equal(receipt.outcome, 'failed')
  assert(!receipt.command.includes(draft.patch))
  const state = {
    fingerprint: receipt.fingerprint,
    results: { recovery: { ...receipt, outcome: 'passed', status: 0, selected: 8 } },
  }
  assert.throws(() => gate(info, state, actor))
  state.results.recovery.selected = 9
  gate(info, state, actor)
  assert.throws(() => gate(info, state, { ...actor, run: 9 }))
  save(path, { ...draft, expected: 1 })
  assert.throws(() => recoveryChecks(info))
  save(path, { ...draft, dotnet: 'tests/../outside' })
  assert.throws(() => recoveryChecks(info))
})
