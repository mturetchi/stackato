import './sample-home.mjs'
import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { git } from '../scripts/core.mjs'
import { required } from '../scripts/verification.mjs'
import {
  startQuality,
  prepareContract,
  assess,
  assessment,
  recordAssessment,
  viewQuality,
} from '../scripts/quality.mjs'
import { pilot, stages } from '../scripts/quality-policy.mjs'
import { qualityStats } from '../packages/core/quality-stats.mjs'
import { activitySteps } from '../apps/web/src/timeline.ts'

function fixture(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'stackato-v4-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  git(workspace, 'init', '-q')
  git(
    workspace,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-qm',
    'start',
    '--allow-empty',
  )
  const info = {
    id: 'demo-echo',
    workspace,
    request: 'Fix bug',
    head: git(workspace, 'rev-parse', 'HEAD'),
    cards: { i: 'developer', q: 'qa', r: 'reviewer' },
    pilot: pilot('demo-echo', 'fix-bug', 'Fix bug'),
  }
  const state = {
    quality: startQuality(info),
    results: {},
    corrections: 0,
    fingerprint: 'a',
    handoff: { fingerprint: 'a', card: 'i' },
  }
  return { info, state, q: state.quality }
}
const qa = { role: 'qa', card: 'q', run: 1 }
const reviewer = { role: 'reviewer', card: 'r', run: 2 }
function lock({ info, state }) {
  prepareContract(info, state, qa, {
    criteria: [{ rule: 'One item', source: 'Policy', probe: 'Duplicate request' }],
  })
  prepareContract(info, state, reviewer, { acceptContract: true, rationale: 'Matches documented invariant' })
}
const finding = {
  title: 'Duplicate',
  origin: 'regression',
  location: 'a.cs:5',
  criterion: 'AC2',
  severity: 'high',
  proof: 'Two items',
  blocker: true,
}
const report = {
  evidence: [
    { id: 'AC1', proof: 'checked' },
    { id: 'AC2', proof: 'two items' },
  ],
  impact: 'two writes',
  adversarial: 'lost response',
}
test('Pilot is project-scoped, promotes risky diffs and leaves legacy assignments alone', (t) => {
  const { info, state } = fixture(t)
  assert.equal(pilot('other', 'fix-bug', 'retry'), undefined)
  assert.equal(pilot('demo-echo', 'review-change', 'retry'), undefined)
  assert.equal(pilot('demo-echo', 'build', 'Edit label').deep, false)
  assert.equal(pilot('demo-echo', 'implement-feature', 'Adaugă reîncercare').deep, true)
  assert.deepEqual(stages([], info.pilot), ['analyst', 'architect', 'qa', 'reviewer', 'developer'])
  assert.deepEqual(required(info.id, info), ['diagnostics'])
  writeFileSync(join(info.workspace, 'SampleQueue.cs'), 'test')
  git(info.workspace, 'add', '.')
  assert.deepEqual(required(info.id, info), [
    'diagnostics',
    'executor',
    'gateway',
    'activity',
    'operation-store',
  ])
  assert.deepEqual(required(info.id, { ...info, pilot: undefined }), ['diagnostics'])
  assert.equal(viewQuality(info, state).risks.length, 2)
})
test('Contract, actor and candidate are enforced. Optional notes never trigger correction.', (t) => {
  const f = fixture(t)
  const { info, state, q } = f
  const actor = { card: 'i', role: 'reviewer', run: 6 }
  assert.throws(() => prepareContract(info, state, reviewer, { acceptContract: true }), /QA criteria/)
  assert.throws(() => assess(info, state, actor, report, 2), /missing or changed/)
  lock(f)
  assert.throws(() => prepareContract(info, state, qa, { criteria: [{}] }))
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 5 })
  assert.throws(
    () => assess(info, state, actor, { ...report, findings: [{ ...finding, origin: 'optional' }] }, 2),
    /material/,
  )
  const optional = { ...finding, title: 'Improve names', origin: 'optional', severity: 'low' }
  assert.throws(() => assess(info, state, actor, { ...report, findings: [optional] }, 2), /check/)
  assert.equal(assess(info, state, actor, { ...report, findings: [finding, optional] }, 2).next, 'developer')
  assert.throws(() => assessment(state, { ...actor, run: 8 }))
  assert.throws(() => assessment({ ...state, fingerprint: 'b' }, actor))
  recordAssessment(state, actor, 'kanban_request_review')
  assert.deepEqual(
    q.findings.map((f) => f.status),
    ['open', 'backlog'],
  )
  assert.equal(state.corrections, 1)
  q.criteria[1].rule = 'New rule'
  assert.throws(() => assess(info, state, actor, report, 2), /contract/)
})
test('Repeat defects go to Architect, requirement conflicts to Analyst and exhausted corrections stop', (t) => {
  const f = fixture(t)
  lock(f)
  const { info, state, q } = f
  q.findings.push({ ...finding, id: 'F1', role: 'reviewer', returns: 0, status: 'open' })
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 7, phase: 'verification' })
  const actor = { card: 'i', role: 'reviewer', run: 8 }
  assert.throws(() => assess(info, state, actor, report, 2), /each expected ID/)
  const input = { ...report, reassessment: [{ id: 'F1', status: 'open', proof: 'Retried twice' }] }
  assert.equal(assess(info, state, actor, { ...input, escalate: 'analyst' }, 2).next, 'analyst')
  assert.equal(assess(info, state, actor, input, 2).next, 'architect')
  recordAssessment(state, actor, 'kanban_request_review')
  const architect = { ...actor, run: 9, role: 'architect' }
  assert.equal(
    assess(info, state, architect, { recommendation: 'Use an atomic insert.' }, 2).next,
    'developer',
  )
  recordAssessment(state, architect, 'kanban_request_review')
  assert.equal(state.corrections, 1)
  state.corrections = 2
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 11 })
  assert.equal(assess(info, state, { ...actor, run: 12 }, input, 2).next, 'block')
  recordAssessment(state, { ...actor, run: 12 }, 'kanban_block')
  assert.throws(() => assess(info, state, { ...actor, run: 13, role: 'qa' }, input, 2), /independent handoff/)
  assert.equal(assess(info, state, { ...actor, run: 13 }, input, 2).next, 'block')
  assert.equal(state.corrections, 2)
})
test('Pilot metrics exclude legacy data and missing usage never appears as free work', () => {
  const quality = {
    started: '2026-01-01T00:00:00Z',
    history: [
      { phase: 'self-review' },
      { phase: 'review', run: 3, at: '2026-01-01T00:01:00Z', next: 'approve', fingerprint: 'a' },
    ],
    findings: [
      { run: 3, status: 'fixed', origin: 'regression' },
      { run: 3, status: 'false-positive', origin: 'previously-missed' },
    ],
  }
  const sample = {
    quality,
    runs: [{ role: 'reviewer', run: 3, tokens: 100 }],
    approval: { run: 3, fingerprint: 'a' },
  }
  const d = qualityStats([sample, { runs: [{ tokens: 50 }] }])
  assert.equal(d.meanSeconds, 60)
  assert.equal(d.firstPass, 1)
  assert.equal(d.legacyTokens, 50)
  assert.equal(d.perFix, 100)
  assert.equal(d.regressions, 1)
  assert.equal(d.missed, 0)
  assert.equal(d.disputed, 1)
  assert.equal(qualityStats([{ ...sample, runs: [{ role: 'qa' }] }]).perFix, null)
  assert.equal(qualityStats([{ ...sample, approval: null }]).approved, 0)
})
test('Pilot timeline follows the actual QA and escalation destinations', () => {
  const models = ['qa', 'reviewer', 'architect', 'developer'].map((handoffTo, i) => ({
    handoffTo,
    role: ['developer', 'qa', 'reviewer', 'architect'][i],
    run: i + 1,
    card: 'i',
    at: new Date(i * 1000).toISOString(),
    outcome: 'review_requested',
    ended: i * 1000 + 999,
  }))
  const steps = activitySteps({ models, cards: [{ card: 'i', role: 'developer', status: 'review' }] })
  assert.deepEqual(
    steps.map((s) => s.to),
    ['qa', 'reviewer', 'architect', 'developer', undefined],
  )
  assert.equal(steps[3].round, 1)
})
test('Each attached PR finding requires its own independent decision', (t) => {
  const { info, state } = fixture(t)
  info.remediation = {
    findings: [
      { title: 'Duplicate', problem: 'Two effects', severity: 'high', location: 'a.cs:5' },
      { title: 'Missing', problem: 'No effect', severity: 'medium', location: 'b.cs:8' },
    ],
  }
  const q = (state.quality = startQuality(info))
  lock({ info, state })
  const actor = { role: 'reviewer', card: 'i', run: 6 }
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 5 })
  assert.deepEqual(viewQuality(info, state, actor).requiredFindings, ['PR1', 'PR2'])
  const reassessment = [{ id: 'PR1', status: 'fixed', proof: 'Single effect on both attempts.' }]
  assert.throws(() => assess(info, state, actor, { ...report, reassessment }, 2), /each expected ID/)
  reassessment.push({ id: 'PR2', status: 'open', proof: 'Lost write confirmed.' })
  assert.equal(assess(info, state, actor, { ...report, reassessment }, 2).next, 'architect')
  recordAssessment(state, actor, 'kanban_request_review')
  assert.deepEqual(
    q.findings.map((f) => f.status),
    ['fixed', 'open'],
  )
  const stats = qualityStats([{ quality: q, runs: [{ role: 'reviewer', run: 6, tokens: 5 }] }])
  assert.equal(stats.fixed, 1)
  assert.equal(stats.reworkFixes, 0)
  assert.equal(stats.roles[0].raised, 0)
})

