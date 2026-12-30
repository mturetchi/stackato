import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { profiles, profileFor } from '../../scripts/core.mjs'
import { bindFixComparison } from '../../scripts/merge-evidence.mjs'
import { assess, recordAssessment } from '../../scripts/quality.mjs'
import { automaticCorrections } from '../../scripts/workflows.mjs'

// Older tasks did not persist a pending assessment. Only recover a rejected
// assess tool call from the admitted Developer session on this exact run.
export function rejectedAssessment(boardFile, info, state, actor, root = profiles) {
  const saved = state.deferredAssessment
  if (saved)
    return saved.card === actor.card &&
      saved.run === actor.run &&
      saved.role === actor.role &&
      saved.fingerprint === state.fingerprint
      ? saved.data
      : undefined
  const profile = profileFor('developer')
  const path = join(root, profile, 'state.db')
  if (!existsSync(path)) return
  const board = new DatabaseSync(boardFile, { readOnly: true })
  let admission
  try {
    admission = board
      .prepare(
        `SELECT json_extract(e.payload,'$.session_id') session,r.ended_at
      FROM task_events e JOIN task_runs r ON r.task_id=e.task_id AND r.id=e.run_id
      JOIN tasks t ON t.id=e.task_id
      WHERE e.kind='owner_admitted' AND e.task_id=? AND e.run_id=? AND r.profile=?
        AND r.outcome='blocked' AND t.workspace_path=? AND t.created_by='stackato'
      ORDER BY e.id DESC LIMIT 1`,
      )
      .get(actor.card, actor.run, profile, info.workspace)
  } finally {
    board.close()
  }
  if (!admission?.session) return
  const after = Math.max(...Object.values(state.results).map((r) => Date.parse(r.at) / 1000))
  if (!Number.isFinite(after)) return
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const call = db
      .prepare(
        `SELECT json_extract(c.value,'$.function.arguments') args
      FROM sessions s JOIN messages m ON m.session_id=s.id
      JOIN json_each(m.tool_calls) c
      JOIN messages reply ON reply.session_id=m.session_id AND reply.tool_call_id=json_extract(c.value,'$.id')
      WHERE s.id=? AND s.source='kanban' AND s.profile_name=? AND s.cwd=?
        AND m.role='assistant' AND m.timestamp>=? AND reply.timestamp<? AND reply.id>m.id
        AND json_extract(c.value,'$.function.name')='stackato_task'
        AND reply.role='tool' AND reply.tool_name='stackato_task'
        AND reply.content LIKE '%Missing, stale or unsuccessful check:%'
      ORDER BY m.id DESC LIMIT 1`,
      )
      .get(admission.session, profile, info.workspace, after, admission.ended_at + 1)
    if (!call) return
    const args = JSON.parse(call.args)
    if (args.operation === 'assess') return args.assessment
  } finally {
    db.close()
  }
}

export function prepareQA(info, state, actor, data) {
  if (!data || data.escalate)
    throw Error('No complete self-review found. Resume Developer to submit the assessment.')
  const copy = structuredClone(state)
  bindFixComparison(info, copy, actor)
  const result = assess(info, copy, actor, data, automaticCorrections)
  if (result.next !== 'qa') throw Error('Independent QA is required for these corrections.')
  recordAssessment(copy, actor, 'kanban_request_review')
  return { quality: copy.quality, handoff: copy.handoff, fixComparison: copy.fixComparison }
}
