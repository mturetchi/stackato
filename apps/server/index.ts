import { memoryRoutes } from './memory.ts'
import { registerNative } from './native.ts'
import fastify from 'fastify'
import { registerBenchmark } from '../lab/routes.ts'
import { Conflict, type Lab } from '../lab/experiments.ts'
import cookie from '@fastify/cookie'
import serve from '@fastify/static'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { connection } from '../../packages/hermes-client/atlassian.mjs'
import { bitbucketOrigin } from '../../scripts/review.mjs'
import { Workspace, ui } from './service.ts'
import { removedProjects, defaultBrief } from '../../scripts/project-store.mjs'
import { roles, source, mkdir, changeProject } from '../../scripts/core.mjs'
import { cards, projects, project } from '../../packages/core/workspace.mjs'
import type { MetricSnapshot } from '../../packages/contracts/metrics.ts'
import * as dto from '../../packages/contracts/index.ts'

const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const key = z.string().regex(/^[a-z][a-z0-9-]{0,38}~t_[a-zA-Z0-9_-]+$/)
const params = (req: any) => req.params as Record<string, string>
const roleOf = (req: any) => z.enum(roles).parse(params(req).role)
const launchDir = join(ui, 'launch')
const lifetime = 7 * 24 * 3600
export function app(workspace: Workspace, port = 41768, benchmark?: () => Lab) {
  const api = fastify({ logger: false, bodyLimit: 64000 })
  const host = '127.0.0.1:' + port
  const ws = workspace
  mkdir(launchDir)
  api.register(cookie)
  if (ws.native) registerNative(api, ws.native, port)
  api.addHook('onRequest', async (req, res) => {
    res.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
    res.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    )
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return res.code(403).send({ error: 'Local origin required.' })
    if (!req.url.startsWith('/api/') && !req.routeOptions.url?.startsWith('/api/')) return
    res.header('Cache-Control', 'no-store')
    if (
      req.method !== 'GET' &&
      (!req.headers.origin || req.headers['content-type']?.split(';')[0] !== 'application/json')
    )
      return res.code(403).send({ error: 'Invalid request origin.' })
    if (req.url === '/api/session' && req.method === 'POST') return
    const token = req.cookies.stackato
    if (!token || !ws.one('SELECT digest FROM logins WHERE digest=? AND expires>?', hash(token), Date.now()))
      return res.code(401).send({ error: 'Open Stackato from the desktop launcher to sign in.' })
  })
  api.setErrorHandler((e: any, _req, res) => {
    if (e instanceof Conflict) return res.code(409).send({ error: e.message })
    const message = e instanceof z.ZodError ? 'Invalid selection or input.' : e.message
    res.code(400).send({
      error: /Command failed|SQLITE|spawn|ENOENT|^Cannot read/.test(message)
        ? 'Local service unavailable. Check setup and retry.'
        : message.slice(0, 300),
    })
  })
  api.post('/api/session', async (req, res) => {
    const token = z.object({ ticket: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body)
    const path = join(launchDir, hash(token.ticket))
    if (!existsSync(path) || Date.now() - statSync(path).mtimeMs > 90000)
      return res.code(401).send({ error: 'Launch link expired. Reopen Stackato.' })
    unlinkSync(path)
    const session = randomBytes(32).toString('hex')
    ws.sql('DELETE FROM logins WHERE expires<=?', Date.now())
    ws.sql('INSERT INTO logins VALUES(?,?)', hash(session), Date.now() + lifetime * 1000)
    res.setCookie('stackato', session, { httpOnly: true, sameSite: 'strict', maxAge: lifetime, path: '/api' })
    return { ok: true }
  })
  memoryRoutes(api)
  api.get('/api/health', async () => {
    const [gateway, agents] = await Promise.all([
      ws.gateway({ action: 'health' }).catch(() => null),
      ws.agents(),
    ])
    return {
      online: !!gateway,
      version: gateway?.version,
      installed: agents.filter((a) => a.installed ?? a.ready).length,
    }
  })
  api.get('/api/projects', async () => projects())
  api.get('/api/projects/deleted', async () => removedProjects())
  api.post('/api/projects', async (req) => {
    const input = dto.projectCreate.parse(req.body)
    return ws.run('createProject', { ...input, brief: input.brief || defaultBrief })
  })
  function requireIdle(id: string) {
    if (
      ws.one(
        `SELECT 1 FROM requests r JOIN conversations c ON r.conversation=c.id
      WHERE c.project=? AND (r.active=1 OR r.stage IN ('ready','launching','stopping'))`,
        id,
      ) ||
      cards(id).some((c: dto.Card) => ['ready', 'review', 'running'].includes(c.status))
    )
      throw Error('This project has active work. Finish or stop it before changing the project.')
  }
  api.put('/api/projects/:id', async (req) => {
    const { id } = params(req)
    const input = dto.projectEdit.parse(req.body)
    requireIdle(id)
    return changeProject('edit', { ...input, id, brief: input.brief || defaultBrief })
  })
  api.delete('/api/projects/:id', async (req) => {
    const { id } = params(req)
    const input = dto.projectRevision.parse(req.body)
    requireIdle(id)
    return changeProject('remove', { ...input, id })
  })
  api.post('/api/projects/:id/restore', async (req) =>
    ws.run('restoreProject', { ...dto.projectRevision.parse(req.body), id: params(req).id }),
  )
  api.get('/api/notifications', async () => ws.notifications.feed())
  api.post('/api/notifications/read', async (req) => {
    const selection = dto.notificationRead.parse(req.body)
    if ('through' in selection) ws.sql('UPDATE notifications SET seen=1 WHERE id<=?', selection.through)
    else ws.sql('UPDATE notifications SET seen=1 WHERE id=?', selection.id)
    return ws.notifications.feed()
  })
  api.post('/api/notifications/test', async (req) => {
    z.object({}).strict().parse(req.body)
    if (!ws.notifications.enabled()) throw Error('Enable desktop notifications first.')
    await ws.notifications.send('Stackato notifications', 'Desktop notifications are working.')
    return { ok: true }
  })
  api.get('/api/agents', async () => ws.agents())
  let oauth: AbortController | undefined
  let atlassian: dto.Atlassian | undefined
  api.get('/api/integrations/atlassian', async () => {
    if (atlassian && atlassian.state !== 'connected') return atlassian
    const status = await connection()
    return oauth ? atlassian : status
  })
  api.post('/api/integrations/atlassian/login', async (req) => {
    const { project: selected } = dto.atlassianLogin.parse(req.body ?? {})
    const verify = selected ? bitbucketOrigin(project(selected).repo) : undefined
    if (oauth) return atlassian
    const controller = (oauth = new AbortController())
    atlassian = { state: 'waiting' }
    // Only the initiating POST receives the short-lived authorization URL.
    // Polling returns status only, including after cancellation or reload.
    return new Promise<dto.AtlassianLoginResult>((resolve) => {
      void connection(true, controller.signal, verify, (authorize: string) => {
        if (oauth === controller) resolve({ state: 'waiting', authorize })
      }).then((status) => {
        if (oauth !== controller) return resolve({ state: 'cancelled' })
        atlassian = status
        oauth = undefined
        resolve(status)
      })
    })
  })
  api.post('/api/integrations/atlassian/cancel', async () => {
    oauth?.abort()
    oauth = undefined
    return (atlassian = { state: 'cancelled' })
  })
  api.addHook('onClose', async () => {
    oauth?.abort()
  })
  const base = '/api/providers/openai-codex'
  api.get('/api/benchmarks', async () => ws.comparisonStatus())
  api.post('/api/benchmarks', async () => ws.compare())
  api.get('/api/providers', async () => [await ws.provider()])
  api.get(base + '/models', async () => {
    const { status, models, checked } = await ws.provider()
    return { status, models, checked }
  })
  api.get(base + '/usage', async () => {
    const { status, plan, windows, checked } = await ws.provider()
    return { status, plan, windows, checked }
  })
  api.post(base + '/refresh', async () => ws.provider(true))
  for (const prefix of [base, '/api/agents/:role']) {
    api.post(prefix + '/login', async (req) => ws.login(params(req).role ? roleOf(req) : 'orchestrator'))
    api.get(prefix + '/login', async () => ws.signins.get('orchestrator') || { state: 'idle' })
    api.post(prefix + '/cancel', async () => {
      ws.logins.get('orchestrator')?.abort()
      return { ok: true }
    })
  }
  api.get('/api/agents/:role/model', async (req) => ws.agent(roleOf(req)))
  api.post('/api/agents/:role/model', async (req) => ws.updateModel(roleOf(req), dto.model.parse(req.body)))
  api.post('/api/agents/:role/test', async (req) => ws.testAgent(roleOf(req)))
  api.get(
    '/api/tasks/:id/models',
    async (req) => (await ws.run('details', { key: key.parse(params(req).id) })).models || [],
  )
  api.get('/api/preferences', async () =>
    Object.fromEntries(ws.all('SELECT * FROM preferences').map((r) => [r.key, JSON.parse(r.value)])),
  )
  api.post('/api/preferences', async (req) => {
    const change = dto.preferences.parse(req.body)
    if (change.conversation) ws.conversation(change.conversation)
    for (const [k, v] of Object.entries(change))
      ws.sql('INSERT OR REPLACE INTO preferences VALUES(?,?)', k, JSON.stringify(v))
    return { ok: true }
  })
  api.get('/api/conversations', async (req) =>
    ws.conversations(
      z
        .object({ removed: z.enum(['true', 'false']).optional() })
        .strict()
        .parse(req.query).removed === 'true',
    ),
  )
  api.post('/api/conversations/:id/remove', async (req) => {
    z.object({ confirm: z.literal(true) })
      .strict()
      .parse(req.body)
    return ws.setRemoved(dto.id.parse(params(req).id), true)
  })
  api.post('/api/conversations/:id/restore', async (req) =>
    ws.setRemoved(dto.id.parse(params(req).id), false),
  )
  api.post('/api/conversations', async (req) => {
    const input = dto.chat.parse(req.body)
    return ws.create(input.id, input.project)
  })
  api.get('/api/conversations/:id', async (req) => ws.history(dto.id.parse(params(req).id)))
  api.post('/api/conversations/:id/messages', async (req) =>
    ws.send(dto.id.parse(params(req).id), dto.message.parse(req.body)),
  )
  api.post('/api/conversations/:id/stop', async (req) =>
    ws.stopReply(dto.id.parse(params(req).id), dto.stopReply.parse(req.body).request),
  )
  api.get('/api/conversations/:id/events', (req, res) => {
    const c = ws.conversation(dto.id.parse(params(req).id))
    res.hijack()
    res.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    const emit = (data: unknown) => res.raw.write('data: ' + JSON.stringify(data) + '\n\n')
    ws.events.on(c.id, emit)
    let last = ''
    const update = () => {
      try {
        const next = JSON.stringify(cards(c.project))
        if (next !== last) {
          emit({ kind: 'board' })
          last = next
        } else res.raw.write(': heartbeat\n\n')
      } catch {
        emit({ kind: 'offline' })
      }
    }
    emit({ kind: 'refresh' })
    update()
    const timer = setInterval(update, 4500)
    res.raw.once('close', () => {
      clearInterval(timer)
      ws.events.off(c.id, emit)
    })
  })
  api.get('/api/projects/:id/pull-requests', async (req) => {
    const { id } = params(req)
    project(id)
    const { page } = dto.pullRequestQuery.parse(req.query)
    return ws.run('pullRequests', { id, page })
  })
  api.get('/api/projects/:id/tasks', async (req) => cards(params(req).id))
  // Concurrent dashboard reads share one worker. Never cache ratings or authorize
  // a score from a browser-supplied project path, role, or card number.
  let reading: Promise<MetricSnapshot> | undefined
  async function metrics(): Promise<MetricSnapshot> {
    reading ??= ws.run('metrics', {}).finally(() => {
      reading = undefined
    })
    return reading
  }
  api.get('/api/metrics', async () => {
    const snapshot = await metrics()
    const ratings = new Map(ws.all('SELECT uid, rating FROM metric_ratings').map((r) => [r.uid, r.rating]))
    for (const task of snapshot.tasks) {
      task.rating = ratings.get(task.uid)
      for (const run of task.runs) run.rating = ratings.get(run.uid)
    }
    return snapshot
  })
  api.post('/api/metrics/ratings', async (req) => {
    const { uid, rating } = z
      .object({
        uid: z.string().regex(/^[a-f0-9]{64}$/),
        rating: z.enum(['correct', 'partial', 'incorrect']).nullable(),
      })
      .strict()
      .parse(req.body)
    const snapshot = await metrics()
    if (
      !snapshot.tasks.some(
        (t) => (t.uid === uid && t.status === 'done') || t.runs.some((r) => r.uid === uid && r.end != null),
      )
    )
      throw Error('Result unavailable. Refresh Metrics.')
    if (rating === null) ws.sql('DELETE FROM metric_ratings WHERE uid=?', uid)
    else ws.sql('INSERT OR REPLACE INTO metric_ratings VALUES(?,?,?)', uid, rating, Date.now())
    return { ok: true }
  })
  api.get('/api/projects/:id/quality', async (req) => {
    const { id } = params(req)
    project(id)
    return ws.run('quality', { id })
  })
  api.post('/api/projects/:id/preview', async (req) => {
    const { text, conversation, mode } = dto.preview.parse(req.body)
    return ws.prepare(params(req).id, text, conversation, mode).preview
  })
  api.get('/api/tasks/:id', async (req) => ws.run('details', { key: key.parse(params(req).id) }))
  api.get('/api/tasks/:id/evidence', async (req) => ws.run('details', { key: key.parse(params(req).id) }))
  api.get('/api/tasks/:id/diff', async (req) =>
    ws.run('diff', {
      key: key.parse(params(req).id),
      file: z.object({ file: z.string().min(1) }).parse(req.query).file,
    }),
  )
  api.get('/api/tasks/:id/comment-status', async (req) =>
    ws.run('commentStatus', { key: key.parse(params(req).id) }),
  )
  api.post('/api/tasks/:id/review-again', async (req) => {
    z.object({ confirm: z.literal(true) })
      .strict()
      .parse(req.body)
    return ws.reviewAgain(key.parse(params(req).id))
  })
  api.post('/api/tasks/:id/comments', async (req) => {
    const { finding } = dto.comment.parse(req.body)
    return ws.run('comment', { key: key.parse(params(req).id), finding })
  })
  api.post('/api/tasks/:id/prepare-fix', async (req) => {
    z.object({}).strict().parse(req.body)
    return ws.prepareFix(dto.id.parse(params(req).id))
  })
  api.post('/api/tasks/:id/confirm', async (req) => {
    const d = dto.decision.parse(req.body)
    return ws.confirm(dto.id.parse(params(req).id), d.allow, d.push, d.autoPush, d.prSource)
  })
  api.post('/api/tasks/:id/publish', async (req) => {
    return ws.run('publish', { key: key.parse(params(req).id), ...dto.publication.parse(req.body) })
  })
  api.post('/api/tasks/:id/retry', async (req) => {
    const { retryPr } = dto.retry.parse(req.body ?? {})
    await ws.retry(dto.id.parse(params(req).id), retryPr)
    return { ok: true }
  })
  api.post('/api/tasks/:id/merge-review', async (req) => {
    const id = key.parse(params(req).id)
    const input = dto.mergeReview.parse(req.body)
    if (input.comparison) {
      const staff = await ws.agents(true)
      for (const role of input.next === 'qa' ? ['qa', 'reviewer'] : ['reviewer']) {
        const agent = staff.find(a => a.role === role)
        if (!agent?.ready || !agent.auth) throw Error('Connect the assigned specialists before continuing.')
        if (agent.provider === 'openai-codex') {
          const state = await ws.provider()
          if (state.status !== 'authenticated' || !state.models.includes(agent.model))
            throw Error('Check model access and quota before continuing.')
        }
      }
    }
    return ws.run('mergeReview', { key: id, ...input })
  })
  api.post('/api/tasks/:id/rework', async (req) => {
    const id = key.parse(params(req).id)
    const input = dto.rework.parse(req.body)
    const staff = await ws.agents(true)
    const team = (input.reviewCommit ? ['reviewer'] : ['developer', 'reviewer']).map((role) =>
      staff.find((a) => a.role === role),
    )
    if (team.some((a) => !a?.ready || !a.auth))
      throw Error(
        input.reviewCommit
          ? 'Connect Reviewer before continuing.'
          : 'Connect Developer and Reviewer before continuing.',
      )
    if (team.some((a) => a?.provider === 'openai-codex')) {
      const state = await ws.provider()
      if (state.status !== 'authenticated' || team.some((a) => a && !state.models.includes(a.model)))
        throw Error('Check model access and quota before continuing.')
    }
    return ws.run('rework', { key: id, ...input })
  })
  api.post('/api/tasks/:id/stop', async (req) =>
    ws.run('stop', { key: key.parse(params(req).id), ...dto.stopTask.parse(req.body) }),
  )
  api.post('/api/tasks/:id/resume', async (req) => {
    const id = key.parse(params(req).id)
    const card = cards(id.split('~')[0]).find((c: { id: string }) => c.id === id)
    if (!card || !(await ws.agents(true)).some((a) => a.role === card.role && a.ready && a.auth))
      throw Error('Connect the assigned agent first.')
    if (
      card.model &&
      card.provider === 'openai-codex' &&
      (await ws.agents()).some((a) => a.provider === 'openai-codex')
    ) {
      const state = await ws.provider()
      if (state.status !== 'authenticated' || !state.models.includes(card.model))
        throw Error('Check access and quota for ' + card.model + ' before resuming.')
    }
    return ws.run('resume', { key: id, ...dto.answer.parse(req.body) })
  })
  api.get('/api/projects/:id/memory', async (req) => {
    const { id } = params(req)
    project(id)
    return ws.run('memory', { action: 'list', id })
  })
  api.post('/api/projects/:id/onboard', async (req) => {
    const { id } = params(req)
    project(id)
    return ws.run('onboard', { id })
  })
  api.post('/api/projects/:id/memory/:entry/:action', async (req) => {
    const { id, entry, action } = params(req)
    project(id)
    return ws.run('memory', {
      id,
      entry: z
        .string()
        .regex(/^[a-f0-9]{20}$/)
        .parse(entry),
      action: z.enum(['approve', 'forget']).parse(action),
    })
  })
  api.register(async (scope) =>
    registerBenchmark(scope, benchmark, (id, prId) => ws.run('benchmarkPR', { id, prId })),
  )
  api.get('/benchmark', async (_req, res) => res.sendFile('index.html'))
  api.register(serve, { root: join(source, 'apps/web/dist'), index: 'index.html' })
  return api
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077)
  const ws = new Workspace()
  const api = app(ws)
  const instance = randomBytes(32).toString('hex')
  api.get('/instance', async () => hash(instance))
  await api.listen({ host: '127.0.0.1', port: 41768 })
  writeFileSync(join(ui, 'instance'), instance, { mode: 0o600 })
  const stopWatching = ws.notifications.watch()
  api.server.once('close', stopWatching)
  ws.recover()
  console.log('Stackato listening on loopback.')
}
