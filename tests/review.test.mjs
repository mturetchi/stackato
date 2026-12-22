import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../scripts/core.mjs'
import { intent } from '../scripts/routing.mjs'
import {
  openPullRequests,
  reviewRemote,
  reviewSnapshot,
  targetFor,
  ReviewError,
  requiresComparison,
} from '../scripts/review.mjs'
import { resume } from '../packages/core/assignments.mjs'

const url = 'https://bitbucket.org/team/project/pull-requests/39'
function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), 'stackato-pr-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'remote', 'add', 'origin', 'git@ssh.bitbucket.org:team/project.git')
  git(repo, 'config', 'user.name', 'Stackato Test')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  const commit = (file, body) => {
    writeFileSync(join(repo, file), body)
    git(repo, 'add', '-f', '--', file)
    git(repo, 'commit', '-qm', 'fixture')
    return git(repo, 'rev-parse', 'HEAD')
  }
  const base = commit('file', 'old\n')
  git(repo, 'switch', '-qc', 'feature')
  commit('file', 'edited\n')
  const head = commit('new', 'new\n')
  git(repo, 'switch', '-q', 'main')
  const destination = commit('main-only', 'different\n')
  const pr = {
    url,
    id: 39,
    state: 'OPEN',
    source: 'feature',
    destination: 'main',
    diff: execFileSync('git', ['diff', base, head], { cwd: repo, encoding: 'utf8' }),
  }
  const target = targetFor(repo, url)
  function snapshot(change = {}) {
    return reviewSnapshot(
      'example',
      repo,
      target,
      {},
      () => ({ ...pr, ...change }),
      (dir, remote, src, dst) => {
        assert.equal(remote, 'git@ssh.bitbucket.org:team/project.git')
        git(dir, 'fetch', '--quiet', repo, src + ':refs/heads/candidate', dst + ':refs/heads/destination')
      },
      join(repo, 'copies'),
    )
  }
  return { repo, base, head, destination, target, snapshot }
}

test('Bitbucket reviews use the MCP comparison, including new files and diverged branches', (t) => {
  const { repo, base, head, destination, snapshot } = fixture(t)
  const info = snapshot()
  assert.equal(info.head, head)
  assert.equal(info.baseline, base)
  assert.equal(info.comparison.destinationHead, destination)
  assert.equal(info.comparison.files, 2)
  assert.equal(git(info.workspace, 'remote'), '')
  assert.equal(git(info.workspace, 'show', ':file'), 'old')
  assert.equal(readFileSync(join(info.workspace, 'file'), 'utf8'), 'edited\n')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), destination)
  assert.equal(info.write, false)
})
test('Reject ambiguous, cross-project, missing, stale, closed and unsafe comparisons', (t) => {
  const { repo, snapshot, target } = fixture(t)
  assert.equal(target.prId, 39)
  for (const bad of [
    url.replace('team', 'other'),
    url + ' ' + url,
    url + 'extra',
    url.replace('https:', 'http:'),
  ])
    assert.throws(() => targetFor(repo, bad))
  for (const input of [
    { url: 'elsewhere' },
    { id: 32 },
    { state: 'MERGED' },
    { diff: '' },
    { diff: 'truncated' },
    { head: '1234567' },
    { source: '../bad' },
    { source: 'main' },
  ])
    assert.throws(() => snapshot(input), ReviewError)
  assert.throws(() => resume({ request: url }, { status: 'blocked' }), /no verified PR diff/)
  for (const prefix of ['Review the latest changes.', 'Verifică acest PR.', '']) {
    const plan = intent('example', { repo }, prefix + ' ' + url)
    assert.deepEqual(plan.allowed, ['review-change'])
    assert.equal(plan.write, false)
    assert.equal(plan.push, false)
  }
})

import { buildReport, postFinding } from '../packages/core/reports.mjs'
import { createHash } from 'node:crypto'