test('A fix starts from pinned PR findings without a design review or a second correction for consultation', (t) => {
  const { info, state } = fixture(t)
  const findings = [{ title: 'Missing label', severity: 'medium', location: 'ui.ts:1', problem: 'Blank row' }]
  info.remediation = {
    target: { prId: 78 },
    head: info.head,
    findings,
    count: 1,
    digest: createHash('sha256').update(JSON.stringify(findings)).digest('hex'),
  }
  const legacy = info.pilot
  info.pilot = pilot(info.id, 'fix-bug', 'Please fix these review findings.', true)
  assert.deepEqual(stages([], info.pilot), ['developer'])
  const q = (state.quality = startQuality(info))
  assert(q.locked && !q.approved)
  assert.deepEqual(viewQuality(info, state, { role: 'developer', card: 'i' }).requiredFindings, ['PR1'])
  const actor = { role: 'developer', card: 'i', run: 4 }
  const input = { escalate: 'architect', reason: 'Which component owns the label?' }
  assert.throws(
    () => assess(info, state, actor, { ...input, escalate: 'reviewer' }, 2),
    /Analyst or Architect/,
  )
  assert.equal(assess(info, state, actor, input, 2).next, 'architect')
  recordAssessment(state, actor, 'kanban_request_review')
  const specialist = { role: 'architect', card: 'i', run: 5 }
  assert.equal(assess(info, state, specialist, { recommendation: 'Use the presenter.' }, 2).next, 'developer')
  recordAssessment(state, specialist, 'kanban_request_review')
  assert.equal(state.corrections, 0)
  assert.throws(() => assess(info, state, { ...actor, run: 6 }, input, 2), /Already consulted/)
  assert.equal(qualityStats([{ quality: q, runs: [] }]).rounds, 0)
  assert.throws(() => startQuality({ ...info, head: 'c'.repeat(40) }), /original findings/)
  assert.throws(
    () => startQuality({ ...info, remediation: { ...info.remediation, findings: [] } }),
    /original findings/,
  )
  findings[0].title = 'Modified'
  assert.throws(() => startQuality(info), /original findings/)
  assert.equal(startQuality({ ...info, pilot: legacy }).locked, false)
})

test('An unresolved imported issue goes directly to Developer once, then escalates if repeated', (t) => {
  const { info, state, q } = fixture(t)
  lock({ info, state })
  info.pilot.fromReview = true
  q.findings.push({ id: 'PR1', role: 'reviewer', status: 'open', returns: 0 })
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 5 })
  const actor = { role: 'reviewer', card: 'i', run: 6 }
  const input = {
    ...report,
    reassessment: [{ id: 'PR1', status: 'open', proof: 'The example still fails.' }],
  }
  assert.equal(assess(info, state, actor, input, 2).next, 'developer')
  recordAssessment(state, actor, 'kanban_request_review')
  q.history.push({ next: 'reviewer', fingerprint: 'a', run: 8 })
  assert.equal(assess(info, state, { ...actor, run: 9 }, input, 2).next, 'architect')
})
