import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { source, root } from './paths.ts'
import { metadata, pullFixture, type PullSnapshot, type Sample } from './fixture.ts'
import { Conflict, Lab, EngineConnections } from './experiments.ts'
import { scenarios, engines, type Experiment } from './contracts.ts'

// Loaded only on benchmark requests. No second server, session or launcher.
export function registerBenchmark(
  api: FastifyInstance,
  factory?: () => Lab,
  loadPR?: (id: string, prId: number) => Promise<PullSnapshot>,
) {
  const connections = new EngineConnections()
  let state: Lab | undefined
  let preparing: Promise<void> | undefined
  async function prepare() {
    if (!factory && !existsSync(join(root, 'review.json'))) {
      await promisify(execFile)(process.execPath, [join(source, 'prepare.ts')], { timeout: 360000 })
    }
    state = factory ? factory() : new Lab(undefined, connections.clients, undefined, connections)
  }
  function lab() {
    if (!state) throw Error('Review benchmark is unavailable.')
    return state
  }
  api.addHook('preHandler', async (req) => {
    if (!factory && req.routeOptions.url?.startsWith('/api/engines/')) return
    if (state) return
    try {
      await (preparing ??= prepare())
    } catch {
      preparing = undefined
      throw Error(
        'Could not prepare BMAD Code Review. Run npm run benchmark:prepare in the Stackato checkout.',
      )
    }
  })
  api.addHook('onClose', async () => {
    connections.loginSignals.forEach((c) => c.abort())
    if (!state) return
    state.active?.abort.abort()
    state.loginSignals.forEach((c) => c.abort())
    if (!state.active && !factory) state.db.close()
  })
  const id = (p: unknown) => z.object({ id: z.uuid() }).parse(p).id
  const engine = (p: unknown) => z.object({ id: z.enum(engines) }).parse(p).id
  const scenario = z.enum(Object.keys(scenarios) as [keyof typeof scenarios, ...(keyof typeof scenarios)[]])
  let prepared: Sample | undefined
  let expiry: NodeJS.Timeout | undefined
  api.addHook('onClose', async () => {
    clearTimeout(expiry)
  })
  api.post('/api/experiments/preview', async (req) => {
    const choice = z
      .discriminatedUnion('scenario', [
        z
          .object({
            scenario: z.literal('pr'),
            project: z.string().regex(/^[a-z][a-z0-9-]{0,38}$/),
            prId: z.int().positive(),
          })
          .strict(),
        z.object({ scenario: scenario.exclude(['pr']) }).strict(),
      ])
      .parse(req.body)
    if (choice.scenario !== 'pr') return metadata(lab().synthetic(choice.scenario))
    if (!loadPR) throw new Conflict('PR snapshots are unavailable.')
    const snapshot = await loadPR(choice.project, choice.prId)
    if (snapshot.project !== choice.project || snapshot.prId !== choice.prId)
      throw new Conflict('PR identity mismatch.')
    prepared = pullFixture(lab().dir, snapshot)
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      prepared = undefined
    }, 15 * 60000).unref()
    return metadata(prepared)
  })
  api.get('/api/engines', async (req) => {
    const { id } = z.object({ id: z.enum(engines).optional() }).parse(req.query)
    const { packet, hash, version, head, base, fixture } = lab().sample
    return {
      scope: lab().sample.scope,
      fixture,
      hash,
      version,
      head,
      base,
      model: packet.model,
      effort: packet.effort,
      engines: await Promise.all((id ? [id] : engines).map((k) => lab().inspect(k))),
    }
  })
  api.get('/api/engines/:id', async (req) => (state ?? connections).inspect(engine(req.params)))
  api.post('/api/engines/:id/login', async (req) => {
    const client = state ?? connections
    client.login(engine(req.params))
    return { ok: true }
  })
  api.post('/api/engines/:id/cancel', async (req) => {
    const client = state ?? connections
    client.loginSignals.get(engine(req.params))?.abort()
    return { ok: true }
  })
  api.get('/api/experiments', async () => lab().list())
  api.post('/api/experiments', async (req) => {
    const body = z
      .object({
        id: z.uuid(),
        mode: z.enum([...engines, 'both']),
        scenario: scenario.default('shipping'),
        confirmPR: z.literal(true).optional(),
        hash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .strict()
      .parse(req.body)
    if (body.scenario === 'pr' && !body.confirmPR)
      throw new Conflict('Confirm sharing this PR snapshot before starting.')
    const prev = lab().get(body.id)
    if (
      prev &&
      prev.hash === body.hash &&
      prev.scope?.scenario === body.scenario &&
      body.mode === (prev.runs.length === 2 ? 'both' : prev.runs[0].engine)
    )
      return prev
    const sample = body.scenario === 'pr' ? prepared : lab().synthetic(body.scenario)
    if (!sample || ((body.hash || body.scenario === 'pr') && body.hash !== sample.hash))
      throw new Conflict('Snapshot expired or changed. Select it again.')
    return lab().start(body.id, body.mode, sample)
  })
  api.get(
    '/api/experiments/:id/report',
    async (req, res) => lab().get(id(req.params)) ?? res.code(404).send({ error: 'Unknown report.' }),
  )
  api.post(
    '/api/experiments/:id/stop',
    async (req, res) => lab().stop(id(req.params)) ?? res.code(404).send({ error: 'Unknown experiment.' }),
  )
  api.get('/api/experiments/:id/events', async (req, res) => {
    const key = id(req.params)
    const data = lab().get(key)
    if (!data) return res.code(404).send({ error: 'Unknown experiment.' })
    res.hijack()
    res.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    const push = (report: Experiment) => {
      if (res.raw.writableEnded || res.raw.destroyed) return
      res.raw.write('data: ' + JSON.stringify(report) + '\n\n')
      if (report.runs.every((r) => r.status !== 'running' && r.status !== 'queued')) res.raw.end()
    }
    const keep = setInterval(() => !res.raw.writableEnded && res.raw.write(': alive\n\n'), 15000)
    lab().events.on(key, push)
    res.raw.on('close', () => {
      clearInterval(keep)
      lab().events.off(key, push)
    })
    push(data)
  })
}
