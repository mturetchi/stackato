import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { samplePolicies } from './samples.mjs'
const root = mkdtempSync(join(tmpdir(), 'stackato-conflicts-'))
process.env.HOME = root
samplePolicies(root)
test.after(() => rmSync(root, { recursive: true, force: true }))
const { save, git, home, source: stackato, profiles, profileFor } = await import('../scripts/core.mjs')
const { setFixtureRepo } = await import('./project-fixture.mjs')
const { plan, conflictSource } = await import('../packages/core/workspace.mjs')
const { repository, sourceOrigin, pushApproved } = await import('../scripts/repository.mjs')
const { previewConflicts, beginMerge, verifyMerge, verifyPendingMerge } =
  await import('../scripts/conflicts.mjs')
const { initialize, refresh } = await import('../scripts/workflows.mjs')
const { verify, gate, recordedCommand, failureSummary, failureNames } =
  await import('../scripts/verification.mjs')
const { context, suggest } = await import('../scripts/memory.mjs')
const { projectPolicy } = await import('../scripts/project-policy.mjs')
const { canCompare, compareRuns, mergeReceipt, mergeReport, recordComparison } =
  await import('../scripts/merge-evidence.mjs')
const { digest, mergeBinding } = await import('../scripts/merge-suite.mjs')
const { proposal, publishApproved } = await import('../packages/core/delivery.mjs')
const id = 'demo-foxtrot',
  repo = join(root, 'checkout'),
  remote = join(root, 'origin.git')
const url = 'https://bitbucket.org/team/app/pull-requests/78'
const target = { workspaceId: 'team', repoId: 'app', prId: 78 }
const text = 'Resolve merge conflicts for this pull request.\n' + url
const source = 'feature/fix',
  destination = 'main'
