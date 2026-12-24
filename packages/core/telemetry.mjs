import { profileFor, roleFor } from '../../scripts/core.mjs'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { profiles, roles } from '../../scripts/core.mjs'
import { safeText } from '../../scripts/memory.mjs'

// Owner admission supplies the session ID, never a database path. Only follow
// compression continuations in this same Kanban workspace, never a fork.
export function sessionMetrics(role, session, workspace, root = profiles) {
  if (!roles.includes(role) || !session) return {}
  const legacy = 'stackato-' + role
  const active = join(root, profileFor(role), 'state.db')
  const path = existsSync(active) ? active : join(root, legacy, 'state.db')
  if (!existsSync(path)) return {}
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    if (!workspace) {
      const row = db.prepare('SELECT model,input_tokens,output_tokens FROM sessions WHERE id=?').get(session)
      return row
        ? { actual: row.model, tokens: (row.input_tokens ?? 0) + (row.output_tokens ?? 0) || undefined }
        : {}
    }
    const profile = db.prepare('SELECT profile_name FROM sessions WHERE id=?').get(session)?.profile_name
    if (profile !== profileFor(role) && profile !== legacy) return {}
    const select = db.prepare(`SELECT id,model,started_at,ended_at,end_reason,input_tokens,output_tokens,
      cache_read_tokens,cache_write_tokens,reasoning_tokens,tool_call_count,api_call_count
      FROM sessions WHERE id=? AND source='kanban' AND cwd=? AND profile_name=?`)
    const children = db.prepare(`SELECT id FROM sessions WHERE parent_session_id=? AND started_at>=?
      AND source='kanban' AND cwd=? AND profile_name=? LIMIT 2`)
    const summaries = db.prepare(
      'SELECT timestamp FROM messages WHERE session_id=? AND _compressed_summary=1 ORDER BY id',
    )
    const seen = new Set()
    const metrics = {}
    const compactions = []
    let id = session
    while (id && !seen.has(id)) {
      const row = select.get(id, workspace, profile)
      if (!row) break
      seen.add(id)
      metrics.actual = row.model || metrics.actual
      for (const [key, column] of Object.entries({
        inputTokens: 'input_tokens',
        outputTokens: 'output_tokens',
        reasoningTokens: 'reasoning_tokens',
        cacheRead: 'cache_read_tokens',
        cacheWrite: 'cache_write_tokens',
        tools: 'tool_call_count',
        calls: 'api_call_count',
      })) {
        if (Number.isFinite(row[column])) metrics[key] = (metrics[key] || 0) + row[column]
      }
      // A rotated session starts with the summary of its parent's compression.
      // Count that boundary once, plus further in-place summaries in this segment.
      for (const msg of summaries.all(id).slice(id === session ? 0 : 1))
        compactions.push(msg.timestamp * 1000)
      if (row.end_reason !== 'compression' || !row.ended_at) break
      compactions.push(row.ended_at * 1000)
      const next = children.all(id, row.ended_at, workspace, profile)
      if (next.length !== 1) break
      id = next[0].id
    }
    if (!seen.size) return {}
    if (metrics.inputTokens != null && metrics.outputTokens != null)
      metrics.tokens = metrics.inputTokens + metrics.outputTokens
    return { ...metrics, compactions: compactions.length, compactionTimes: compactions }
  } catch {
    // Older or unavailable Hermes data must not be presented as zero usage.
    return {}
  } finally {
    db?.close()
  }
}

const tools = new Map(
  Object.entries({
    context: 'Requested task context',
    workspace: 'Requested a workspace command',
    check: 'Requested verification',
    route: 'Requested specialist assignments',
    progress: 'Checked workflow progress',
    propose: 'Proposed project knowledge',
    escalate: 'Requested escalation',
    kanban_request_review: 'Requested review',
    kanban_request_changes: 'Requested corrections',
    kanban_block: 'Reported a blocker',
  }),
)
function note(value) {
  try {
    return safeText(value)
  } catch {
    return 'Update withheld because it could not be displayed safely.'
  }
}

