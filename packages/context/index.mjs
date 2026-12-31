import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { getEncoding } from 'js-tiktoken'
import { connect, enabled, digest } from '../engram-client/index.mjs'
import { record, rows, space, taskKey, validity, store } from '../memory/store.mjs'
import { sharedMatches } from '../knowledge-client/index.mjs'
import { git } from '../../scripts/core.mjs'

let tokenizer
export function tokens(s) {
  tokenizer ??= getEncoding('o200k_base')
  return tokenizer.encode(s, [], []).length
}

function words(s) {
  return [...new Set(s.toLowerCase().match(/[a-z][a-z0-9_]{2,60}/g) || [])]
    .filter(
      (t) =>
        ![
          'the',
          'and',
          'for',
          'that',
          'from',
          'this',
          'with',
          'please',
          'review',
          'against',
          'pull',
          'request',
          'https',
          'bitbucket',
          'org',
          'rules',
          'business',
          'documentation',
          'tests',
        ].includes(t),
    )
    .slice(0, 10)
}
export async function recall(info, actor = {}, query = '', focus) {
  const knowledge = []
  if (!enabled()) return { knowledge }
  const started = performance.now()
  let mismatches = 0,
    stale = 0,
    matched = 0
  const hits = []
  const search = words(query || info.request || '')
  const identifiers = words(info.request || '').filter((t) => t.includes('_') || /\d/.test(t))
  for (const token of identifiers) if (!search.includes(token)) search.push(token)
  const task = info.workspace ? taskKey(info) : 'chat'
  for (const project of [info.id, '@personal']) {
    const pool = rows(project).filter((e) => e.state === 'approved')
    if (!pool.length) continue
    const dir = space(project)
    const scope = basename(dir)
    await connect(dir, async (call) => {
      const result = search.length
        ? (await call('mem_search', { query: search.join(' '), response_format: 'compact', limit: 20 }))
            .results || []
        : []
      const foreign = result.filter((r) => r.project !== scope)
      if (foreign.length) {
        mismatches += foreign.length
        return
      }
      for (const e of pool) {
        const index = result.findIndex((r) => r.id === e.obs)
        const exact = !e.source.startsWith('@') && search.some((t) => e.source.toLowerCase().includes(t))
        if (index < 0 && !exact && project !== '@personal' && e.id !== focus) continue
        matched++
        if (validity(e, info) !== 'current') {
          stale++
          continue
        }
        const rank =
          (focus === e.id ? 100 : 0) +
          (exact ? 15 : 0) +
          (index < 0 ? 0 : 20 - index) +
          (e.role && e.role === actor.role ? 3 : 0) +
          (Date.parse(e.validated) || 0) / 1e13
        hits.push({ e, rank })
      }
      const best = hits
        .filter((h) => h.e.project === project)
        .sort((a, b) => b.rank - a.rank)
        .slice(0, 3)
      for (const h of best) {
        const full = await call('mem_get_observation', { id: h.e.obs })
        if (full.project !== scope) {
          mismatches++
          continue
        }
        h.ok = full.result?.includes(h.e.note)
      }
    })
  }
  for (const e of await sharedMatches(info.id, search)) {
    if (validity({ ...e, project: info.id }, info) !== 'current') {
      stale++
      continue
    }
    matched++
    hits.push({ e, rank: 16, ok: true })
  }
  for (const { e, ok } of hits.sort((a, b) => b.rank - a.rank)) {
    if (!ok) continue
    const item = {
      id: e.id,
      type: e.type,
      note: e.note,
      source: e.source,
      revision: e.revision,
      visibility: e.shared ? 'team' : e.project === '@personal' ? 'personal' : 'private',
    }
    if (tokens(JSON.stringify([...knowledge, item])) <= 1000) knowledge.push(item)
    if (knowledge.length === 3) break
  }
  const stats = {
    eventId: randomUUID(),
    task,
    ...actor,
    query: digest(search.join(' ')),
    matched,
    selected: knowledge.length,
    mismatches,
    ids: knowledge.map((e) => e.id),
    stale,
    tokens: knowledge.length ? tokens(JSON.stringify(knowledge)) : 0,
    ms: Math.round(performance.now() - started),
  }
  record(info.id, 'recall', '', stats)
  return { knowledge, memoryUsage: stats }
}
export function continuity(info, state) {
  const q = state.quality || {}
  const points = state.checkpoints || []
  const latest = new Map()
  for (const p of points) latest.set(p.role, p)
  const checkpoints = [...new Set([...latest.values(), ...points.slice(-8)])].sort((a, b) =>
    a.at.localeCompare(b.at),
  )
  const current = info.checkout ? git(info.checkout, 'rev-parse', 'HEAD') : info.head
  return {
    checkpoints,
    continuity: {
      objective: info.request,
      pr: info.comparison?.prId ?? info.remediation?.target?.prId,
      current,
      findings: q.findings ?? info.remediation?.findings ?? info.previousReview?.findings,
      attempts: q.history || [],
      handoff: state.handoff,
      transitions: state.memoryHandoffs || [],
      decisions: state.rework ?? info.recovery,
      earlierNotes: points.filter((p) => !checkpoints.includes(p)).map((p) => [p.role, p.note]),
      next: q.next ?? 'Follow the assigned card and its latest handoff.',
    },
  }
}
export function activity(info) {
  if (!info.memoryVersion) return
  const task = taskKey(info)
  return store((d) => {
    const history = d
      .prepare(
        "SELECT data FROM log WHERE project=? AND kind='recall' AND json_extract(data,'$.task')=? ORDER BY rowid",
      )
      .all(info.id, task)
    const job = d.prepare('SELECT * FROM jobs WHERE project=? AND task=?').get(info.id, task)
    if (job && ['queued', 'running'].includes(job.state) && Date.now() - job.at > 300000)
      job.state = 'interrupted'
    const details = new Map(
      rows(info.id).map((e) => [e.id, e.title + ' · ' + e.source + ' · ' + e.revision.slice(0, 10)]),
    )
    return {
      runs: history
        .map((r) => JSON.parse(r.data))
        .map((r) => ({
          ...r,
          titles: r.ids.map((id) => details.get(id) || 'Private, shared or removed lesson'),
        })),
      learning: job ? { state: job.state, ...JSON.parse(job.data) } : undefined,
    }
  })
}