function complete(t) {
  const { repo, snapshot, head, destination, base, target } = fixture(t)
  const info = snapshot()
  const dir = join(repo, 'receipts')
  const stamp = Date.parse('2026-12-22T14:31:52Z')
  const evidence = {
    revision: head,
    base,
    comparison_sha256: info.comparison.sha256,
    fingerprint: 'recorded',
    verdict: 'changes-required',
    business: 'Rule 1',
  }
  const report = {
    at: stamp + 9000,
    data: {
      ...evidence,
      findings: [
        {
          area: 'documentation',
          location: 'file:1',
          finding: 'The policy is missing. Add it to the reference.',
          severity: 'medium',
        },
        {
          location: 'other:12',
          title: 'Bad contract',
          finding: 'A consumer will fail.',
          suggestion: 'Fix consumer.',
        },
      ],
      checks: ['Policy passed'],
      unverified: ['Runtime not installed'],
    },
  }
  const reviewer = { at: stamp, data: evidence }
  const load = () => ({
    ...info,
    cards: [{ status: 'done', project: info.id }],
    review: buildReport(info, { fingerprint: 'recorded' }, reviewer, report, dir),
  })
  const diff = execFileSync('git', ['diff', base, head], { cwd: repo, encoding: 'utf8' })
  assert.equal(createHash('sha256').update(diff).digest('hex'), info.comparison.sha256)
  const sent = []
  const deps = {
    repo,
    dir,
    read: (input) => {
      assert.deepEqual(input, target)
      return { id: 39, url, state: 'OPEN', source: 'feature', destination: 'main', diff }
    },
    tips: () => [head, destination],
    send: (...args) => {
      sent.push(args)
      return { commentId: 27 }
    },
  }
  return { reviewer, report, load, stamp, deps, sent }
}

test('Historical report is readable and dates refer to the actual runs', (t) => {
  const { load, stamp, reviewer, report } = complete(t)
  const r = load().review
  assert.equal(r.at, stamp)
  assert.equal(r.reported, stamp + 9000)
  assert.equal(r.findings.length, 2)
  assert.equal(r.findings[0].fix, 'Add it to the reference.')
  assert.deepEqual(r.findings[0].anchor, { path: 'file', line: 1 })
  assert.equal(r.findings[1].anchor, undefined)
  assert.deepEqual(r.limits, ['Runtime not installed'])
  reviewer.data.findings = [
    { title: 'A direct finding', location: 'file:1', finding: 'Impact', suggestion: 'Repair' },
  ]
  assert.equal(load().review.findings[0].title, 'A direct finding')
  assert.equal(load().review.findings[0].fix, 'Repair')
  report.data.findings = []
  assert.equal(load().review.findings.length, 1)
})
test('A selected finding posts once with a durable receipt, including after reopening', (t) => {
  const { load, deps, sent } = complete(t)
  const detail = load(),
    f = detail.review.findings[0]
  const result = postFinding(detail, f.id, deps)
  assert.equal(result.commentId, 27)
  assert.equal(load().review.findings[0].postedAt, result.at)
  assert.equal(postFinding(load(), f.id, deps).commentId, 27)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0][2], f.anchor)
  assert.equal(sent[0][1], f.body)
})
test('No comment on stale evidence, stale refs, mismatched PR, incomplete run or unknown outcome', (t) => {
  const { load, deps, sent, reviewer } = complete(t)
  const d = load(),
    id = d.review.findings[0].id
  assert.throws(() => postFinding(d, 'injected', deps))
  assert.throws(() => postFinding({ ...d, stale: true }, id, deps))
  assert.throws(() => postFinding({ ...d, cards: [{ status: 'running' }] }, id, deps))
  assert.throws(() => postFinding(d, id, { ...deps, tips: () => ['changed', 'base'] }))
  for (const change of [{ id: 44 }, { diff: 'changed' }, { source: 'moved' }, { state: 'MERGED' }])
    assert.throws(() =>
      postFinding(d, id, { ...deps, read: (target) => ({ ...deps.read(target), ...change }) }),
    )
  reviewer.data.fingerprint = 'stale'
  assert.throws(() => postFinding(load(), id, deps))
  assert.equal(sent.length, 0)
  assert.throws(
    () =>
      postFinding(d, id, {
        ...deps,
        send() {
          throw Error('lost response')
        },
      }),
    /No confirmation/,
  )
  assert.throws(() => postFinding(d, id, deps), /unconfirmed/)
  assert.equal(sent.length, 0)
})

