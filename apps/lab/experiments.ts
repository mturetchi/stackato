import { DatabaseSync } from 'node:sqlite'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { explore, type Call } from './explore.ts'
import { fixture, metadata, type Sample } from './fixture.ts'
import { CodexEngine, PolicyError } from './codex.ts'
import { HermesEngine } from './hermes.ts'
import { root, directory } from './paths.ts'
import type {
  ExecutionEngine,
  EngineId,
  Experiment,
  Run,
  Availability,
  Scenario,
  Progress,
} from './contracts.ts'
import { engines } from './contracts.ts'

// Hermes splits the prompt into fresh, cache-read and cache-write buckets.
// Codex includes its cached input in the input counter. Both include reasoning in output.
export function totalTokens({ engine, usage }: Pick<Run, 'engine' | 'usage'>) {
  const { input, output, cached, cacheWrite } = usage
  if (input == null || output == null) return
  if (engine === 'codex') return input + output
  if (cached != null && cacheWrite != null) return input + cached + cacheWrite + output
}

export class Conflict extends Error {}
type Active = { data: Experiment; abort: AbortController }
const pending = (r: Run) => ['running', 'queued'].includes(r.status)
export class EngineConnections {
  clients: Record<EngineId, ExecutionEngine>
  constructor(
    clients: Record<EngineId, ExecutionEngine> = { codex: new CodexEngine(), hermes: new HermesEngine() },
  ) {
    this.clients = clients
  }
  loginState = new Map<EngineId, Availability>()
  loginSignals = new Map<EngineId, AbortController>()
  checking = new Map<EngineId, Promise<Availability>>()
  async inspect(id: EngineId): Promise<Availability> {
    const current = this.loginState.get(id)
    if (current?.status === 'signing-in') return current
    if (!this.checking.has(id)) {
      const task = this.clients[id]
        .inspect(AbortSignal.timeout(id === 'hermes' ? 120000 : 20000))
        .catch((): Availability => ({
          id,
          models: [],
          status: 'unavailable',
          error: 'Check the local ' + (id === 'codex' ? 'Codex CLI and Bubblewrap.' : 'Hermes installation.'),
        }))
        .finally(() => this.checking.delete(id))
      this.checking.set(id, task)
    }
    const info = await this.checking.get(id)!
    if (current?.error && info.status !== 'authenticated') info.error = current.error
    return info
  }
  login(id: EngineId) {
    const client = this.clients[id]
    if (id === 'hermes' || !client.login)
      throw new Conflict('Hermes uses the shared OpenAI connection. Manage it in Settings.')
    if (this.loginSignals.has(id)) throw new Conflict('Finish or stop the current operation first.')
    const state: Availability = { id, status: 'signing-in', models: [] }
    this.loginState.set(id, state)
    const controller = new AbortController()
    this.loginSignals.set(id, controller)
    const timer = setTimeout(() => controller.abort(), 900000)
    void client
      .login((device) => {
        const url = new URL(device.url)
        if (
          url.protocol !== 'https:' ||
          !['auth.openai.com', 'openai.com', 'chatgpt.com'].includes(url.hostname)
        )
          throw Error('Unexpected device URL')
        state.device = device
      }, controller.signal)
      .then(() => {
        this.loginState.delete(id)
      })
      .catch(() => {
        this.loginState.set(id, {
          id,
          status: 'unauthenticated',
          models: [],
          error: 'Sign-in stopped or expired. Start a new sign-in.',
        })
      })
      .finally(() => {
        clearTimeout(timer)
        this.loginSignals.delete(id)
      })
  }
}
export class Lab {
  db: DatabaseSync
  clients: Record<EngineId, ExecutionEngine>
  events = new EventEmitter()
  active?: Active
  sample: Sample
  dir: string
  samples = new Map<Scenario, Sample>()
  synthetic(scenario: Exclude<Scenario, 'pr'>) {
    if (!this.samples.has(scenario)) this.samples.set(scenario, fixture(this.dir, scenario))
    return this.samples.get(scenario)!
  }
  connections: EngineConnections
  limit: number
  constructor(
    dir = directory(root),
    clients: Record<EngineId, ExecutionEngine> = { codex: new CodexEngine(), hermes: new HermesEngine() },
    limit = 900000,
    connections = new EngineConnections(clients),
  ) {
    this.clients = clients
    this.connections = connections
    this.limit = limit
    this.dir = dir
    this.sample = this.synthetic('shipping')
    this.db = new DatabaseSync(join(dir, 'experiments.db'))
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS experiments (id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL, active INTEGER NOT NULL)',
    )
    for (const row of this.db.prepare('SELECT data FROM experiments WHERE active=1').all()) {
      const data: Experiment = JSON.parse(String(row.data))
      for (const r of data.runs)
        if (pending(r)) {
          r.status = 'interrupted'
          r.error = 'Server restarted. Start a new experiment manually.'
          data.events.push({ engine: r.engine, at: Date.now(), message: r.error })
        }
      this.save(data)
    }
  }
  save(data: Experiment) {
    this.db
      .prepare('INSERT OR REPLACE INTO experiments VALUES (?,?,?,?)')
      .run(data.id, data.created, JSON.stringify(data), Number(data.runs.some(pending)))
    this.events.emit(data.id, data)
  }
  get(id: string): Experiment | undefined {
    const row = this.db.prepare('SELECT data FROM experiments WHERE id=?').get(id)
    return row ? JSON.parse(String(row.data)) : undefined
  }
  list() {
    return this.db
      .prepare('SELECT data FROM experiments ORDER BY created DESC LIMIT 50')
      .all()
      .map((row) => {
        const { id, fixture, created, runs }: Experiment = JSON.parse(String(row.data))
        return { id, fixture, created, runs: runs.map(({ engine, status }) => ({ engine, status })) }
      })
  }
  get loginSignals() {
    return this.connections.loginSignals
  }
  inspect(id: EngineId) {
    return this.connections.inspect(id)
  }
  login(id: EngineId) {
    if (this.active) throw new Conflict('Finish or stop the current operation first.')
    this.connections.login(id)
  }
  start(id: string, mode: EngineId | 'both', sample = this.sample) {
    const choices = mode === 'both' ? [...engines] : [mode]
    const prev = this.get(id)
    if (prev) {
      if (prev.hash !== sample.hash || prev.runs.map((r) => r.engine).join() !== choices.join())
        throw new Conflict('Request already used for another mode or snapshot.')
      return prev
    }
    if (this.active || this.loginSignals.size)
      throw new Conflict('Finish or stop the current operation first.')
    const { packet } = sample
    const meta = metadata(sample)
    const data: Experiment = {
      id,
      ...meta,
      model: packet.model,
      effort: packet.effort,
      created: Date.now(),
      events: [],
      runs: choices.map((engine) => ({ engine, status: 'queued', usage: {} })),
    }
    this.save(data)
    const job = { data, abort: new AbortController() }
    this.active = job
    void this.execute(job, sample).finally(() => {
      if (this.active === job) this.active = undefined
    })
    return data
  }
  async execute(job: Active, sample: Sample) {
    const { packet } = sample
    const { data, abort } = job
    const stopRemaining = () => {
      for (const run of data.runs)
        if (pending(run)) {
          run.status = 'stopped'
          run.ended = Date.now()
          run.error = 'Stopped before completion.'
        }
    }
    try {
      for (const r of data.runs) {
        if (abort.signal.aborted) break
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(this.limit)])
        r.started = Date.now()
        r.status = 'running'
        const record: Progress = (message, usage) => {
          if (r.status !== 'running' || signal.aborted) return
          Object.assign(r.usage, usage)
          r.totalTokens = totalTokens(r)
          data.events.push({ at: Date.now(), engine: r.engine, message })
          this.save(data)
        }
        record('Checking sign-in, model and effort')
        try {
          // Check the whole pair before the first billable turn. Check the second account again at handoff.
          for (const candidate of data.runs.slice(data.runs.indexOf(r))) {
            const name = candidate.engine === 'codex' ? 'Codex Native' : 'Hermes'
            const status = await this.clients[candidate.engine].inspect(signal)
            signal.throwIfAborted()
            if (status.status !== 'authenticated')
              throw Error(name + ' account is ' + status.status + '. Check the connection and try again.')
            if (!status.models.includes(packet.model))
              throw Error(name + ' model or effort unavailable. No fallback used.')
          }
          r.submitted = Date.now()
          record('Submitting the read-only packet')
          const call: Call = (p, notify) => {
            signal.throwIfAborted()
            r.calls = (r.calls ?? 0) + 1
            record('Model call ' + r.calls)
            return this.clients[r.engine].review(p, notify, signal)
          }
          const raw = sample.tools ? await explore(sample, call, record, signal) : await call(packet, record)
          signal.throwIfAborted()
          r.permissions = true
          try {
            Object.assign(r, sample.grade(raw))
          } catch {
            throw Error('The engine returned an invalid findings report. No score assigned.')
          }
          r.status = 'completed'
        } catch (e) {
          if (e instanceof PolicyError) r.permissions = false
          r.status = abort.signal.aborted ? 'stopped' : signal.aborted ? 'timed-out' : 'failed'
          r.error =
            r.status === 'stopped'
              ? 'Stopped by user.'
              : r.status === 'timed-out'
                ? 'Time limit reached. No retry.'
                : e instanceof Error && !('code' in e)
                  ? e.message
                  : 'Engine unavailable. Check the installation.'
        } finally {
          r.ended = Date.now()
          data.events.push({ at: r.ended, engine: r.engine, message: r.error || 'Report ready' })
          if (r.status !== 'completed') stopRemaining()
          this.save(data)
        }
        if (r.status !== 'completed') break
      }
    } finally {
      if (data.runs.some(pending)) {
        stopRemaining()
        this.save(data)
      }
    }
  }
  stop(id: string) {
    if (this.active?.data.id === id) this.active.abort.abort()
    return this.get(id)
  }
}