const name = 'message with spaces.txt'
mkdirSync(home, { recursive: true })
git(root, 'init', '-q', '--bare', remote)
git(root, 'init', '-q', '-b', destination, repo)
git(repo, 'config', 'user.name', 'Fixture')
git(repo, 'config', 'user.email', 'fixture@example.org')
git(repo, 'remote', 'add', 'origin', remote)
setFixtureRepo(id, repo)
function commit(dir, title) {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', title)
  return git(dir, 'rev-parse', 'HEAD')
}
mkdirSync(join(repo, 'tests/sample'), { recursive: true })
writeFileSync(
  join(repo, 'tests/sample/test_example.py'),
  'import unittest\nclass Policy(unittest.TestCase):\n    def test_policy(self): self.assertTrue(True)\nif __name__=="__main__": unittest.main()\n',
)
writeFileSync(join(repo, name), 'base\n')
const base = commit(repo, 'initial')
git(repo, 'branch', source)
writeFileSync(join(repo, name), 'destination\n')
writeFileSync(join(repo, 'independent'), 'incoming\n')
const destinationHead = commit(repo, 'upstream')
git(repo, 'checkout', '-q', source)
writeFileSync(join(repo, name), 'source\n')
const head = commit(repo, 'branch')
git(repo, 'push', '-q', 'origin', source, destination)
writeFileSync(join(repo, name), 'unpublished local edits\n')
const pr = {
  state: 'OPEN',
  source,
  destination,
  id: 78,
  url,
  head,
  base: destinationHead,
  sourceRepo: 'team/app',
  destinationRepo: 'team/app',
}
test('PR conflict requests pin both branches, reject ambiguity and keep ordinary reviews read-only', () => {
  git(repo, 'remote', 'set-url', 'origin', 'git@bitbucket.org:team/app.git')
  try {
    for (const prompt of [text, 'Rezolvă conflictele de merge pentru PR.\n' + url]) {
      const p = plan(id, prompt)
      assert.deepEqual(p.conflictTarget, target)
      assert.equal(p.write, true)
      assert.equal(p.push, false)
      assert.deepEqual(p.allowed, ['build'])
      assert.deepEqual(p.roles, ['orchestrator', 'developer', 'reviewer'])
    }
    assert.ok(plan(id, 'Resolve merge conflicts and push after review.\n' + url).push)
    assert.throws(() => plan(id, 'Resolve merge conflicts.'), /Choose a pull request/)
    assert.throws(() => plan(id, text + ' ' + url), /one complete/)
    assert.throws(() => plan(id, text.replace('/app/', '/other/')), /selected project/)
    assert.throws(() => plan(id, 'Fix all defects.\n' + url), /Review the PR first/)
    for (const prefix of [
      'Review the merge conflicts',
      'Do not resolve merge conflicts',
      'How to resolve merge conflicts?',
    ])
      assert.equal(plan(id, prefix + '\n' + url).write, false)
    const inspect = (changes = {}) =>
      conflictSource(
        { id, target, text },
        () => ({ ...pr, ...changes }),
        () => [head, destinationHead],
      )
    assert.throws(() => inspect({ state: 'MERGED' }), /open PR/)
    assert.throws(() => inspect({ sourceRepo: 'other/app' }), /open PR/)
    assert.throws(() => inspect({ source: 'main' }), /dedicated/)
    assert.throws(() => inspect({ base }), /disagree/)
    assert.deepEqual(inspect().binding.conflicts, [name])
  } finally {
    git(repo, 'remote', 'set-url', 'origin', remote)
  }
})
test('Remote-only tips stay out of the project checkout during preview and assignment', (t) => {
  const fresh = join(root, 'fresh')
  git(root, 'init', '-q', '-b', 'local', fresh)
  git(fresh, 'config', 'user.name', 'Fixture')
  git(fresh, 'config', 'user.email', 'fixture@example.org')
  git(fresh, 'remote', 'add', 'origin', remote)
  git(fresh, 'commit', '--allow-empty', '-qm', 'local baseline')
  const fix = {
    merge: true,
    sameBranch: true,
    target,
    head,
    destinationHead,
    source,
    destination,
    origin: sourceOrigin(fresh, source, destination),
    conflicts: [name],
  }
  setFixtureRepo(id, fresh)
  t.after(() => setFixtureRepo(id, repo))
  const before = git(fresh, 'show-ref')
  assert.deepEqual(previewConflicts(fresh, fix), [name])
  const info = repository(id, fresh, head, { prFix: fix })
  beginMerge(info)
  assert.equal(git(info.workspace, 'rev-parse', 'MERGE_HEAD'), destinationHead)
  // Exercise the same context call that must succeed before intake can route.
  const card = 't_intake'
  info.cards = { [card]: 'orchestrator' }
  info.action = 'task'
  info.request = text
  info.intent = { allowed: ['build'], resolveConflicts: true }
  initialize(info)
  const profile = profileFor('orchestrator')
  const folder = join(profiles, profile, 'skills', profile)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Route this fixture.')
  const note = suggest(info, name, 'Preserve the source behavior.')
  const record = JSON.parse(readFileSync(join(home, 'memory', id, note + '.json'), 'utf8'))
  assert.equal(record.blob, git(repo, 'rev-parse', head + ':' + name))
  assert.deepEqual(context(info).staleSources, [name])
  const actor = { role: 'orchestrator', card, run: 1 }
  const received = JSON.parse(
    execFileSync(process.execPath, [join(stackato, 'scripts/worker.mjs')], {
      encoding: 'utf8',
      input: JSON.stringify({ id, root: info.workspace, actor, name: 'context', args: {} }),
    }),
  )
  verifyPendingMerge(info)
  assert.throws(
    () => verifyPendingMerge({ ...info, remediation: { ...fix, destinationHead: base } }),
    /pending merge/,
  )
  assert.equal(received.revision, head)
  assert.deepEqual(received.routing.allowed, ['build'])
  assert.equal(received.reviewFix.destinationHead, destinationHead)
  assert.deepEqual(received.reviewFix.conflicts, [name])
  assert.deepEqual(received.staleSources, [name])
  assert.equal(git(fresh, 'show-ref'), before)
  assert.equal(git(fresh, 'status', '--porcelain'), '')
  assert.equal(git(fresh, 'rev-list', '--all', '--count'), '1')
})

