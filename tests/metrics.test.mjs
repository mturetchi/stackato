import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectMetrics } from '../packages/core/metrics.mjs'
import {
  defaultScope,
  analyzeCycles,
  tokenCounts,
  scoped,
  summarizeMetrics,
  dayStart,
  percentile,
} from '../packages/contracts/metrics.ts'

const now = new Date(2026, 2, 9, 12).getTime()
const run = {
  role: 'developer',
  start: now - 20000,
  end: now - 10000,
  outcome: 'review_requested',
  tokens: 100,
  cacheRead: 500,
  reasoningTokens: 20,
  tools: 1,
}
const task = {
  status: 'done',
  workflow: 'fix-bug',
  project: 'alpha',
  start: now - 30000,
  end: now,
  write: true,
  approved: true,
  corrections: 1,
  runs: [
    run,
    {
      ...run,
      role: 'reviewer',
      outcome: 'completed',
      rating: 'partial',
      tokens: 40,
      checks: { attempts: 2, passed: 1, zero: 1 },
    },
  ],
}

test('pooled metrics separate tasks, ended attempts, handoffs and independent ratings', () => {
  const t2 = {
    ...task,
    rating: 'correct',
    corrections: 0,
    runs: [{ ...run, end: now, tokens: 0, rating: 'correct' }],
  }
  const t3 = {
    ...task,
    status: 'blocked',
    approved: false,
    runs: [
      { ...run, tokens: undefined, outcome: 'blocked' },
      { ...run, end: null, outcome: 'running', tokens: 1500 },
    ],
  }
  const s = summarizeMetrics([task, t2, t3])
  assert.deepEqual([s.tasks, s.done, s.runs, s.live, s.waiting], [3, 2, 4, 1, 1])
  assert.deepEqual([s.firstPass, s.approvals, s.blocked, s.handoffs], [1, 2, 1, 2])
  assert.deepEqual([s.checks, s.passed, s.zero], [2, 1, 1])
  assert.deepEqual(s.tokens, { sum: 140, count: 3 })
  assert.equal(s.medianTaskTokens, 0)
  assert.equal(s.blockedTokens.sum, null)
  assert.equal(s.cache.sum, 2000)
  assert.equal(s.median, 10)
  assert.equal(s.p95, 20)
  assert.deepEqual(s.taskRatings, { count: 1, correct: 1, partial: 0, incorrect: 0 })
  assert.deepEqual(s.runRatings, { count: 2, correct: 1, partial: 1, incorrect: 0 })
  assert.equal(percentile([], 0.95), null)
  assert.equal(summarizeMetrics([]).tokens.sum, null)
  assert.equal(summarizeMetrics([{ ...task, runs: [{ ...run, tokens: undefined }] }]).measuredTasks, 0)
})

test('local calendar boundaries keep all runs of one task and isolate project, role, generation and workflow', () => {
  const snapshot = {
    at: now,
    tasks: [
      { ...task, start: dayStart(now, -6) },
      { ...task, project: 'beta', runs: [{ ...run, legacy: true }] },
      { ...task, start: dayStart(now, -6) - 1 },
    ],
  }
  const filter = (scope) => scoped(snapshot, { ...defaultScope, ...scope })
  assert.equal(filter({}).length, 2)
  assert.equal(filter({ days: 0 }).length, 3)
  assert.equal(filter({ version: 'legacy' })[0].project, 'beta')
  assert.equal(filter({ workflow: 'review-change' }).length, 0)
  assert.equal(filter({ project: 'beta', role: 'reviewer' }).length, 0)
  assert.equal(summarizeMetrics(filter({ role: 'reviewer' })).tokens.sum, 40)
  assert.equal(summarizeMetrics(filter({ project: 'alpha', role: 'amelia' })).tokens.sum, 140)
  assert.equal(snapshot.tasks[0].runs.length, 2)
})

