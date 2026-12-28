import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { board, readRegistry, source } from '../../scripts/core.mjs'
import type { TaskNotification, NotificationFeed } from '../../packages/contracts/index.ts'
import type { Workspace } from './service.ts'

type Notice = Omit<TaskNotification, 'id' | 'read'>
type State = { signature: string; notice?: Notice }
type Card = {
  id: string
  workspace_path: string
  title: string
  role: string
  status: string
  created_at: number
  completed_at?: number
  block_kind?: string
  failure?: string
  outcome?: string
  event?: number
  eventAt?: number
  reason?: string
  stopped?: number
  run?: number
  ended?: number
}

const run = promisify(execFile)
async function desktop(title: string, project: string) {
  // Never put user prompts, Kanban comments, logs or provider errors on the lock screen.
  await run(
    'notify-send',
    ['-a', 'Stackato', '-i', join(source, 'apps/web/public/stackato.svg'), '--', title, project],
    { timeout: 5000 },
  )
}

// Only inspect board metadata. This also covers CLI assignments and requires no
// model calls, worktree inspection, open browser or active conversation.
export function boardCards(project: string): Card[] {
  const file = join(homedir(), '.hermes/kanban/boards', board(project), 'kanban.db')
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db
      .prepare(
        `SELECT t.id, t.workspace_path, t.title, t.assignee AS role, t.status,
      t.created_at, t.completed_at, t.block_kind, t.last_failure_error AS failure,
      r.id AS run, r.ended_at AS ended, r.outcome, e.id AS event, e.created_at AS eventAt,
      CASE WHEN json_valid(e.payload) THEN json_extract(e.payload,'$.stackato_stop') END AS stopped,
      CASE WHEN json_valid(e.payload) THEN substr(json_extract(e.payload,'$.reason'),1,320) END AS reason
      FROM tasks t
      LEFT JOIN task_runs r ON r.id=(SELECT max(id) FROM task_runs WHERE task_id=t.id)
      LEFT JOIN task_events e ON e.id=(SELECT max(id) FROM task_events WHERE task_id=t.id
        AND kind IN ('blocked','block_loop_detected','archived','cancelled','stopped','auto_blocked'))
      WHERE t.created_by='stackato' ORDER BY t.created_at,t.rowid`,
      )
      .all() as Card[]
  } finally {
    db.close()
  }
}

const short = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 320)
const idle = { signature: 'active' }
function workflow(project: string, cards: Card[], now: number, pr?: number): State {
  const first = cards[0]
  const card = project + '~' + first.id
  const label = pr ? ' · PR #' + pr : ''
  const subject = short(first.title.split(' · ').slice(2).join(' · ') || first.title)
  if (cards.every((c) => c.status === 'done')) {
    const at = Math.max(...cards.map((c) => c.completed_at || c.ended || c.created_at)) * 1000
    return {
      signature: 'done:' + at,
      notice: { project, card, at, kind: 'completed', title: 'Task completed' + label, message: subject },
    }
  }
  // A block on an upstream card leaves its dependants in todo.
  const blocked = cards.find((c) => c.status === 'blocked' || c.status === 'triage')
  const failed = cards.find((c) => ['failed', 'error'].includes(c.status))
  const stopped = cards.find(
    (c) =>
      ['stopped', 'cancelled', 'canceled', 'paused'].includes(c.status) ||
      (c.status === 'archived' && !c.completed_at),
  )
  const interrupted = cards.find(
    (c) =>
      ['ready', 'todo'].includes(c.status) &&
      ['crashed', 'stale', 'timeout', 'timed_out', 'rate_limited', 'spawn_failed', 'killed'].includes(
        c.outcome || '',
      ),
  )
  const c = blocked || failed || stopped || interrupted
  if (!c) return idle
  // Stackato initially holds new root cards while pinning their model.
  if (blocked && !c.stopped && !c.run && !c.block_kind && !c.failure && now - c.created_at * 1000 < 15000)
    return idle
  let kind: Notice['kind'] = 'blocked'
  if (c === blocked && c.stopped) kind = 'stopped'
  else if (c === blocked && c.block_kind === 'needs_input') kind = 'input'
  else if (c === stopped) kind = 'stopped'
  else if (c === failed || c === interrupted || c.failure || c.block_kind === 'capability') kind = 'error'
  const title = {
    input: 'Input needed',
    error: c === interrupted ? 'Agent run interrupted' : 'Task error',
    stopped: 'Task stopped',
    blocked: 'Task blocked',
  }[kind]
  const reason =
    (blocked && c.reason !== 'initial_status' && c.reason) ||
    c.failure ||
    (c === interrupted && c.outcome?.replaceAll('_', ' ')) ||
    subject
  const role = (c.role || 'Agent').replace(/^stackato-/, '').replace(/^./, (s) => s.toUpperCase())
  const at = (c === interrupted ? c.ended : Math.max(c.eventAt || 0, c.ended || 0)) || now / 1000
  return {
    signature: [kind, c.id, c.run, c.event].join(':'),
    notice: {
      project,
      card,
      at: at * 1000,
      kind,
      title: title + label,
      message: short(role + ' · ' + reason),
    },
  }
}