test('Identical, merged and clean branches stop before assignment', () => {
  for (const destinationHead of [base, head])
    assert.throws(() => previewConflicts(repo, { head, destinationHead }), /No merge conflicts/)
})
test('TRX extraction separates infrastructure from assertions and withholds raw parameters and messages', () => {
  const path = join(root, 'fixture.trx')
  const extract = (message) => {
    writeFileSync(
      path,
      `<TestRun xmlns="urn:test">
  <Results><UnitTestResult testId="123" testName="Example.Case(privateArgument)" outcome="Failed">
  <Output><ErrorInfo><Message>${message}</Message><StackTrace>privatePath</StackTrace></ErrorInfo></Output>
  </UnitTestResult></Results>
  <ResultSummary outcome="Failed"><Counters total="1" executed="1" passed="0" failed="1"/></ResultSummary></TestRun>`,
    )
    const raw = execFileSync('python3', ['-I', join(stackato, 'scripts/merge-trx.py'), path], {
      encoding: 'utf8',
    })
    assert.doesNotMatch(raw, /private/)
    return JSON.parse(raw).rows[0]
  }
  const original = extract('private assertion')
  const script = failureSummary('exitcode=1\n  grep -m 2 private /dev/null || true').replace(
    '/tmp/results/run.trx',
    path,
  )
  const diagnostic = execFileSync('/bin/bash', ['-c', script], { encoding: 'utf8' })
  assert.deepEqual(failureNames(diagnostic, 1), ['Example.Case'])
  assert.equal(failureNames(diagnostic, 2), undefined)
  assert.doesNotMatch(diagnostic, /private/)
  assert.equal(original[1], 'fail')
  assert.equal(original[2], 'Example.Case')
  const changed = extract('other private assertion')
  assert.equal(original[0], changed[0])
  assert.notEqual(original[3], changed[3])
  assert.equal(extract('The test timed out')[1], 'infra')
  assert.equal(extract('Could not download dependencies')[1], 'infra')
})
test('Merge comparison rejects incomplete evidence, new failures, timeouts and missing shared cases', () => {
  const binding = { checks: [{ name: 'suite' }], revisions: ['merge', 'source', 'destination'] }
  const runs = fixtureRuns(binding)
  const compare = () => compareRuns(binding, runs)
  assert.equal(compare().status, 'known')
  assert.equal(compare().known.length, 2)
  runs[1].rows[0][3] = digest('other diagnostic')
  assert.equal(compare().status, 'blocked')
  runs[1].rows[0][3] = digest('error')
  runs[2].rows[1][0] = digest('different skipped case')
  assert.equal(compare().status, 'blocked')
  for (const r of runs) r.rows[0][1] = 'infra'
  assert.equal(compare().blockers[0].reason, 'Infrastructure or timeout')
  for (const r of runs) r.rows[0][1] = 'fail'
  runs[0].rows[2][0] = digest('different test')
  assert.ok(compare().blockers.some((b) => b.reason.includes('missing')))
  runs[0].executed = 0
  assert.throws(compare, /incomplete/i)
  assert.throws(() => compareRuns(binding, runs.slice(1)), /Missing/)
})
function fixtureRuns(binding) {
  return binding.revisions.map((revision) => ({
    binding: digest(binding),
    revision,
    check: binding.checks[0].name,
    status: 1,
    total: 3,
    executed: 2,
    passed: 1,
    failed: 1,
    at: new Date().toISOString(),
    rows: [
      [digest('first'), 'fail', 'Existing', digest('error')],
      [digest('skip'), 'skip', 'Disabled', digest('reason')],
      [digest('third'), 'pass'],
    ],
  }))
}
test('A removed PR test needs an exact passing replay and cannot hide a changed failure', () => {
  const binding = { checks: [{ name: 'suite' }], revisions: ['candidate', 'original'] }
  const runs = fixtureRuns(binding)
  const original = runs[1].rows[2]
  runs[0].rows[2] = [digest('replacement'), 'pass']
  assert.equal(compareRuns(binding, runs).status, 'blocked')
  const replay = {
    ...runs[0],
    replay: { source: 'original', file: 'Tests/MainTests.cs', test: 'Main.Original' },
    status: 0,
    passed: 1,
    failed: 0,
    executed: 1,
    total: 1,
    rows: [original],
  }
  const report = compareRuns(binding, runs, [replay])
  assert.equal(report.status, 'known')
  assert.equal(report.replayed[0].test, 'Main.Original')
  for (const bad of [
    { revision: 'other' },
    { rows: [runs[0].rows[2]] },
    { rows: [[digest('other'), 'pass']] },
    { passed: 0 },
    { replay: { source: 'changed' } },
  ])
    assert.throws(() => compareRuns(binding, runs, [{ ...replay, ...bad }]))
  assert.throws(() => compareRuns(binding, runs, [replay, replay]))
  runs[0].rows[0][3] = digest('new error')
  assert.equal(compareRuns(binding, runs, [replay]).status, 'blocked')
})
test('Technical review of identical failures is independent and cannot trigger automatic delivery', () => {
  const fix = {
    merge: true,
    sameBranch: true,
    target,
    head,
    destinationHead,
    source,
    destination,
    origin: sourceOrigin(repo, source, destination),
    conflicts: [name],
  }
  const info = repository(id, repo, head, { prFix: fix })
  const card = 't_comparison',
    actor = { role: 'reviewer', card, run: 12 }
  info.cards = { [card]: 'developer' }
  info.push = true
  beginMerge(info)
  writeFileSync(join(info.workspace, name), 'source and destination\n')
  const sha = commit(info.workspace, 'resolve both sides')
  initialize(info)
  const policy = projectPolicy(id),
    original = policy.checks
  try {
    policy.checks = { suite: { dotnet: 'Example.csproj' } }
    const state = refresh(info, false)
    const fingerprint = state.fingerprint
    const developer = { card, run: 11, role: 'developer' }
    state.results.suite = {
      command: recordedCommand(policy.checks.suite, info),
      ...developer,
      outcome: 'failed',
      selected: 0,
      fingerprint,
    }
    assert.equal(canCompare(info, state, developer), false)
    state.results.suite.selected = 3
    assert.equal(canCompare(info, state, developer), true)
    const binding = mergeBinding(info)
    const runs = fixtureRuns(binding)
    const proof = recordComparison(info, runs)
    state.handoff = { card, run: 11, fingerprint, merge: true }
    assert.throws(() => gate(info, state, actor), /inspect/)
    state.results.suite = mergeReceipt(info, state, actor, 'suite').receipt
    assert.throws(() => gate(info, state, { ...actor, run: 13 }), /inspect/)
    assert.equal(gate(info, state, actor).digest, proof.digest)
    const policies = join(home, 'project-policies.json')
    const previous = JSON.parse(readFileSync(policies, 'utf8'))
    const stateFile = join(info.workspace, '../state.json')
    save(policies, { ...previous, [id]: policy })
    save(stateFile, state)
    const worker = (kind, name, args = {}) =>
      JSON.parse(
        execFileSync(process.execPath, [join(stackato, 'scripts/worker.mjs')], {
          input: JSON.stringify({ id, root: info.workspace, actor, kind, name, args }),
          encoding: 'utf8',
        }),
      )
    try {
      assert.equal(worker('operation', 'check', { check: 'suite' }).receipt.comparison, proof.digest)
      worker('before', 'kanban_complete', {
        metadata: {
          verdict: 'approve',
          business: 'Confirmed both behaviors.',
          implementation: 'Checked the resolution.',
          documentation: 'Documentation matches.',
          consumers: 'Checked existing callers.',
        },
      })
      assert.equal(JSON.parse(readFileSync(stateFile)).approval, undefined)
      worker('after', 'kanban_complete')
      const completed = JSON.parse(readFileSync(stateFile))
      assert.equal(completed.approval.comparison, proof.digest)
      assert.equal(completed.approval.commit, sha)
      assert.equal(completed.delivery, undefined)
      state.approval = completed.approval
    } finally {
      save(policies, previous)
    }
    const cards = [{ card, status: 'done' }]
    const plan = proposal(info, state, cards)
    assert.equal(plan.comparison, proof.digest)
    assert.throws(() => pushApproved(info, state, card, source, () => pr), /acceptance/)
    const publish = (acceptComparison, destination = 'pr') =>
      publishApproved(info, cards, { confirm: true, digest: plan.digest, destination, acceptComparison })
    assert.throws(() => publish(), /acceptance/)
    assert.throws(() => publish(digest('changed')), /acceptance/)
    assert.throws(() => publish(proof.digest, 'branch'), /acceptance/)
    assert.equal(git(remote, 'rev-parse', source), head)
    runs[2].rows[0][3] = digest('different')
    assert.equal(recordComparison(info, runs).status, 'blocked')
    assert.throws(() => gate(info, state, actor), /complete evidence/)
    assert.throws(() => publish(proof.digest), /complete evidence/)
    runs[2].rows[0][3] = digest('error')
    assert.equal(recordComparison(info, runs).digest, proof.digest)
    assert.equal(pushApproved(info, state, card, source, () => pr, proof.digest).commit, sha)
    assert.equal(git(remote, 'rev-parse', source), sha)
    assert.equal(git(remote, 'rev-parse', destination), destinationHead)
    git(remote, 'update-ref', 'refs/heads/' + source, head)
    policy.checks.suite.filter = 'Other'
    assert.equal(mergeReport(info).status, 'stale')
    assert.throws(() => gate(info, state, state.approval), /complete evidence/)
  } finally {
    policy.checks = original
  }
})