function activityLog(info, checkpoints) {
  const file = join(dirname(info.workspace), 'events.jsonl')
  const runs = new Map()
  function add(e, kind, text) {
    if (!Number.isFinite(Date.parse(e.at)) || !Number.isInteger(e.run)) return
    const key = e.card + ':' + e.run + ':' + e.role
    if (!runs.has(key)) runs.set(key, [])
    const stream = runs.get(key)
    // Replace a request with its matching completion. Older logs have requests only.
    if (e.type === 'workspace.finished' && stream.at(-1)?.text === tools.get('workspace')) stream.pop()
    stream.push({ at: Date.parse(e.at), kind, text })
  }
  for (const cp of checkpoints) add(cp, 'checkpoint', note(cp.note))
  try {
    if (!lstatSync(file).isFile()) return runs
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue
      let e
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (e?.type === 'tool.beforeCall' && tools.has(e.name)) add(e, 'tool', tools.get(e.name))
      if (e?.type === 'workspace.finished')
        add(
          e,
          'tool',
          e.status === 0
            ? 'Workspace command completed'
            : 'Workspace command returned a nonzero exit or stopped',
        )
      if (e?.type === 'tests.afterRun' && typeof e.name === 'string' && /^[\w.-]{1,70}$/.test(e.name)) {
        const selection = Number.isInteger(e.selected) ? ' · ' + e.selected + ' tests selected' : ''
        add(e, 'check', e.name + (e.outcome === 'passed' ? ' passed' : ' did not pass') + selection)
      }
    }
  } catch {
    /* Task history may predate the event log. */
  }
  return runs
}

function timeline(db, run, entries, compactionTimes = []) {
  const events = [...entries]
  const notes = db
    .prepare(
      `SELECT created_at,kind,payload FROM task_events WHERE task_id=? AND run_id=?
    AND kind IN ('heartbeat','blocked','block_loop_detected') AND payload IS NOT NULL ORDER BY id`,
    )
    .all(run.task_id, run.id)
  for (const e of notes) {
    let data
    try {
      data = JSON.parse(e.payload)
    } catch {
      continue
    }
    if ((e.kind === 'blocked' || e.kind === 'block_loop_detected') && data?.reason)
      events.push({ at: e.created_at * 1000, kind: 'blocked', text: note(data.reason) })
    if (data?.note) events.push({ at: e.created_at * 1000, kind: 'progress', text: note(data.note) })
  }
  for (const at of compactionTimes) events.push({ at, kind: 'compaction', text: 'Context compacted' })
  const grouped = []
  for (const item of events.sort((a, b) => a.at - b.at)) {
    const last = grouped.at(-1)
    if (
      item.kind === 'tool' &&
      last?.kind === 'tool' &&
      item.text === last.text &&
      item.at - last.at < 60000
    ) {
      last.count = (last.count || 1) + 1
      last.at = item.at
    } else grouped.push(item)
  }
  return grouped
}

// Hermes reassigns one card on each review round. A card's latest result
// belongs to a single run and must never stand in for an earlier handoff.
function runReport(db, run, role) {
  const outcome = run.outcome || undefined
  const summary = run.summary ? reportText(run.summary) : undefined
  if (!['reviewer', 'qa'].includes(role) || !run.ended_at) return { outcome, summary }
  const authorization =
    outcome === 'blocked' &&
    db
      .prepare(
        "SELECT created_at FROM task_events WHERE task_id=? AND run_id=? AND kind='rework_authorized' LIMIT 1",
      )
      .get(run.task_id, run.id)
  if (outcome !== 'changes_requested' && !authorization) return { outcome, summary }
  // Hermes comments do not carry a run ID. Match the card, author and time
  // window, excluding ambiguous same-second boundaries between two runs.
  const reviewNotes = db
    .prepare(
      `
    SELECT c.id,c.created_at,c.body FROM task_comments c
    WHERE c.task_id=? AND c.author=? AND c.created_at BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM task_runs other WHERE other.task_id=c.task_id
        AND other.profile=c.author AND other.id<>?
        AND c.created_at BETWEEN other.started_at AND coalesce(other.ended_at,c.created_at))
    ORDER BY c.id DESC LIMIT 10`,
    )
    .all(run.task_id, run.profile, run.started_at, run.ended_at, run.id)
    .reverse()
    .map((c) => ({ id: c.id, at: c.created_at * 1000, text: reportText(c.body) }))
  return {
    outcome,
    summary,
    reviewNotes,
    ...(authorization && { authorizedAt: authorization.created_at * 1000 }),
  }
}