// Aggregate only counters. Never expose lesson text, issue identifiers or raw prompts in Metrics.
export function memoryMetrics(info, state) {
  const task = taskKey(info)
  return store((d) => {
    const events = d
      .prepare(
        "SELECT data FROM log WHERE project=? AND kind='recall' AND json_extract(data,'$.task')=? ORDER BY rowid",
      )
      .all(info.id, task)
    const seen = new Set()
    const calls = events.map((row) => {
      const {
        role,
        run,
        card,
        matched,
        selected,
        mismatches = 0,
        stale,
        ms,
        tokens,
        ids,
        query,
        ratings = {},
      } = JSON.parse(row.data)
      const cited = ids.filter((id) =>
        state.checkpoints?.some((p) => p.run === run && p.card === card && p.note.includes(id)),
      ).length
      const key = role + '/' + query
      const repeat = seen.has(key)
      seen.add(key)
      return {
        role,
        matched,
        selected,
        mismatches,
        stale,
        ms,
        tokens,
        cited,
        repeat,
        rated: Object.keys(ratings).length,
        relevant: Object.values(ratings).filter(Boolean).length,
      }
    })
    const job = d.prepare('SELECT data FROM jobs WHERE project=? AND task=?').get(info.id, task)
    const result = JSON.parse(job?.data || '{}')
    return {
      calls,
      input: result.usage?.input,
      output: result.usage?.output,
      duplicates: result.duplicate || 0,
      reopened: state.quality?.findings?.reduce((n, f) => n + (f.reopened || 0), 0) || 0,
    }
  })
}
