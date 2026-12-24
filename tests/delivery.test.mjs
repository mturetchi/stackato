import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = mkdtempSync(join(tmpdir(), 'delivery-'))
process.env.HOME = root
test.after(() => rmSync(root, { recursive: true, force: true }))
const { git, save, registry, home } = await import('../scripts/core.mjs')
const { repository } = await import('../scripts/repository.mjs')
const { initialize, refresh, file } = await import('../scripts/workflows.mjs')
const { verify } = await import('../scripts/verification.mjs')
const { proposal, publishApproved, checkSource } = await import('../packages/core/delivery.mjs')

test('Post-review publication pins the reviewer, Git candidate, destination and checks', () => {
  const repo = join(root, 'repo'),
    remote = join(root, 'origin.git')
  mkdirSync(repo)
  mkdirSync(home, { recursive: true })
  git(root, 'init', '--bare', '-q', remote)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.org')
  git(repo, 'remote', 'add', 'origin', remote)
  const id = 'hermes-style'
  save(registry, { [id]: { repo } })
  mkdirSync(join(repo, 'tests/engineering'), { recursive: true })
  writeFileSync(
    join(repo, 'tests/engineering/test_policy.py'),
    'import unittest\nclass Policy(unittest.TestCase):\n    def test_policy(self): self.assertTrue(True)\nif __name__=="__main__": unittest.main()\n',
  )
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'initial')
  const base = git(repo, 'rev-parse', 'HEAD')
  const info = repository(id, repo, base, {})
  const card = 't_developer',
    cards = [{ card, status: 'done' }]
  info.cards = { [card]: 'developer' }
  const cwd = info.workspace
  writeFileSync(join(cwd, 'approved'), 'example')
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-qm', 'review me')
  initialize(info)
  const state = refresh(info, false)
  const commit = git(cwd, 'rev-parse', 'HEAD')
  const actor = { role: 'reviewer', card, run: 3 }
  assert.equal(proposal(info, state, cards), undefined)
  state.approval = { ...actor, commit, fingerprint: state.fingerprint }
  assert.throws(() => proposal(info, state, cards), /check/)
  state.results.policy = verify(info, 'policy', actor).receipt
  assert.equal(state.results.policy.outcome, 'passed')
  save(file(info, 'state.json'), state)
  const plan = proposal(info, state, cards)
  assert.equal(plan.count, 1)
  const input = { digest: plan.digest, confirm: true, destination: 'branch' }
  assert.throws(() => publishApproved(info, cards, { ...input, destination: 'pr' }))
  assert.throws(() => publishApproved(info, cards, { ...input, confirm: false }))
  assert.throws(() => publishApproved(info, cards, { ...input, digest: 'c'.repeat(64) }))
  assert.throws(() => publishApproved(info, [{ card, status: 'running' }], input))
  git(repo, 'remote', 'set-url', 'origin', join(root, 'another.git'))
  assert.throws(() => publishApproved(info, cards, input))
  git(repo, 'remote', 'set-url', 'origin', remote)
  writeFileSync(join(cwd, 'dirty'), 'change')
  assert.throws(() => publishApproved(info, cards, input))
  unlinkSync(join(cwd, 'dirty'))
  assert.equal(git(remote, 'branch', '--list'), '')
  const delivered = publishApproved(info, cards, input)
  assert.equal(delivered.status, 'pushed')
  assert.equal(git(remote, 'rev-parse', 'refs/heads/' + info.branch), commit)
  assert.throws(() => publishApproved(info, cards, input))
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base)
  const target = { workspaceId: 'demo', repoId: 'app', prId: 1 }
  const pr = { id: 1, url: 'https://bitbucket.org/demo/app/pull-requests/1', source: 'topic' }
  const metadata = {
    ...pr,
    destination: 'main',
    sourceRepo: 'demo/app',
    destinationRepo: 'demo/app',
    state: 'OPEN',
    head: base,
  }
  info.remediation = { target }
  git(repo, 'push', 'origin', base + ':refs/heads/topic')
  checkSource(info, { ...plan, pr }, () => metadata)
  for (const change of [
    { state: 'MERGED' },
    { head: commit },
    { sourceRepo: 'fork/app' },
    { source: 'another' },
    { destination: 'topic' },
  ]) {
    assert.throws(() => checkSource(info, { ...plan, pr }, () => ({ ...metadata, ...change })))
  }
  git(repo, 'push', 'origin', commit + ':refs/heads/topic')
  assert.throws(() => checkSource(info, { ...plan, pr }, () => metadata), /moved/)
})