test('read-only collection keeps earlier owners of a reassigned card and rejects cross-project and unavailable evidence', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stackato-dashboard-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'alpha/run-123'),
    workspace = join(dir, 'repo')
  const board = join(root, 'stackato-alpha')
  mkdirSync(dir, { recursive: true })
  mkdirSync(board)
  const db = new DatabaseSync(join(board, 'kanban.db'))
  db.exec(`CREATE TABLE tasks(id,created_by,status,workspace_path,created_at,completed_at);
    CREATE TABLE task_events(id,task_id,kind,payload,run_id);
    CREATE TABLE task_runs(id,task_id,profile,started_at,ended_at,outcome,metadata);
    INSERT INTO task_runs VALUES(1,'t_work','stackato-developer',1,2,'review_requested',NULL),
    (2,'t_work','bmad-code-review',2,3,'blocked',NULL),
    (3,'t_work','bmad-code-review',4,5,'completed','{"verdict":"changes-required","findings":[{"note":"private-content"}]}');
    INSERT INTO task_events VALUES(1,'t_work','blocked','{"stackato_stop":true}',2);
  `)
  const add = db.prepare("INSERT INTO tasks VALUES(?,'stackato','done',?,1,5)")
  add.run('t_work', workspace)
  add.run('t_unrelated', join(root, 'beta/run-123/repo'))
  db.close()
  writeFileSync(
    join(dir, 'task.json'),
    JSON.stringify({ workspace, id: 'alpha', request: 'private-content', cards: { t_work: 'developer' } }),
  )
  writeFileSync(join(dir, 'state.json'), '{}')
  const event = {
    type: 'tests.afterRun',
    card: 't_work',
    run: 3,
    role: 'reviewer',
    status: 1,
    selected: 0,
    outcome: 'failed',
  }
  writeFileSync(
    join(dir, 'events.jsonl'),
    [JSON.stringify(event), JSON.stringify({ ...event, role: 'qa' }), '{"type":"tests.afterRun"'].join('\n'),
  )
  const read = () => collectMetrics({ alpha: {}, beta: {} }, root, root, root)
  const data = read()
  assert.equal(data.tasks.length, 1)
  assert.deepEqual(data.tasks, read().tasks)
  assert.equal(JSON.stringify(data).includes('private-content'), false)
  assert.equal(JSON.stringify(data).includes(root), false)
  const rows = data.tasks[0].runs
  assert.deepEqual(
    rows.map((r) => r.role),
    ['developer', 'reviewer', 'reviewer'],
  )
  assert.equal(rows[0].legacy, true)
  assert.equal(rows[1].outcome, 'stopped')
  assert.equal(rows[2].checks.attempts, 1)
  assert.equal(rows[2].findings, 1)
  assert.equal(summarizeMetrics(data.tasks).tokens.count, 0)
  assert.equal(data.warnings[0].logs, true)
  assert.equal(data.warnings[0].skipped, 1)
  assert.equal(data.warnings[1].board, true)
})

test('five distinct Hermes counters preserve measured zero and partial coverage', () => {
  const s = tokenCounts([
    { tokens: 12, inputTokens: 8, outputTokens: 4, reasoningTokens: 2, cacheRead: 300, cacheWrite: 40 },
    { tokens: 8, inputTokens: 5, outputTokens: 3, cacheRead: 0, cacheWrite: 0 },
    {},
  ])
  assert.deepEqual(
    [s.tokens.sum, s.inputs.sum, s.outputs.sum, s.reasoning.sum, s.cache.sum, s.cacheWrites.sum],
    [20, 13, 7, 2, 300, 40],
  )
  assert.equal(s.cacheWrites.count, 2)
  assert.equal(s.reasoning.count, 1)
  assert.equal(tokenCounts([{}]).cacheWrites.sum, null)
})

test('one initial cycle plus seven real returns, with retries independent of recorded permissions', () => {
  const runs = [
    { card: 1, role: 'orchestrator' },
    { card: 2, role: 'qa' },
  ]
  for (let i = 0; i < 8; i++) {
    runs.push({ card: 3, role: 'developer', candidate: i + 1, outcome: 'review_requested' })
    runs.push({
      card: 3,
      role: 'reviewer',
      outcome: i < 2 ? 'changes_requested' : 'blocked',
      authorized: i >= 2 && i < 7,
    })
  }
  runs.push(
    { card: 3, role: 'reviewer', outcome: 'completed', uid: 'retry' },
    { card: 4, role: 'orchestrator' },
  )
  const a = analyzeCycles({ ...task, runs })
  assert.equal(a.cycles.length, 8)
  assert.deepEqual([...a.retries], ['retry'])
  assert.equal(a.cycles.filter((c) => c.reason === 'User-authorized rework').length, 5)
  assert.deepEqual(a.signals, ['8 cycles'])
  assert.equal(a.cycles.flatMap((c) => c.runs).length, runs.length)
  assert.equal(analyzeCycles({ ...task, runs: [] }).cycles.length, 0)
  assert.equal(analyzeCycles({ ...task, runs: runs.slice(0, 4), corrections: 1 }).cycles.length, 1)
})

test('consultation stays in-cycle, review escalation and repeated candidates are visible', () => {
  const dev = { ...run, card: 4, candidate: 1 }
  const review = { ...dev, role: 'reviewer' }
  const architect = { ...dev, role: 'architect' }
  const runs = [
    dev,
    { ...architect, consultation: true },
    dev,
    { ...dev, role: 'qa' },
    review,
    architect,
    dev,
    review,
  ]
  const a = analyzeCycles({ ...task, runs })
  assert.equal(a.cycles.length, 2)
  assert.equal(a.cycles[1].reason, 'Review escalation')
  assert.deepEqual(a.signals, ['Repeated checked candidate'])
  assert.equal(analyzeCycles({ ...task, runs: [dev, review, { ...dev, candidate: 2 }] }).signals.length, 0)
  assert.equal(analyzeCycles({ ...task, runs: [dev, review, { ...dev, card: 5 }] }).cycles.length, 1)
})

test('standalone retries can flag a loop without counting a development cycle', () => {
  const runs = [1, 2, 3].map((uid) => ({ uid, role: 'reviewer', card: 2, outcome: 'blocked' }))
  const a = analyzeCycles({ write: false, runs })
  assert.equal(a.cycles.length, 1)
  assert.equal(a.retries.size, 2)
  assert.deepEqual(a.signals, ['Two or more consecutive retries'])
  assert.equal(
    analyzeCycles({ write: false, runs: [{ ...runs[0], outcome: 'stopped' }, ...runs.slice(1)] }).signals
      .length,
    0,
  )
})
