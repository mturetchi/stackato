import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, basename, join } from 'node:path'
import { homedir } from 'node:os'
import { board, readRegistry, roleFor, roles, tasks, profiles } from '../../scripts/core.mjs'
import {memoryMetrics} from '../context/index.mjs'
import { sessionMetrics } from './telemetry.mjs'

// No project checkout, transcript, credential, or user prompt is needed here.
// Use the immutable run owner, not the current assignee of a recycled card.
const identity = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
function readFile(path) {
  if (!lstatSync(path).isFile()) throw Error('Invalid metrics source')
  return readFileSync(path, 'utf8')
}
function boardRows(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('BEGIN')
    const cards = db
      .prepare(
        `SELECT id,status,workspace_path,created_at,completed_at,
      (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.stackato_stop') END
       FROM task_events WHERE task_id=t.id AND kind='blocked' ORDER BY id DESC LIMIT 1) AS stopped
      FROM tasks t WHERE created_by='stackato' ORDER BY created_at,rowid`,
      )
      .all()
    const runs = db
      .prepare(
        `SELECT r.id,r.task_id,r.profile,r.started_at,r.ended_at,r.outcome,
      CASE WHEN json_valid(r.metadata) THEN json_extract(r.metadata,'$.verdict') END AS verdict,
      CASE WHEN json_valid(r.metadata) THEN json_array_length(r.metadata,'$.findings') END AS findings,
      (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.session_id') END
       FROM task_events WHERE task_id=r.task_id AND run_id=r.id AND kind='owner_admitted' ORDER BY id DESC LIMIT 1) AS session,
      EXISTS(SELECT 1 FROM task_events WHERE task_id=r.task_id AND run_id=r.id AND kind='rework_authorized') AS authorized,
      EXISTS(SELECT 1 FROM task_events WHERE task_id=r.task_id AND run_id=r.id AND kind='blocked'
        AND json_valid(payload) AND json_extract(payload,'$.stackato_stop')=1) AS stopped
      FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.created_by='stackato' ORDER BY r.id`,
      )
      .all()
    return { cards, runs }
  } finally {
    db.close()
  }
}

function checksByRun(dir, warnings) {
  const checks = new Map()
  try {
    for (const line of readFile(join(dir, 'events.jsonl')).split('\n')) {
      if (!line || !line.includes('"tests.afterRun"')) continue
      let e
      try {
        e = JSON.parse(line)
      } catch {
        warnings.logs = true
        continue
      }
      if (e.type !== 'tests.afterRun') continue
      const key = [e.card, e.run, e.role].join('/')
      if (!checks.has(key)) checks.set(key, { attempts: 0, passed: 0, zero: 0 })
      const c = checks.get(key)
      c.lastFingerprint = e.fingerprint
      c.attempts++
      if (e.selected === 0) c.zero++
      if (e.outcome === 'passed' && e.status === 0 && e.selected !== 0) c.passed++
    }
  } catch {
    warnings.logs = true
  }
  return checks
}

