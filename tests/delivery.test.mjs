import { samplePolicies } from './samples.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = mkdtempSync(join(tmpdir(), 'delivery-'))
process.env.HOME = root
samplePolicies(root)
test.after(() => rmSync(root, { recursive: true, force: true }))
const { setFixtureRepo } = await import('./project-fixture.mjs')
const { git, save, home } = await import('../scripts/core.mjs')
const { repository, sourceOrigin, pushApproved } = await import('../scripts/repository.mjs')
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
  const id = 'demo-foxtrot'
  setFixtureRepo(id, repo)
  mkdirSync(join(repo, 'tests/sample'), { recursive: true })
  writeFileSync(
    join(repo, 'tests/sample/test_example.py'),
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

test('Fix findings commits to the PR branch in isolation and only advances its reviewed remote tip', () => {
  const repo = join(root, 'with-local-changes')
  const remote = join(root, 'pr.git')
  const id = 'demo-foxtrot'
  const source = 'feature/SAMPLE-13'
  const destination = 'development'
  const ref = 'refs/heads/' + source
  const target = { workspaceId: 'demo', repoId: 'app', prId: 78 }
  const url = 'https://bitbucket.org/demo/app/pull-requests/78'
  mkdirSync(home, { recursive: true })
  mkdirSync(join(repo, 'tests/sample'), { recursive: true })
  setFixtureRepo(id, repo)
  git(root, 'init', '--bare', '-q', remote)
  git(repo, 'init', '-q', '-b', source)
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.org')
  git(repo, 'remote', 'add', 'origin', remote)
  writeFileSync(
    join(repo, 'tests/sample/test_example.py'),
    'import unittest\nclass Policy(unittest.TestCase):\n    def test_policy(self): self.assertTrue(True)\nif __name__=="__main__": unittest.main()\n',
  )
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'reviewed head')
  const head = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'push', '-q', 'origin', source)
  git(repo, 'commit', '--allow-empty', '-qm', 'unpublished local work')
  const local = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'draft'), 'mine')
  git(repo, 'add', 'draft')
  const prFix = {
    sameBranch: true,
    source,
    destination,
    head,
    target,
    origin: sourceOrigin(repo, source, destination),
  }
  assert.throws(() => sourceOrigin(repo, 'main', destination))
  assert.throws(() => sourceOrigin(repo, source, source))
  assert.throws(() => repository(id, repo, head, { prFix, branch: 'another' }))
  const info = repository(id, repo, head, { prFix, push: true })
  const card = 't_developer'
  const cards = [{ card, status: 'done' }]
  info.cards = { [card]: 'developer' }
  const cwd = info.workspace
  assert.equal(git(cwd, 'branch', '--show-current'), source)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), head)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  initialize(info)
  writeFileSync(join(cwd, 'fix'), 'reviewed fix')
  git(cwd, 'add', 'fix')
  git(cwd, 'commit', '-qm', 'fix findings')
  const commit = git(cwd, 'rev-parse', 'HEAD')
  const state = refresh(info, false)
  const actor = { role: 'reviewer', card, run: 4 }
  const metadata = {
    id: target.prId,
    url,
    state: 'OPEN',
    source,
    destination,
    head,
    sourceRepo: 'demo/app',
    destinationRepo: 'demo/app',
  }
  const push = (changes = {}) =>
    pushApproved(info, state, card, info.branch, () => ({ ...metadata, ...changes }))
  assert.throws(() => push(), /approval/)
  state.approval = { ...actor, commit, fingerprint: state.fingerprint }
  state.results.policy = verify(info, 'policy', actor).receipt
  save(file(info, 'state.json'), state)
  const plan = proposal(info, state, cards)
  assert.equal(plan.branch, source)
  assert.deepEqual(plan.pr, { id: 78, source, url })
  assert.throws(
    () => publishApproved(info, cards, { confirm: true, digest: plan.digest, destination: 'branch' }),
    /original PR/,
  )
  assert.throws(() => push({ state: 'DECLINED' }), /changed or closed/)
  assert.throws(() => push({ destination: 'other' }), /changed or closed/)
  assert.throws(() => push({ source: 'other' }), /changed or closed/)
  assert.throws(() => push({ head: local }), /changed or closed/)
  assert.throws(() => pushApproved(info, state, card, 'other'), /destination/)
  git(repo, 'push', '-q', 'origin', source)
  assert.throws(() => push(), /source moved/)
  assert.equal(git(remote, 'rev-parse', ref), local)
  git(remote, 'update-ref', ref, head, local)
  const delivered = push()
  assert.equal(delivered.branch, source)
  assert.equal(delivered.prUrl, url)
  assert.equal(git(remote, 'rev-parse', ref), commit)
  assert.equal(git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads'), ref)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), local)
  assert.equal(git(repo, 'status', '--porcelain'), 'A  draft')
})

test('A single user finding follows only an open source or a verified merged destination', async () => {
  const { reportedSource } = await import('../packages/core/workspace.mjs')
  const { startQuality } = await import('../scripts/quality.mjs')
  const repo = join(root, 'reported')
  const id = 'demo-echo'
  mkdirSync(home, { recursive: true })
  git(root, 'init', '-q', '-b', 'development', repo)
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.org')
  git(repo, 'remote', 'add', 'origin', 'git@bitbucket.org:team/app.git')
  setFixtureRepo(id, repo)
  const commit = () => {
    git(repo, 'commit', '-qm', 'example', '--allow-empty')
    return git(repo, 'rev-parse', 'HEAD')
  }
  const before = commit(),
    head = commit(),
    merged = commit()
  const target = { workspaceId: 'team', repoId: 'app', prId: 78 }
  const text = 'Blockers\nSampleHandler.cs:42 — Only one event persisted.\nPlease solve it.'
  const pr = {
    id: 78,
    url: 'https://bitbucket.org/team/app/pull-requests/78',
    source: 'SAMPLE-13',
    destination: 'development',
    sourceRepo: 'team/app',
    destinationRepo: 'team/app',
    state: 'OPEN',
    head: head.slice(0, 12),
    base: before.slice(0, 12),
  }
  const check = (changes = {}, tips = [head, before]) =>
    reportedSource(
      { id, target, text },
      () => ({ ...pr, ...changes }),
      () => tips,
      () => {},
    )
  const open = check()
  assert.equal(open.binding.head, head)
  assert.equal(open.binding.sameBranch, true)
  assert.equal(open.findings.length, 1)
  assert.equal(open.findings[0].location, 'SampleHandler.cs:42')
  assert.throws(() => check({ state: 'DECLINED' }))
  assert.throws(() => check({ sourceRepo: 'fork/app' }))
  assert.throws(() => check({}, [merged, before]))
  assert.throws(() => check({ state: 'MERGED' }, [undefined, before]), /merge history/)
  const after = check({ state: 'MERGED' }, [undefined, merged])
  assert.equal(after.binding.head, merged)
  assert.equal(after.binding.sameBranch, false)
  const quality = startQuality({
    pilot: { fromReview: true, deep: true },
    head: merged,
    remediation: { ...after.binding, findings: after.findings },
  })
  assert.equal(quality.findings[0].role, 'user')
  assert.equal(quality.findings[0].status, 'open')
})
