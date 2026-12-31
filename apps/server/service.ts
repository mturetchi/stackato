import { enabled as memoryEnabled } from '../../packages/engram-client/index.mjs'
import { NativeRuntime } from './native.ts'
import { benchmark, reportPath } from '../../scripts/benchmark.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fork } from 'node:child_process'
import { configure, codex, selectModel, nativeProvider } from '../../scripts/models.mjs'
import { EventEmitter } from 'node:events'
import { home, mkdir, roles, source, readRegistry } from '../../scripts/core.mjs'
import { plan, project } from '../../packages/core/workspace.mjs'
import {
  chooseReviewTarget,
  followsFindings,
  reportsResolution,
  resolveReview,
  reviewUrl,
} from '../../scripts/review.mjs'
import { reportedFinding } from '../../scripts/routing.mjs'
import { bridge } from '../../packages/hermes-client/index.ts'
import { NotificationCenter } from './notifications.ts'
import { canOfferPush } from '../../packages/contracts/delivery.ts'
import type { Agent, Line, Login, Provider } from '../../packages/contracts/index.ts'

export const ui = join(home, 'ui')
export function work(job: string, data: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = fork(join(source, 'packages/core/job.mjs'), [], {
      silent: true,
      timeout: 210000,
      execArgv: [],
    })
    child.stdout?.resume()
    child.stderr?.resume()
    child.once('message', ({ value, error, review }: any) =>
      error ? reject(Object.assign(Error(error), { review })) : resolve(value),
    )
    child.once('error', () => reject(Error('Service unavailable.')))
    child.once('exit', () => reject(Error('Operation interrupted. Inspect the board before retrying.')))
    child.send({ job, data })
  })
}
type Row = Record<string, any>
function discussion(text: string) {
  // A pasted conversation can contain questions or examples. Only ignore
  // delimited quotes when the user adds a separate, direct review instruction.
  const unquoted = text.replace(/"[^"]*"|[“„][^”]*”/gu, ' ')
  if (
    /\n[ \t]*(?:(?:please|te rog)[ \t,]+)?(?:re-?review|review|revizuie[șs]te|f[ăa] (?:un )?review)\b[^\n]*$/iu.test(
      unquoted.trimEnd(),
    )
  )
    text = unquoted
  return /[?]|\b(?:preview|example|exemplu|dry run|do not start|nu porni|(?:do not|don['’]?t|never|nu) (?:start |perform |fa |fă )?(?:a |un )?(?:code )?(?:re-?review|review|revizui\w*))\b/iu.test(
    text.replace(/https:\/\/bitbucket\.org\/\S+/gi, ''),
  )
}
const missingReviewTarget = 'This review has no PR attached. Send it again to load the current comparison.'
const recheckFindings =
  'Review the latest revision and recheck each previous finding against the business rules, documentation and tests.'
export class Workspace {
  db: DatabaseSync
  notifications: NotificationCenter
  events = new EventEmitter()
  live = new Map<string, { stream: string; tool: string }>()
  signins = new Map<string, Login>()
  logins = new Map<string, AbortController>()
  native: NativeRuntime
  gateway = bridge
  run = work
  inventory?: Promise<Agent[]>
  checked = 0
  providerCache?: Promise<Provider>
  nextProbe = 0
  constructor(dir = ui) {
    this.native = new NativeRuntime(dir)
    mkdir(dir)
    this.db = new DatabaseSync(join(dir, 'workspace.db'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,session TEXT UNIQUE,project TEXT NOT NULL,title TEXT,updated INTEGER);
      CREATE TABLE IF NOT EXISTS memory_sessions(conversation TEXT PRIMARY KEY REFERENCES conversations(id));
      CREATE TABLE IF NOT EXISTS removed_conversations(id TEXT PRIMARY KEY REFERENCES conversations(id),removed_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,conversation TEXT REFERENCES conversations(id),text TEXT,wire TEXT,mode TEXT,at INTEGER,plan TEXT,stage TEXT,requested INTEGER,active INTEGER,card TEXT,error TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active ON requests(conversation) WHERE active=1;
      CREATE INDEX IF NOT EXISTS conversation_requests ON requests(conversation,at);
      CREATE TABLE IF NOT EXISTS admissions(request TEXT PRIMARY KEY, admission TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS metric_ratings(
        uid TEXT PRIMARY KEY, rating TEXT NOT NULL CHECK(rating IN ('correct','partial','incorrect')), updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tests(role TEXT PRIMARY KEY,model TEXT,effort TEXT,verified INTEGER);
      CREATE TABLE IF NOT EXISTS logins(digest TEXT PRIMARY KEY,expires INTEGER);`)
    this.notifications = new NotificationCenter(this)
  }
  one(sql: string, ...params: any[]): Row | undefined {
    return this.db.prepare(sql).get(...params)
  }
  all(sql: string, ...params: any[]): Row[] {
    return this.db.prepare(sql).all(...params)
  }
  sql(sql: string, ...params: any[]) {
    return this.db.prepare(sql).run(...params)
  }
  conversations(removed = false) {
    const activeProjects = readRegistry()
    return this.all(
      `SELECT c.id,c.title,c.project,c.updated,d.removed_at AS removedAt,
      EXISTS(SELECT 1 FROM requests WHERE conversation=c.id
        AND (active=1 OR stage IN ('ready','launching'))) AS busy,
      (SELECT count(*) FROM requests WHERE conversation=c.id) AS requestCount,
      (SELECT json_extract(plan,'$.target.prId') FROM requests WHERE conversation=c.id AND json_extract(plan,'$.target.prId') IS NOT NULL ORDER BY at DESC,rowid DESC LIMIT 1) AS prId,
      (SELECT substr(text,1,200) FROM requests WHERE conversation=c.id ORDER BY at DESC,rowid DESC LIMIT 1) AS preview
      FROM conversations c LEFT JOIN removed_conversations d ON c.id=d.id
      WHERE (d.id IS NOT NULL)=? ORDER BY d.removed_at DESC,c.updated DESC,c.rowid DESC`,
      Number(removed),
    )
      .filter((c) => Object.hasOwn(activeProjects, c.project))
      .map(({ busy, ...row }) => ({
        ...row,
        inProgress: !!busy || this.notifications.workingChats.has(row.id),
      }))
  }
  conversation(id: string, includeRemoved = false) {
    const c = this.one(
      'SELECT * FROM conversations WHERE id=? AND (? OR id NOT IN (SELECT id FROM removed_conversations))',
      id,
      Number(includeRemoved),
    )
    if (!c) throw Error('Unknown conversation.')
    project(c.project)
    return c
  }
  setRemoved(id: string, removed: boolean) {
    this.conversation(id, true)
    if (removed) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.sql('INSERT OR IGNORE INTO removed_conversations VALUES(?,?)', id, Date.now())
        this.sql("DELETE FROM preferences WHERE key='conversation' AND value=?", JSON.stringify(id))
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      this.events.emit(id, { kind: 'removed' })
    } else this.sql('DELETE FROM removed_conversations WHERE id=?', id)
    return { id, removed }
  }
  async create(id: string, key: string) {
    project(key)
    const known = this.one('SELECT project FROM conversations WHERE id=?', id)
    if (!known) {
      const { session } = await this.gateway({ action: 'create', id })
      const created = this.sql(
        "INSERT OR IGNORE INTO conversations VALUES(?,?,?,'New conversation',?)",
        id,
        session,
        key,
        Date.now(),
      )
      if (created.changes && memoryEnabled()) this.sql('INSERT INTO memory_sessions VALUES(?)', id)
    }
    if (this.conversation(id).project !== key)
      throw Error('Conversation is already bound to another project.')
    return { id, project: key }
  }
  provider(refresh = false): Promise<Provider> {
    if (refresh || !this.providerCache || Date.now() > this.nextProbe) {
      this.nextProbe = Date.now() + 60000
      this.providerCache = this.gateway({ action: 'provider' })
        .then((r) => r as unknown as Provider)
        .catch(() => ({
          provider: codex,
          status: 'unavailable' as const,
          models: [],
          windows: [],
          checked: Date.now(),
        }))
    }
    return this.providerCache
  }
  comparison = { state: 'Idle', count: 0 }
  comparisonStatus() {
    return { ...this.comparison, report: existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : null }
  }
  async compare() {
    const provider = await this.provider()
    if (provider.status !== 'authenticated' || !provider.inherited)
      throw Error('Verify shared OpenAI access first.')
    if (this.comparison.state === 'Running') return this.comparison
    this.comparison = { state: 'Running', count: 0 }
    void this.compareAll()
    return this.comparison
  }
  async compareAll() {
    try {
      for (const role of roles) {
        await this.testAgent(role)
        this.comparison.count++
      }
      await benchmark(({ count, state }: { count: number; state: string }) => {
        this.comparison = { count: count + roles.length, state }
      })
    } catch {
      this.nextProbe = 0
      this.comparison.state = 'Paused. Check model access, role tests and quota, then retry.'
    }
  }
  async agents(sync = false): Promise<Agent[]> {
    // A send must not be blocked by a stale background inventory. Only a
    // user-initiated operation may refresh managed instructions on disk.
    if (sync || !this.inventory || Date.now() - this.checked > 30000) {
      this.checked = Date.now()
      this.inventory = this.run('agents', { sync })
    }
    const [staff, p] = await Promise.all([this.inventory!, this.provider()])
    return staff.map((a) => {
      const status =
        a.provider !== codex || a.shared === false || p.inherited === false
          ? 'unavailable'
          : p.status === 'authenticated' && !p.models.includes(a.model)
            ? 'unavailable'
            : p.status
      const verified = this.one(
        'SELECT verified FROM tests WHERE role=? AND model=? AND effort=?',
        a.role,
        a.model,
        a.effort,
      )?.verified
      return { ...a, verified, status, auth: status === 'authenticated' }
    })
  }
  async agent(role: string) {
    const a = (await this.agents()).find((a) => a.role === role)
    if (!a?.ready) throw Error(a?.installationIssue || 'Agent is not ready.')
    return a
  }
  async updateModel(
    role: string,
    settings: { restore: true } | { model: string; effort: string; adaptive: boolean },
  ) {
    const agent = await this.agent(role)
    if (agent.provider !== codex) throw Error('This agent uses a custom provider.')
    if ('model' in settings) {
      const p = await this.provider()
      if (p.status !== 'authenticated' || !p.models.includes(settings.model))
        throw Error('Choose an available OpenAI model.')
    }
    const saved = configure(role, settings)
    this.checked = 0
    return saved
  }
  async testAgent(role: string) {
    const a = await this.agent(role)
    if (!a.auth) throw Error('OpenAI Codex is ' + a.status + '. Check sign-in and quota.')
    const access = await this.gateway({ action: 'provider' }, role)
    if (!access.inherited || access.status !== 'authenticated' || !access.models.includes(a.model))
      throw Error('Shared credential or model unavailable for this profile.')
    const { session } = await this.gateway(
      { action: 'create', id: crypto.randomUUID(), provider: codex, model: a.model, reasoning: a.effort },
      role,
    )
    const tool = role === 'orchestrator' ? 'stackato_orchestrate' : 'stackato_task'
    let called = false
    const result = await this.gateway(
      {
        action: 'submit',
        input: crypto.randomUUID(),
        session,
        text:
          'Synthetic connectivity test. Call ' +
          tool +
          ' once with operation probe. Reply only STACKATO_OK followed by a space and the returned agent name.',
      },
      role,
      (event) => {
        if (event.kind === 'activity' && event.tool === tool && event.operation === 'probe') called = true
      },
    )
    if (!called || result.outcome !== 'completed' || result.text?.trim() !== 'STACKATO_OK ' + role)
      throw Error('Model or tool verification failed.')
    this.sql('INSERT OR REPLACE INTO tests VALUES(?,?,?,?)', role, a.model, a.effort, Date.now())
    return { ok: true }
  }
  login(role: string) {
    if (!roles.includes(role)) throw Error('Unknown role.')
    role = 'orchestrator'
    if (this.logins.has(role)) return this.signins.get(role)
    const controller = new AbortController()
    this.logins.set(role, controller)
    this.signins.set(role, { state: 'starting' })
    this.gateway(
      { action: 'login' },
      role,
      (event) => {
        if (event.kind === 'device')
          this.signins.set(role, {
            state: 'pending',
            url: event.url,
            code: event.code,
            expires: Date.now() + event.expires * 1000,
          })
      },
      controller.signal,
    )
      .then(() => {
        this.checked = 0
        this.nextProbe = 0
        this.sql('DELETE FROM tests')
        this.signins.set(role, { state: 'complete' })
      })
      .catch((e) =>
        this.signins.set(
          role,
          controller.signal.aborted ? { state: 'idle' } : { state: 'error', error: e.message },
        ),
      )
      .finally(() => this.logins.delete(role))
    return { state: 'starting' }
  }
  notify(id: string) {
    this.events.emit(id, { kind: 'refresh' })
  }
  async history(id: string) {
    const c = this.conversation(id)
    const { messages } = await this.gateway({ action: 'history', session: c.session })
    const requests = this.all(
      'SELECT id,text,wire,mode,at,stage,requested,active,plan,card,error FROM requests WHERE conversation=? ORDER BY rowid',
      id,
    )
    // Review evidence goes to the Orchestrator, not into the user's chat bubble.
    const originals = new Map<string, string>()
    const rows = requests.map(({ wire, ...r }) => {
      const plan = JSON.parse(r.plan)
      if (plan.fix || (plan.target && reportsResolution(r.text))) originals.set(wire, r.text)
      return { ...r, plan }
    })
    const last = requests.at(-1)
    if (last && this.canPrepareFix(last)) {
      try {
        const plan = this.prepare(c.project, last.text, c.id, 'task').preview
        if (plan.reportedTarget && !plan.push) Object.assign(rows.at(-1)!, { canPrepareFix: true })
      } catch {
        // A conflicting project or PR must never break transcript loading.
      }
    }
    const recovery = this.recoverableReview(c, last)
    if (recovery) {
      const prId = recovery.preview.target.prId
      Object.assign(
        rows.at(-1)!,
        last?.card ? { priorReview: { card: recovery.card, prId } } : { retryPr: prId },
      )
    }
    return {
      messages: messages.map((m: Line) => ({
        ...m,
        text:
          m.role === 'user' && m.text.startsWith(c.project + ': ')
            ? (originals.get(m.text) ?? m.text.slice(c.project.length + 2))
            : m.text,
      })),
      requests: rows,
      stream: '',
      ...this.live.get(id),
    }
  }
  // Only pre-launch errors can retry in place. A misrouted local assignment
  // must start a separate review from the earlier PR card.
  private recoverableReview(c: Row, r?: Row) {
    if (!r || r.active || !r.requested || r.mode === 'chat') return
    const old = JSON.parse(r.plan)
    if (old.target || old.write || old.push) return
    const failed =
      r.stage === 'failed' &&
      !r.card &&
      old.suggested === 'review-change' &&
      [chooseReviewTarget, missingReviewTarget].includes(r.error)
    const misrouted = r.stage === 'assigned' && r.card && reportsResolution(r.text)
    if (!failed && !misrouted) return
    try {
      const next = this.prepare(c.project, r.text, c.id, 'task')
      const target = next.preview.target
      if (!target || next.preview.write || next.preview.push) return
      const previous = this.one(
        `SELECT card FROM requests WHERE conversation=? AND stage='assigned' AND card IS NOT NULL
          AND mode!='chat' AND json_extract(plan,'$.target.workspaceId')=?
          AND json_extract(plan,'$.target.repoId')=? AND json_extract(plan,'$.target.prId')=?
          AND rowid < (SELECT rowid FROM requests WHERE id=?) ORDER BY rowid DESC LIMIT 1`,
        c.id,
        target.workspaceId,
        target.repoId,
        target.prId,
        r.id,
      )
      if (previous?.card.startsWith(c.project + '~'))
        return {
          card: previous.card,
          text: next.text,
          preview: { ...next.preview, target, engine: old.engine, chatModel: old.chatModel },
        }
    } catch {
      // Ambiguous targets still require a fresh selection.
    }
  }
  async retry(key: string, retryPr?: number) {
    if (retryPr != null) {
      const row = this.one('SELECT * FROM requests WHERE id=?', key)
      if (!row) throw Error('Unknown request.')
      if (row.stage !== 'failed') return
      const c = this.conversation(row.conversation)
      const recovery = this.recoverableReview(c, row)
      if (
        !recovery ||
        recovery.preview.target.prId !== retryPr ||
        !this.sql(
          `UPDATE requests SET wire=?,plan=?,stage='ready',error=NULL
           WHERE id=? AND stage='failed' AND card IS NULL AND active=0
             AND rowid=(SELECT max(rowid) FROM requests WHERE conversation=?)`,
          c.project + ': ' + recovery.text,
          JSON.stringify(recovery.preview),
          key,
          c.id,
        ).changes
      )
        throw Error('The conversation or PR changed. Refresh before retrying.')
      this.notify(c.id)
    }
    return this.schedule(key)
  }
  private reviewEntry(conversation: string, text: string) {
    const row = this.one(
      `SELECT id,card,stage,plan FROM requests WHERE conversation=? AND mode!='chat'
       AND stage!='chat' AND (stage NOT IN ('declined','failed') OR json_extract(plan,'$.fix') IS NULL)
       ORDER BY rowid DESC LIMIT 1`,
      conversation,
    )
    const target = row && JSON.parse(row.plan).target
    if (!row?.card || row.stage !== 'assigned' || !target)
      throw Error('Open the conversation with the completed PR review before requesting fixes.')
    for (const match of text.matchAll(/(?:\b(?:pr|pull request)\s*#?\s*|#)(\d+)\b/gi))
      if (Number(match[1]) !== target.prId)
        throw Error('The requested PR does not match the latest review in this conversation.')
    return { entry: { id: row.id, card: row.card }, target }
  }
  private canPrepareFix(row: Row) {
    const original = JSON.parse(row.plan)
    return (
      row.stage === 'assigned' &&
      row.card &&
      !row.active &&
      row.mode !== 'chat' &&
      !original.write &&
      !original.push &&
      !original.target &&
      !!reportedFinding(row.text)
    )
  }

  // Keep the original Kanban run read-only. A replacement is only a proposal,
  // and cannot launch until the normal confirmation endpoint is called.
  async prepareFix(key: string) {
    const row = this.one('SELECT * FROM requests WHERE id=?', key)
    if (!row || !this.canPrepareFix(row)) throw Error('Choose a read-only request with a reported defect.')
    const c = this.conversation(row.conversation)
    const latest = () =>
      this.one('SELECT * FROM requests WHERE conversation=? ORDER BY rowid DESC LIMIT 1', c.id)!
    const last = latest()
    if (last.id !== key) {
      if (JSON.parse(last.plan).replaces === key) return { id: last.id }
      throw Error('This conversation has a newer request.')
    }
    if (!row.card.startsWith(c.project + '~')) throw Error('Project mismatch.')
    const detail = await this.run('details', { key: row.card })
    if (
      detail.write ||
      !detail.cards.some((a: Row) => a.id === row.card && a.role === 'orchestrator' && a.status === 'blocked')
    )
      throw Error('The original read-only request is no longer blocked.')
    const { preview } = this.prepare(c.project, row.text, c.id, 'task')
    if (!preview.write || preview.push || !preview.reportedTarget)
      throw Error('Select a single PR and request a fix without push.')
    const { binding } = await this.run('reportedSource', {
      id: c.project,
      target: preview.reportedTarget,
      text: row.text,
    })
    const id = crypto.randomUUID()
    const at = Date.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.conversation(c.id)
      const current = latest()
      if (current.id !== key) {
        if (JSON.parse(current.plan).replaces !== key)
          throw Error('The conversation changed. Refresh and retry.')
        this.db.exec('COMMIT')
        return { id: current.id }
      }
      this.sql(
        "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'confirm',1,0,NULL,NULL)",
        id,
        c.id,
        row.text,
        c.project + ': ' + row.text,
        'task',
        at,
        JSON.stringify({ ...preview, engine: JSON.parse(row.plan).engine, fix: binding, replaces: key }),
      )
      this.sql('UPDATE conversations SET updated=? WHERE id=?', at, c.id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.notify(c.id)
    return { id }
  }

  private previousTargets(conversation: string) {
    return this.all(
      `SELECT DISTINCT json_extract(plan,'$.target') AS target FROM requests
       WHERE conversation=? AND stage='assigned' AND card IS NOT NULL AND mode!='chat'
         AND json_extract(plan,'$.target.prId') IS NOT NULL LIMIT 2`,
      conversation,
    ).map((r) => JSON.parse(r.target))
  }
  prepare(key: string, text: string, conversation?: string, mode = 'auto') {
    if (conversation && this.conversation(conversation).project !== key)
      throw Error('Choose a conversation from the selected project.')
    const preview = plan(key, text)
    if (
      conversation &&
      mode !== 'chat' &&
      preview.write &&
      !preview.reviewFix &&
      !preview.resolveConflicts &&
      reportedFinding(text)
    ) {
      const previous = this.previousTargets(conversation)
      if (previous.length > 1) throw Error('Choose a conversation with one PR for this fix.')
      const target = previous[0]
      if (target) {
        for (const match of text.matchAll(/(?:\b(?:pr|pull request)\s*#?\s*|#)(\d+)\b/gi))
          if (Number(match[1]) !== target.prId)
            throw Error('The requested PR does not match this conversation.')
        return { text, preview: plan(key, text, target) }
      }
    }
    if (
      mode === 'chat' ||
      (mode === 'auto' && discussion(text)) ||
      preview.target ||
      preview.write ||
      (preview.suggested !== 'review-change' && !followsFindings(text))
    )
      return { text, preview }
    const previous = conversation ? this.previousTargets(conversation) : []
    const instruction = reportsResolution(text) ? text + '\n' + recheckFindings : text
    const resolved = resolveReview(project(key).repo, instruction, previous)
    return resolved === text ? { text, preview } : { text: resolved, preview: plan(key, resolved) }
  }
  async send(id: string, input: { id: string; text: string; mode: string; engine?: 'hermes' | 'codex' }) {
    const c = this.conversation(id)
    const native = input.engine === 'codex'
    const staff = await this.agents(true)
    const old = this.one('SELECT * FROM requests WHERE id=?', input.id)
    if (old) {
      if (
        old.conversation !== id ||
        old.text !== input.text ||
        old.mode !== input.mode ||
        (JSON.parse(old.plan).engine ?? 'hermes') !== (input.engine ?? 'hermes')
      )
        throw Error('Request identity conflict.')
      return { id: input.id }
    }
    const { text, preview } = this.prepare(c.project, input.text, id, input.mode)
    const leader = staff.find((a) => a.role === 'orchestrator')
    if (!leader?.ready)
      throw Error(
        'The BMad Agent · ' + (leader?.installationIssue || 'Check the Hermes profile in Settings.'),
      )
    if (native && leader.provider !== codex) throw Error('Cannot replace a custom agent provider.')
    if (!native && !leader.auth) {
      if (leader.status === 'rate-limited')
        throw Error('OpenAI quota exhausted. Retry after the limit resets.')
      if (leader.status === 'unauthenticated')
        throw Error('Sign in to OpenAI Codex in Settings to send messages.')
      throw Error('Cannot verify model access for The BMad Agent. Check the connection and retry.')
    }
    const request =
      input.mode !== 'chat' &&
      (preview.write ||
        input.mode === 'task' ||
        (!discussion(input.text) &&
          (!!preview.target ||
            /^(?:investigate|review|verify|diagnose|analyze|analyse|trace|test|investigheaz[ăa]|verific[ăa]|revizuie[șs]te|analizeaz[ăa])(?=\s|[.!,:]|$)/iu.test(
              input.text,
            ))))
    let wire = c.project + ': ' + text
    if (preview.resolveConflicts && request) {
      const { binding } = await this.run('conflictSource', {
        id: c.project,
        target: preview.conflictTarget,
        text,
      })
      Object.assign(preview, { fix: binding })
      wire +=
        '\n\nStackato confirmed ' +
        binding.conflicts.length +
        ' conflicted paths. Acknowledge the pending implementation confirmation. The Developer will merge the pinned destination into the PR source in an isolated checkout. Do not merge the PR. Stackato handles independent review and any authorized source push.'
    } else if (preview.reportedTarget && request) {
      const { binding } = await this.run('reportedSource', {
        id: c.project,
        target: preview.reportedTarget,
        text,
      })
      Object.assign(preview, { fix: binding })
      wire +=
        '\n\nStackato will ask for confirmation before implementation. Acknowledge this single user-reported defect. ' +
        'Developer will reproduce and fix it, followed by QA and independent review. Do not replay previous findings. ' +
        (binding.merged
          ? 'This PR has merged. The proposal is a new isolated local branch without push.'
          : 'The proposal uses the current PR source branch.')
    } else if (preview.reviewFix && request) {
      const source = this.reviewEntry(id, input.text)
      const { binding } = await this.run('fixSource', { id: c.project, ...source })
      Object.assign(preview, { fix: binding })
      // The specialist context receives the verified report at launch. Keep the
      // interactive permission decision independent of arbitrary text inside it.
      wire +=
        `\n\nStackato has registered an implementation request for ${binding.count} findings from PR #${binding.target.prId} at ${binding.head}. ` +
        'The desktop handles permissions and scheduling. Acknowledge the pending Confirm implementation step. ' +
        'After confirmation, Developer commits fixes on the PR source branch in an isolated checkout. QA and Reviewer verify the fixes. Updating the remote PR branch requires user authorization. ' +
        'The existing settings and attached report are sufficient. Direct the user to the confirmation card.'
    }
    if (leader.provider === codex) {
      const choice = selectModel(
        { id: c.project, request: input.text, action: 'chat' },
        'orchestrator',
        leader,
      )
      if (native) {
        const catalog = await this.native.prepare()
        if (!catalog.get(choice.model)?.includes(choice.effort))
          throw Error('Codex Native does not offer ' + choice.model + ' at ' + choice.effort + ' effort.')
        choice.provider = nativeProvider(choice.effort)
        Object.assign(preview, { engine: 'codex' })
      } else if (!(await this.provider()).models.includes(choice.model))
        throw Error('The selected model is unavailable. Refresh access in Settings.')
      Object.assign(preview, { chatModel: choice })
    }
    if (
      leader.provider === codex ||
      preview.reviewFix ||
      preview.reportedTarget ||
      preview.resolveConflicts
    ) {
      const duplicate = this.one('SELECT * FROM requests WHERE id=?', input.id)
      if (duplicate) {
        if (
          duplicate.conversation !== id ||
          duplicate.text !== input.text ||
          duplicate.mode !== input.mode ||
          (JSON.parse(duplicate.plan).engine ?? 'hermes') !== (input.engine ?? 'hermes')
        )
          throw Error('Request identity conflict.')
        return { id: input.id }
      }
    }
    const stage = preview.write && request ? 'confirm' : request ? 'ready' : 'chat'
    // The conversation may have been removed while authentication was in flight.
    this.conversation(id)
    if (this.one('SELECT id FROM requests WHERE conversation=? AND active=1', id))
      throw Error('Wait for the current reply.')
    this.sql(
      'INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,1,NULL,NULL)',
      input.id,
      id,
      input.text,
      wire,
      input.mode,
      Date.now(),
      JSON.stringify(preview),
      stage,
      Number(request),
    )
    this.sql(
      "UPDATE conversations SET title=CASE WHEN title='New conversation' THEN ? ELSE title END,updated=? WHERE id=?",
      input.text.slice(0, 76),
      Date.now(),
      id,
    )
    void this.reply(input.id)
    return { id: input.id }
  }
  private stopping = new Map<string, Promise<void>>()
  private finishStop(key: string) {
    this.sql(
      "UPDATE requests SET active=0,stage='stopped',requested=0,error=NULL WHERE id=? AND stage='stopping'",
      key,
    )
    this.sql('DELETE FROM admissions WHERE request=?', key)
  }
  private async cancelAdmission(c: Row, key: string) {
    const pending = this.stopping.get(key)
    if (pending) return pending
    const admission = this.one('SELECT admission FROM admissions WHERE request=?', key)?.admission
    if (!admission) return // reply() handles a stop that arrives before the admission receipt.
    const cancel = this.gateway({ action: 'stop', session: c.session, admission })
      .then((result) => {
        if (!result.stopped) throw Error('Unconfirmed stop')
        this.finishStop(key)
      })
      .catch(() => {
        this.sql(
          "UPDATE requests SET error=? WHERE id=? AND stage='stopping'",
          'Hermes has not confirmed the stop. Retry Stop. Scheduling is disabled.',
          key,
        )
      })
      .finally(() => {
        this.stopping.delete(key)
        this.notify(c.id)
      })
    this.stopping.set(key, cancel)
    return cancel
  }
  async stopReply(id: string, key: string) {
    const c = this.conversation(id)
    const r = this.one('SELECT * FROM requests WHERE id=? AND conversation=?', key, id)
    if (!r || r.card) throw Error('Unknown chat turn.')
    if (r.stage === 'stopped') return { stopped: true }
    if (!r.active && r.stage !== 'ready') throw Error('The turn has ended. Check the task for live activity.')
    // Close the launch gate before the asynchronous Hermes RPC, even if a
    // completion or a late tool request races the operator.
    this.sql("UPDATE requests SET stage='stopping',requested=0,error=NULL WHERE id=?", key)
    this.notify(id)
    if (r.active) await this.cancelAdmission(c, key)
    else this.finishStop(key)
    this.notify(id)
    return { stopped: this.one('SELECT stage FROM requests WHERE id=?', key)?.stage === 'stopped' }
  }
  async reply(key: string) {
    const r = this.one('SELECT * FROM requests WHERE id=?', key)!
    const c = this.conversation(r.conversation, true)
    const live = { stream: '', tool: '' }
    this.live.set(c.id, live)
    try {
      const choice = JSON.parse(r.plan).chatModel
      const switchBack =
        choice?.provider === codex &&
        this.one(
          `SELECT json_extract(plan,'$.engine') AS engine FROM requests
          WHERE conversation=? AND rowid < (SELECT rowid FROM requests WHERE id=?)
          AND json_extract(plan,'$.chatModel') IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
          c.id,
          key,
        )?.engine === 'codex'
      const result = await this.gateway(
        {
          action: 'submit',
          session: c.session,
          input: key,
          ...(switchBack ? { switchBack: 'hermes' } : {}),
          text: r.wire,
          ...(choice ? { model: choice.model, provider: choice.provider, reasoning: choice.effort } : {}),
        },
        'orchestrator',
        (event) => {
          if (event.kind === 'delta') live.stream += event.text
          if (event.kind === 'activity') live.tool = event.tool
          if (event.kind === 'accepted') {
            if (event.admission) {
              this.sql('INSERT OR REPLACE INTO admissions VALUES(?,?)', key, event.admission)
              if (this.one("SELECT id FROM requests WHERE id=? AND stage='stopping'", key))
                void this.cancelAdmission(c, key)
            }
            this.notify(c.id)
          }
          if (event.kind === 'delta' || event.kind === 'activity')
            this.events.emit(c.id, { kind: 'stream', ...live })
        },
      )
      if (this.one("SELECT id FROM requests WHERE id=? AND stage IN ('stopping','stopped')", key)) {
        this.finishStop(key)
        return
      }
      if (result.outcome !== 'completed')
        throw Error('Hermes could not complete this message. Check the session and model.')
      this.sql(
        "UPDATE requests SET active=0,stage=CASE WHEN requested=1 AND mode!='chat' AND stage='chat' THEN 'ready' ELSE stage END WHERE id=?",
        key,
      )
      await this.schedule(key)
    } catch (e: any) {
      if (this.one("SELECT id FROM requests WHERE id=? AND stage IN ('stopping','stopped')", key)) {
        if (this.one('SELECT request FROM admissions WHERE request=?', key))
          await this.cancelAdmission(c, key)
        else
          this.sql(
            "UPDATE requests SET active=0,stage='failed',error=? WHERE id=? AND stage='stopping'",
            'Lost the connection before Hermes confirmed the stop. No assignment will start.',
            key,
          )
        return
      }
      this.nextProbe = 0
      const status = JSON.parse(r.plan).engine === 'codex' ? null : (await this.provider()).status
      const error =
        status === 'rate-limited'
          ? 'Quota exhausted. Refresh access after reset and resend this request.'
          : e.message
      this.sql("UPDATE requests SET active=0,error=?,stage='failed' WHERE id=? AND active=1", error, key)
    } finally {
      if (this.live.get(c.id) === live) this.live.delete(c.id)
      this.sql(
        "DELETE FROM admissions WHERE request=? AND NOT EXISTS(SELECT 1 FROM requests WHERE id=? AND stage='stopping')",
        key,
        key,
      )
      this.notify(c.id)
    }
  }
  async confirm(key: string, allow: boolean, push: boolean, autoPush = false, prSource?: string) {
    const r = this.one('SELECT * FROM requests WHERE id=?', key)
    if (!r) throw Error('Unknown request.')
    if (r.stage !== 'confirm') return { stage: r.stage }
    const plan = JSON.parse(r.plan)
    if (allow && (plan.fix?.sameBranch ? plan.fix.source : undefined) !== prSource)
      throw Error('Refresh the conversation and confirm the PR source branch.')
    if (allow && plan.push !== push) throw Error('Confirm the exact requested permissions.')
    if (autoPush) {
      if (!allow || !plan.write || plan.push || plan.fix?.merged || !canOfferPush(r.text))
        throw Error('Automatic delivery is unavailable for this request.')
      plan.autoPush = true
    }
    this.sql(
      "UPDATE requests SET stage=?, plan=? WHERE id=? AND stage='confirm'",
      allow ? 'ready' : 'declined',
      JSON.stringify(plan),
      key,
    )
    this.notify(r.conversation)
    if (allow) await this.schedule(key)
    return { ok: true }
  }
  async reviewAgain(key: string) {
    const detail = await this.run('details', { key })
    const pr = detail.comparison
    if (
      !pr ||
      detail.write ||
      !detail.review ||
      !detail.cards.length ||
      !detail.cards.every((card: Row) => card.status === 'done')
    )
      throw Error('Choose a completed read-only PR review.')
    const root = detail.cards[0].root
    const prior = this.one("SELECT rowid,* FROM requests WHERE card=? AND stage='assigned'", root)
    if (!prior) throw Error('Open the original project conversation to request a review.')
    const c = this.conversation(prior.conversation)
    const original = JSON.parse(prior.plan)
    if (
      !original.target ||
      original.write ||
      original.push ||
      reviewUrl(original.target) !== pr.url ||
      !root.startsWith(c.project + '~')
    )
      throw Error('Review project mismatch.')
    const text = recheckFindings + '\n' + pr.url
    const preview = plan(c.project, text)
    if (preview.write || preview.push || !preview.target || preview.suggested !== 'review-change')
      throw Error('Only a read-only PR review can start here.')
    // A second click, another tab or a lost response must reuse the replacement.
    const id = crypto.randomUUID()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const newer = this.one(
        `SELECT id FROM requests WHERE conversation=? AND rowid>? AND mode!='chat'
          AND stage NOT IN ('failed','declined','chat') AND json_extract(plan,'$.target.prId')=?
          AND json_extract(plan,'$.target.workspaceId')=? AND json_extract(plan,'$.target.repoId')=?
          ORDER BY rowid DESC LIMIT 1`,
        c.id,
        prior.rowid,
        pr.prId,
        pr.workspaceId,
        pr.repoId,
      )
      if (newer) {
        this.db.exec('COMMIT')
        return { conversation: c.id, request: newer.id }
      }
      if (this.one('SELECT id FROM requests WHERE conversation=? AND active=1', c.id))
        throw Error('Wait for the current reply.')
      const at = Date.now()
      this.sql(
        "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'ready',1,0,NULL,NULL)",
        id,
        c.id,
        text,
        c.project + ': ' + text,
        'task',
        at,
        JSON.stringify({ ...preview, engine: original.engine }),
      )
      this.sql('UPDATE conversations SET updated=? WHERE id=?', at, c.id)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    this.notify(c.id)
    await this.schedule(id)
    return { conversation: c.id, request: id }
  }
  async schedule(key: string) {
    const r = this.one(
      "SELECT * FROM requests WHERE id=? AND stage IN ('ready','setup','review-error') AND active=0",
      key,
    )
    if (!r) return
    const c = this.conversation(r.conversation, true)
    const { chatModel: _, engine, autoPush, replaces: _replaces, ...preview } = JSON.parse(r.plan)
    const staff = await this.agents(true)
    let catalog: Map<string, string[]> | undefined
    if (engine === 'codex') {
      try {
        catalog = await this.native.prepare()
      } catch (error: any) {
        this.sql(
          "UPDATE requests SET stage='setup',error=? WHERE id=? AND stage IN ('ready','setup','review-error')",
          error.message,
          key,
        )
        this.notify(c.id)
        return
      }
    }
    const missing = preview.roles.filter(
      (role: string) =>
        !staff.some((a) => a.role === role && a.ready && (catalog ? a.provider === codex : a.auth)),
    )
    const models = !catalog && staff.some((a) => a.provider === codex) ? (await this.provider()).models : null
    if (models || catalog) {
      for (const a of staff.filter((a) => preview.roles.includes(a.role) && (catalog || a.auth))) {
        const choice = selectModel({ id: c.project, request: r.text, workflow: preview.suggested }, a.role, a)
        if (catalog && !catalog.get(choice.model)?.includes(choice.effort))
          missing.push(a.role + ' (Codex Native · ' + choice.model + ' · ' + choice.effort + ' unavailable)')
        if (models && !models.includes(choice.model))
          missing.push(a.role + ' (' + choice.model + ' unavailable)')
      }
    }
    if (missing.length) {
      const profile = staff.find((a) => missing.includes(a.role) && a.installationIssue)
      const reason =
        profile?.installationIssue ||
        (catalog
          ? 'Check Codex Native access and model settings.'
          : staff.some((a) => a.status === 'rate-limited')
            ? 'Quota exhausted. Refresh access after reset, then retry.'
            : 'Check access in Settings, then retry.')
      this.sql(
        "UPDATE requests SET stage='setup',error=? WHERE id=? AND stage IN ('ready','setup','review-error')",
        reason + ' ' + missing.join(', '),
        key,
      )
      this.notify(c.id)
      return
    }
    if (
      !this.sql(
        "UPDATE requests SET stage='launching',error=NULL WHERE id=? AND stage IN ('ready','setup','review-error')",
        key,
      ).changes
    )
      return
    this.notify(c.id)
    try {
      // Use the same pinned target the Orchestrator saw, even after a restart or setup retry.
      const prefix = c.project + ': '
      if (!r.wire.startsWith(prefix)) throw Error('Request project mismatch.')
      const target = preview.target
      if (
        !target &&
        !preview.write &&
        preview.suggested === 'review-change' &&
        this.prepare(c.project, r.text, c.id, 'task').preview.target
      )
        throw Error(missingReviewTarget)
      const history = target
        ? this.all(
            `SELECT id,card FROM requests WHERE conversation=? AND rowid < (SELECT rowid FROM requests WHERE id=?)
           AND stage='assigned' AND card IS NOT NULL AND mode!='chat'
           AND json_extract(plan,'$.target.workspaceId')=? AND json_extract(plan,'$.target.repoId')=?
           AND json_extract(plan,'$.target.prId')=? ORDER BY rowid DESC`,
            c.id,
            key,
            target.workspaceId,
            target.repoId,
            target.prId,
          )
        : []
      const out = await this.run('launch', {
        id: c.project,
        memoryVersion: this.one('SELECT 1 FROM memory_sessions WHERE conversation=?', c.id) ? 1 : undefined,
        text: preview.fix ? r.text : r.wire.slice(prefix.length),
        request: key,
        engine,
        preview,
        autoPush,
        history,
      })
      this.sql(
        "UPDATE requests SET stage='assigned',card=?,error=? WHERE id=?",
        c.project + '~' + out.card,
        out.warning || null,
        key,
      )
    } catch (e: any) {
      this.sql(
        'UPDATE requests SET stage=?,error=? WHERE id=?',
        e.review ? 'review-error' : 'failed',
        e.message,
        key,
      )
    }
    this.notify(c.id)
  }
  recover() {
    // Durable Hermes input IDs make chat replay safe. Never retry a partially created worktree.
    this.sql(
      "UPDATE requests SET stage='failed',error='Interrupted during launch. Check Tasks before starting again.' WHERE stage='launching'",
    )
    // Never resubmit a turn the user stopped. Retry cancellation only by its saved admission.
    this.sql(
      "UPDATE requests SET active=0,stage='failed',error=? WHERE stage='stopping' AND id NOT IN (SELECT request FROM admissions)",
      'Interrupted before Hermes confirmed the stop. No assignment will start.',
    )
    for (const r of this.all("SELECT id,conversation FROM requests WHERE stage='stopping'"))
      void this.cancelAdmission(this.conversation(r.conversation, true), r.id)
    for (const r of this.all(
      "SELECT id,active FROM requests WHERE (active=1 AND stage!='stopping') OR stage='ready'",
    )) {
      if (r.active) void this.reply(r.id)
      else void this.schedule(r.id)
    }
  }
}