function reportText(value) {
  // Apply the existing safety filter to individual paragraphs of long reports.
  if (typeof value !== 'string' || value.length > 32000) return note(null)
  return value
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return ''
      return line.length <= 1200
        ? note(line)
        : line
            .split(/(?<=\.) +/)
            .map(note)
            .join(' ')
    })
    .join('\n')
}

export function history(file, info, checkpoints = [], root = profiles, assessments = []) {
  const events = activityLog(info, checkpoints)
  const decisions = info.modelHistory || []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const runs = db
      .prepare(
        `SELECT r.id,r.task_id,r.profile,r.started_at,r.ended_at,r.error,r.status,r.last_heartbeat_at,r.outcome,r.summary,
   (SELECT json_extract(e.payload,'$.session_id') FROM task_events e WHERE e.task_id=r.task_id AND e.run_id=r.id AND e.kind='owner_admitted' AND json_valid(e.payload) ORDER BY e.id DESC LIMIT 1) AS session
   FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.workspace_path=? AND t.created_by='stackato' ORDER BY r.id`,
      )
      .all(info.workspace)
    const seen = new Set()
    const entries = []
    for (const r of runs) {
      if (!Object.hasOwn(info.cards || {}, r.task_id)) continue
      const role = roleFor(r.profile || info.cards[r.task_id])
      if (!roles.includes(role)) continue
      const decision = decisions.findLast(
        (d) => d.role === role && d.card === r.task_id && Date.parse(d.at) < (r.started_at + 1) * 1000,
      )
      if (decision) seen.add(decision)
      const error = r.error
        ? /429|rate.limit|quota/i.test(r.error)
          ? 'Quota exhausted. Refresh access and retry.'
          : /401|unauthorized/i.test(r.error)
            ? 'OpenAI sign-in required.'
            : 'Run failed. Inspect the handoff.'
        : undefined
      const { compactionTimes, ...metrics } = sessionMetrics(role, r.session, info.workspace, root)
      const activity = timeline(db, r, events.get(r.task_id + ':' + r.id + ':' + role) || [], compactionTimes)
      const decisionTarget = assessments.find((a) => a.run === r.id && a.card === r.task_id)?.next
      entries.push({
        provider: 'unknown',
        model: 'Unknown',
        effort: 'unknown',
        reason: 'Legacy assignment',
        ...decision,
        role,
        card: r.task_id,
        run: r.id,
        at: new Date(r.started_at * 1000).toISOString(),
        duration: Math.max(0, Math.round((r.ended_at || Date.now() / 1000) - r.started_at)),
        error,
        ...metrics,
        ...runReport(db, r, role),
        ...(decisionTarget && roles.includes(decisionTarget) ? { handoffTo: decisionTarget } : {}),
        status: r.status,
        ended: r.ended_at ? r.ended_at * 1000 : undefined,
        heartbeat: r.last_heartbeat_at ? r.last_heartbeat_at * 1000 : undefined,
        events: activity,
      })
    }
    return entries
      .concat(decisions.filter((d) => !seen.has(d)))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  } finally {
    db.close()
  }
}
