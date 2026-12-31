import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { settings, install } from '../../packages/engram-client/index.mjs'
import { list, logs, propose, act, registered, rateRecall } from '../../packages/memory/store.mjs'
import { disconnect, team, startLogin } from '../../packages/knowledge-client/index.mjs'

const lesson = z.object({ title: z.string().max(120), note: z.string().max(1200) })
const params = z.object({ id: z.string(), action: z.string().optional() })
const entry = z.string().regex(/^[a-f0-9]{24}$/)
export function memoryRoutes(api: FastifyInstance) {
  api.get('/api/knowledge', async () => settings())
  api.post('/api/knowledge', async (req) => {
    const cfg = z
      .object({
        enabled: z.boolean().optional(),
        learning: z.boolean().optional(),
        install: z.enum(['pin', 'rollback']).optional(),
      })
      .strict()
      .parse(req.body)
    if (cfg.install) return install(cfg.install === 'rollback')
    return settings(cfg)
  })
  const base = '/api/projects/:id/knowledge'
  api.get(base, async (req) => {
    const { id } = params.parse(req.params)
    registered(id)
    return {
      project: list(id),
      personal: list('@personal'),
      events: logs(id),
      privateEvents: logs('@personal'),
    }
  })
  api.post(base + '/:action', async (req) => {
    const { id, action } = params.parse(req.params)
    registered(id)
    const data = z.object({ personal: z.boolean(), entry: entry.optional() }).passthrough().parse(req.body)
    const key = data.personal ? '@personal' : id
    if (action === 'rate') {
      const rating = z.object({ eventId: z.string().uuid(), entry, relevant: z.boolean() }).parse(data)
      return rateRecall(id, rating)
    }
    if (action === 'create')
      return propose(key, lesson.extend({ source: z.string(), type: z.string() }).parse(data))
    const op = z.enum(['edit', 'approve', 'forget', 'invalidate', 'timeline']).parse(action)
    return act(key, entry.parse(data.entry), op, op === 'edit' ? lesson.parse(data) : {})
  })
  const library = '/api/projects/:id/library'
  api.get(library, async (req) => {
    const { id } = params.parse(req.params)
    registered(id)
    const status = await team(id, 'status')
    return { ...status, entries: status.state === 'connected' ? await team(id) : [] }
  })
  api.post(library + '/:action', async (req) => {
    const { id, action } = params.parse(req.params)
    registered(id)
    if (action === 'login') {
      const v = z.object({ server: z.string(), project: z.string() }).parse(req.body)
      return startLogin(id, v.server, v.project)
    }
    if (action === 'disconnect') return disconnect(id)
    if (action === 'publish')
      return team(
        id,
        action,
        lesson.extend({ entry, key: z.string().uuid(), confirm: z.literal(true) }).parse(req.body),
      )
    if (action === 'audit') return team(id, action)
    const op = z.enum(['approve', 'withdraw', 'history']).parse(action)
    return team(
      id,
      op,
      z.object({ id: z.string().uuid(), version: z.number().int().positive() }).parse(req.body),
    )
  })
}