export class NotificationCenter {
  ws: Workspace
  // Reuse the background board scan even when desktop alerts are disabled.
  workingChats = new Set<string>()
  private previous = new Map<string, Map<string, State>>()
  deliver = desktop
  desktopError = false
  unavailable: string[] = []
  constructor(ws: Workspace) {
    this.ws = ws
    ws.db.exec(`
      CREATE TABLE IF NOT EXISTS notification_state(source TEXT PRIMARY KEY, signature TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notifications(
        id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0
      );`)
  }
  enabled() {
    return this.ws.one("SELECT value FROM preferences WHERE key='desktopNotifications'")?.value !== 'false'
  }
  async send(title: string, project: string) {
    try {
      await this.deliver(title, project)
      this.desktopError = false
    } catch {
      this.desktopError = true
      throw Error('Desktop delivery unavailable. Check Linux notification settings.')
    }
  }
  feed(): NotificationFeed {
    const desktop = this.enabled()
    const warning = [
      desktop && this.desktopError && 'Desktop delivery unavailable. Check Linux notification settings.',
      this.unavailable.length &&
        'Could not check ' + this.unavailable.join(', ') + '. Retrying automatically.',
    ]
      .filter(Boolean)
      .join(' ')
    const activeProjects = readRegistry()
    const items = this.ws
      .all(
        `SELECT * FROM notifications n WHERE NOT EXISTS
        (SELECT 1 FROM removed_conversations WHERE id=json_extract(n.data,'$.conversation'))
        ORDER BY n.id DESC LIMIT 100`,
      )
      .map((r) => ({ ...JSON.parse(r.data), id: r.id, read: !!r.seen }))
      .filter((n) => Object.hasOwn(activeProjects, n.project))
    return { items, unread: items.filter((n) => !n.read).length, desktop, warning: warning || undefined }
  }
  // Persist each transition and its inbox entry together before attempting OS
  // delivery. Reopening tabs or restarting the server cannot replay an alert.
  private record(scope: string, states: Map<string, State>) {
    const previous = this.previous.get(scope)
    const entries = [...states].filter(([key, state]) => previous?.get(key)?.signature !== state.signature)
    if (previous && !entries.length) return
    const ws = this.ws
    const fresh: Notice[] = []
    ws.db.exec('BEGIN IMMEDIATE')
    try {
      const first = ws.sql(
        'INSERT OR IGNORE INTO notification_state VALUES(?,?)',
        scope,
        'initialized',
      ).changes
      for (const [key, { signature, notice }] of entries) {
        const changed = ws.sql(
          `INSERT INTO notification_state VALUES(?,?)
          ON CONFLICT(source) DO UPDATE SET signature=excluded.signature
          WHERE signature<>excluded.signature`,
          scope + '/' + key,
          signature,
        ).changes
        if (!first && changed && notice) {
          ws.sql('INSERT INTO notifications(data) VALUES(?)', JSON.stringify(notice))
          fresh.push(notice)
        }
      }
      if (fresh.length)
        ws.sql('DELETE FROM notifications WHERE id <= (SELECT max(id) FROM notifications)-100')
      ws.db.exec('COMMIT')
      this.previous.set(scope, states)
    } catch (e) {
      ws.db.exec('ROLLBACK')
      throw e
    }
    if (fresh.length && this.enabled()) {
      for (const n of fresh) void this.send(n.title, n.project).catch(() => {})
    }
  }
  scan(read = boardCards, now = Date.now()) {
    const unavailable: string[] = []
    const states = new Map<string, State>()
    const prs = new Map<string, number>()
    const owners = new Map<string, string>()
    const working = new Set<string>()
    const rows = this.ws.all(`SELECT r.id,r.stage,r.active,r.error,r.card,r.conversation,c.project,
      substr(r.text,1,140) AS subject,coalesce(json_extract(plan,'$.target.prId'),
      json_extract(plan,'$.fix.target.prId')) AS pr, d.id AS removed
      FROM requests r JOIN conversations c ON c.id=r.conversation
      LEFT JOIN removed_conversations d ON d.id=c.id ORDER BY r.rowid`)
    const projects = readRegistry()
    for (const r of rows) {
      if (!Object.hasOwn(projects, r.project)) continue
      if (r.card && r.pr) prs.set(r.card, r.pr)
      if (r.card && r.stage === 'assigned') owners.set(r.card, r.conversation)
      const confirm = r.stage === 'confirm' && !r.active
      const error = r.error || ['failed', 'review-error', 'setup'].includes(r.stage)
      if (r.removed) continue
      if (!(confirm || error)) {
        states.set(r.id, idle)
        continue
      }
      const title = confirm
        ? 'Confirmation needed'
        : r.stage === 'setup'
          ? 'Setup needed'
          : r.stage === 'review-error'
            ? 'Review could not start'
            : r.card
              ? 'Check task status'
              : 'Request failed'
      states.set(r.id, {
        signature: r.stage + ':' + (r.error || ''),
        notice: {
          project: r.project,
          conversation: r.conversation,
          request: r.id,
          at: now,
          kind: confirm ? 'confirm' : 'error',
          title: title + (r.pr ? ' · PR #' + r.pr : ''),
          message: short(r.error || r.subject),
        },
      })
    }
    this.record('requests', states)
    for (const id of Object.keys(projects)) {
      try {
        const groups = new Map<string, Card[]>()
        for (const card of read(id)) {
          const key = card.workspace_path || card.id
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key)!.push(card)
        }
        const tasks = new Map<string, State>()
        for (const group of groups.values()) {
          const root = group[0].id
          const key = id + '~' + root
          tasks.set(root, workflow(id, group, now, prs.get(key)))
          const owner = owners.get(key)
          if (owner && group.some((c) => ['running', 'ready', 'review'].includes(c.status)))
            working.add(owner)
        }
        this.record('board:' + id, tasks)
      } catch {
        unavailable.push(id)
      }
    }
    this.unavailable = unavailable
    this.workingChats = working
  }
  watch() {
    const check = () => {
      try {
        this.scan()
      } catch {
        this.unavailable = ['Stackato']
      }
    }
    check()
    const timer = setInterval(check, 4000)
    timer.unref()
    return () => clearInterval(timer)
  }
}