test('MCP adapter sends only confirmed comments to the pinned PR', () => {
  execFileSync('python3', [new URL('./review-mcp.py', import.meta.url).pathname])
})

test('Open pull requests use only the registered origin and bind the review to one canonical URL', (t) => {
  const { repo, target } = fixture(t)
  const pr = {
    id: 39,
    state: 'OPEN',
    title: 'Fix alerts',
    author: { display_name: 'Alex' },
    source: { branch: { name: 'fix' } },
    destination: { branch: { name: 'main' } },
    created_on: '2026-12-22T12:00:00Z',
    links: { html: { href: 'https://other.invalid' } },
  }
  const page = openPullRequests(repo, 2, (query) => {
    assert.deepEqual(query, { workspaceId: 'team', repoId: 'project', page: 2 })
    return { page: 2, size: 7, pagelen: 3, values: [pr, { ...pr, state: 'MERGED' }, { ...pr, id: -1 }] }
  })
  assert.deepEqual(page, {
    nextPage: 3,
    items: [
      {
        id: 39,
        title: 'Fix alerts',
        source: 'fix',
        destination: 'main',
        author: 'Alex',
        created: Date.parse(pr.created_on),
        updated: undefined,
        url,
      },
    ],
  })
  assert.deepEqual(targetFor(repo, 'Review this PR\n' + page.items[0].url), target)
  assert.deepEqual(
    openPullRequests(repo, 1, () => ({ values: [] })),
    { items: [], nextPage: null },
  )
  assert.throws(() => openPullRequests(repo, 2, () => ({ page: 1, values: [] })), /invalid/)
  git(repo, 'remote', 'set-url', 'origin', 'https://example.invalid/team/project')
  assert.throws(() => openPullRequests(repo, 1, () => assert.fail()), /Bitbucket Cloud origin/)
})

test('Legacy Bitbucket SSH addresses use the current SSH host for review reads only', (t) => {
  const { repo } = fixture(t)
  for (const [origin, remote] of [
    ['git@bitbucket.org:team/project.git', 'git@ssh.bitbucket.org:team/project.git'],
    ['ssh://git@bitbucket.org:22/team/project.git', 'ssh://git@ssh.bitbucket.org:22/team/project.git'],
    ['https://bitbucket.org/team/project.git', 'https://bitbucket.org/team/project.git'],
  ]) {
    git(repo, 'remote', 'set-url', 'origin', origin)
    assert.equal(reviewRemote(repo), remote)
    assert.equal(git(repo, 'remote', 'get-url', 'origin'), origin)
  }
})
test('Bitbucket eight-character blob IDs still require byte-for-byte diff verification', (t) => {
  const { repo, head, base, snapshot } = fixture(t)
  const diff = execFileSync('git', ['diff', '--abbrev=8', base, head], { cwd: repo, encoding: 'utf8' })
  assert.equal(snapshot({ diff }).comparison.sha256, createHash('sha256').update(diff).digest('hex'))
  assert.throws(() => snapshot({ diff: diff.replace('+edited', '+tampered') }), /differs/)
})

test('A blocked PR follow-up cannot resume the local checkout as a verified comparison', () => {
  assert.equal(requiresComparison(undefined), false)
  assert.equal(requiresComparison(null), false)
  const request = 'the PR is updated, please perform a code review again'
  assert.throws(() => resume({ request, write: false }, { status: 'blocked' }), /no verified PR diff/)
})