test('Fix findings requires the original assessment, independent QA, review and manual delivery', async () => {
  const { prepareQA } = await import('../packages/core/fix-verification.mjs')
  const { assess, recordAssessment } = await import('../scripts/quality.mjs')
  const findings = [
    { title: 'Example issue', location: 'example:12', problem: 'Missing edge case', severity: 'medium' },
  ]
  const fix = {
    sameBranch: true,
    target,
    head,
    source,
    destination,
    origin: sourceOrigin(repo, source, destination),
    count: 1,
    findings,
    digest: digest(findings),
  }
  const info = repository(id, repo, head, { prFix: fix })
  const card = 't_fixqa',
    dev = { card, role: 'developer', run: 11 },
    qa = { card, role: 'qa', run: 12 },
    reviewer = { card, role: 'reviewer', run: 13 }
  info.cards = { [card]: 'developer' }
  info.workflow = 'fix-bug'
  info.pilot = { version: 1, fromReview: true, deep: true }
  writeFileSync(join(info.workspace, name), 'fixed example')
  const sha = commit(info.workspace, 'correct example')
  initialize(info)
  const policy = projectPolicy(id),
    original = policy.checks
  try {
    policy.checks = { suite: { dotnet: 'Example.csproj' } }
    const state = refresh(info, false),
      fingerprint = state.fingerprint
    state.results.suite = {
      command: recordedCommand(policy.checks.suite, info),
      name: 'suite',
      ...dev,
      outcome: 'failed',
      selected: 3,
      fingerprint,
    }
    const data = {
      evidence: [{ id: 'AC1', proof: 'Checked consumer behavior.' }],
      reassessment: [{ id: 'PR1', status: 'fixed', proof: 'Covered by a regression test.' }],
      impact: 'One consumer verified.',
      adversarial: 'Replayed the original failure.',
      findings: [],
    }
    const binding = mergeBinding(info)
    assert.equal(
      canCompare(info, { ...state, results: { suite: { ...state.results.suite, command: 'stale' } } }, dev),
      false,
    )
    assert.deepEqual(binding.revisions, [sha, head])
    const runs = fixtureRuns(binding)
    assert.throws(() => prepareQA(info, state, dev, data), /pending/)
    const changed = structuredClone(runs)
    changed[0].rows[0][3] = digest('new error')
    assert.equal(recordComparison(info, changed).status, 'blocked')
    assert.throws(() => prepareQA(info, state, dev, data), /new or missing/)
    const proof = recordComparison(info, runs)
    assert.equal(proof.kind, 'fix')
    assert.throws(() => prepareQA(info, state, dev, data), /probe/)
    state.probe = { run: dev.run, fingerprint }
    assert.throws(() => prepareQA(info, state, dev, { ...data, reassessment: [] }), /PR1/)
    Object.assign(state, prepareQA(info, state, dev, data))
    assert.equal(state.quality.next, 'qa')
    assert.throws(() => gate(info, state, reviewer), /independent QA/)
    assert.throws(() => gate(info, state, qa), /inspect/)
    state.results.suite = mergeReceipt(info, state, qa, 'suite').receipt
    assert.throws(() => assess(info, state, qa, data, 2), /probe/)
    state.probe = { run: qa.run, fingerprint, selected: 1 }
    const returned = structuredClone(state)
    assess(info, returned, qa, { ...data, reassessment: [{ ...data.reassessment[0], status: 'open' }] }, 2)
    recordAssessment(returned, qa, 'kanban_request_review')
    assert.equal(returned.fixComparison, undefined)
    assert.equal(assess(info, state, qa, data, 2).next, 'reviewer')
    recordAssessment(state, qa, 'kanban_request_review')
    assert.throws(() => gate(info, state, reviewer), /inspect/)
    state.results.suite = mergeReceipt(info, state, reviewer, 'suite').receipt
    state.probe = { run: reviewer.run, fingerprint }
    assert.equal(assess(info, state, reviewer, data, 2).next, 'approve')
    recordAssessment(state, reviewer, 'kanban_complete')
    state.approval = { ...reviewer, fingerprint, commit: sha, comparison: proof.digest }
    assert.equal(gate(info, state, state.approval).digest, proof.digest)
    assert.equal(proposal(info, state, [{ card, status: 'done' }]).comparison, proof.digest)
    assert.throws(() => pushApproved(info, state, card, source, () => pr), /acceptance/)
    recordComparison(info, changed)
    assert.throws(() => gate(info, state, state.approval), /no longer matches/)
    assert.equal(git(remote, 'rev-parse', source), head)
  } finally {
    policy.checks = original
  }
})
test('Only a clean reviewed merge of both pinned tips can update the source branch', () => {
  const fix = {
    merge: true,
    sameBranch: true,
    target,
    head,
    destinationHead,
    source,
    destination,
    origin: sourceOrigin(repo, source, destination),
    conflicts: [name],
  }
  const info = repository(id, repo, head, { prFix: fix })
  const card = 't_fix'
  info.cards = { [card]: 'developer' }
  const cwd = info.workspace
  beginMerge(info)
  initialize(info)
  assert.equal(git(cwd, 'rev-parse', 'MERGE_HEAD'), destinationHead)
  assert.equal(git(cwd, 'diff', '--name-only', '--diff-filter=U'), name)
  assert.throws(() => verifyMerge(info), /Finish the merge/)
  commit(cwd, 'unresolved markers')
  assert.throws(() => verifyPendingMerge(info), /pending merge/)
  assert.throws(() => verifyMerge(info), /markers/)
  writeFileSync(join(cwd, name), 'destination and source\n')
  writeFileSync(join(cwd, 'unrelated'), 'unrelated\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '--amend', '-qm', 'unrelated')
  assert.throws(() => verifyMerge(info), /limited/)
  git(cwd, 'rm', '-q', 'unrelated')
  git(cwd, 'commit', '--amend', '-qm', 'resolve')
  writeFileSync(join(cwd, name), 'source and destination\n')
  const sha = commit(cwd, 'correction')
  verifyMerge(info)
  assert.equal(readFileSync(join(cwd, 'independent'), 'utf8'), 'incoming\n')
  const state = refresh(info, false)
  const actor = { role: 'reviewer', card, run: 5 }
  assert.throws(() => gate(info, state, actor), /Missing/)
  state.results.policy = verify(info, 'policy', actor).receipt
  gate(info, state, actor)
  state.approval = { ...actor, commit: sha, fingerprint: state.fingerprint }
  const candidate = proposal(info, state, [{ card, status: 'done' }])
  assert.equal(candidate.pr.source, source)
  const push = (changes = {}) => pushApproved(info, state, card, source, () => ({ ...pr, ...changes }))
  assert.throws(() => push({ base }), /destination changed/)
  assert.throws(() => push({ state: 'DECLINED' }), /changed or closed/)
  git(remote, 'update-ref', 'refs/heads/' + destination, base)
  assert.throws(() => push(), /destination branch moved/)
  git(remote, 'update-ref', 'refs/heads/' + destination, destinationHead)
  assert.equal(push().commit, sha)
  assert.equal(git(remote, 'rev-parse', source), sha)
  assert.equal(git(remote, 'rev-parse', destination), destinationHead)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head)
  assert.equal(readFileSync(join(repo, name), 'utf8'), 'unpublished local edits\n')
  git(cwd, 'reset', '--hard', head)
  writeFileSync(join(cwd, name), 'fake merge\n')
  commit(cwd, 'squash')
  assert.throws(() => verifyMerge(info), /merge commit/)
})