function readTask(project, cards, runs, root, profileRoot, warnings) {
  const path = cards[0].workspace_path
  const dir = dirname(path)
  if (dirname(dir) !== join(root, project) || basename(path) !== 'repo' || realpathSync(dir) !== dir)
    throw Error('Workspace mismatch')
  const info = JSON.parse(readFile(join(dir, 'task.json')))
  if (
    info.id !== project ||
    info.workspace !== path ||
    (info.cards ? cards.some((c) => !Object.hasOwn(info.cards, c.id)) : cards.length !== 1 || runs.length)
  )
    throw Error('Unbound task')
  const checks = info.cards ? checksByRun(dir, warnings) : new Map()
  let state = {}
  if (info.cards) {
    try {
      state = JSON.parse(readFile(join(dir, 'state.json')))
    } catch {
      warnings.state = true
    }
  }
  const key = project + '~' + cards[0].id
  const candidates = new Map()
  const cardNumbers = new Map(cards.map((card, index) => [card.id, index + 1]))
  const attempts = runs.map((r) => {
    const role = roleFor(r.profile)
    const known = roles.includes(role)
    const {
      tokens,
      inputTokens,
      outputTokens,
      tools,
      calls,
      compactions,
      cacheRead,
      cacheWrite,
      reasoningTokens,
    } = known ? sessionMetrics(role, r.session, path, profileRoot) : {}
    const recorded = checks.get([r.task_id, r.id, role].join('/'))
    // Only expose an ordinal for the last checked candidate, local to this task.
    const fingerprint = recorded?.lastFingerprint
    if (fingerprint && !candidates.has(fingerprint)) candidates.set(fingerprint, candidates.size + 1)
    const assessment = state.quality?.history?.find((a) => a.run === r.id && a.card === r.task_id)
    const review = role === 'reviewer' && r.outcome === 'completed'
    const verdict =
      review && ['approve', 'changes-required', 'incomplete'].includes(r.verdict) ? r.verdict : undefined
    return {
      uid: identity(key, basename(dir), r.task_id, r.id, r.started_at),
      role: known || role === 'devops' ? role : 'unknown',
      legacy: !!r.profile?.startsWith('stackato-'),
      start: r.started_at * 1000,
      end: r.ended_at ? r.ended_at * 1000 : null,
      outcome: !r.ended_at ? 'running' : r.stopped ? 'stopped' : r.outcome || 'unknown',
      card: cardNumbers.get(r.task_id),
      authorized: !!r.authorized,
      consultation: !!assessment?.consultation,
      candidate: candidates.get(fingerprint),
      checks: recorded && { attempts: recorded.attempts, passed: recorded.passed, zero: recorded.zero },
      verdict,
      findings: verdict ? r.findings : undefined,
      tokens,
      inputTokens,
      outputTokens,
      tools,
      calls,
      compactions,
      cacheRead,
      cacheWrite,
      reasoningTokens,
    }
  })
  const status = cards.every((c) => c.status === 'done')
    ? 'done'
    : cards.some((c) => c.status === 'blocked' && c.stopped)
      ? 'stopped'
      : cards.some((c) => ['blocked', 'triage'].includes(c.status))
        ? 'blocked'
        : cards.some((c) => c.status === 'running')
          ? 'running'
          : cards.some((c) => ['failed', 'archived', 'cancelled'].includes(c.status))
            ? 'closed'
            : 'queued'
  const end = Math.max(...cards.map((c) => c.completed_at || 0), ...runs.map((r) => r.ended_at || 0))
  const approval = state.approval
  const approved = !!(
    approval &&
    approval.role === 'reviewer' &&
    approval.fingerprint === state.fingerprint &&
    runs.some(
      (r) =>
        r.id === approval.run &&
        r.task_id === approval.card &&
        r.outcome === 'completed' &&
        roleFor(r.profile) === 'reviewer',
    )
  )
  const workflow = info.workflow || info.action
  const pr = info.comparison?.prId ?? info.remediation?.target?.prId
  return {
    uid: identity(key, basename(dir), runs.at(-1)?.id, end),
    key,
    project,
    workflow: /^[a-z-]{1,50}$/.test(workflow || '') ? workflow : 'legacy',
    pr: Number.isInteger(pr) ? pr : undefined,
    write: !!info.write,
    status,
    start: cards[0].created_at * 1000,
    end: status === 'done' && end ? end * 1000 : null,
    ...(info.memoryVersion ? {memory:memoryMetrics(info,state)} : {}),
    corrections: Number.isInteger(state.corrections) ? state.corrections : undefined,
    approved,
    delivered: !!state.delivery,
    runs: attempts,
  }
}

export function collectMetrics(
  registry = readRegistry(),
  root = tasks,
  boards = join(homedir(), '.hermes/kanban/boards'),
  profileRoot = profiles,
) {
  const result = { at: Date.now(), tasks: [], warnings: [] }
  for (const project of Object.keys(registry)) {
    const warnings = { project, skipped: 0 }
    try {
      const file = join(boards, board(project), 'kanban.db')
      if (!existsSync(file)) throw Error('Missing board')
      const { cards, runs } = boardRows(file)
      const grouped = Map.groupBy(cards, (c) => c.workspace_path)
      const byCard = Map.groupBy(runs, (r) => r.task_id)
      for (const group of grouped.values()) {
        try {
          const attempts = group.flatMap((c) => byCard.get(c.id) || []).sort((a, b) => a.id - b.id)
          result.tasks.push(readTask(project, group, attempts, root, profileRoot, warnings))
        } catch {
          warnings.skipped++
        }
      }
    } catch {
      warnings.board = true
    }
    if (warnings.board || warnings.logs || warnings.state || warnings.skipped) result.warnings.push(warnings)
  }
  return result
}
