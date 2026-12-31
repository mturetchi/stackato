import Fastify from 'fastify'
import pg from 'pg'
import { jwtVerify, createRemoteJWKSet } from 'jose'
import * as oidc from 'openid-client'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { types, english } from '../../packages/memory/store.mjs'

const roles = ['Reader', 'Contributor', 'Maintainer', 'Administrator']
const projectName = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/)
const lesson = z
  .object({
    title: z.string().min(4).max(120),
    note: z.string().max(1200),
    type: z.enum(types.slice(0, -1)),
    revision: z.string().regex(/^[a-f0-9]{40,64}$/),
    blob: z.string().regex(/^[a-f0-9]{64}$/),
    source: z.string().regex(/^[\w .@/()+-]{1,300}$/),
  })
  .strict()
export async function migrate(pool) {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS knowledge(project text NOT NULL,id uuid NOT NULL, version int NOT NULL, body jsonb NOT NULL, status text NOT NULL, actor text NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project,id,version))',
  )
  await pool.query(
    'CREATE TABLE IF NOT EXISTS audit(project text NOT NULL,actor text NOT NULL, action text NOT NULL,id uuid,at timestamptz DEFAULT now())',
  )
  for (const table of ['knowledge', 'audit']) {
    await pool.query('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY')
    await pool.query('ALTER TABLE ' + table + ' FORCE ROW LEVEL SECURITY')
    if (
      !(
        await pool.query(
          "SELECT 1 FROM pg_policies WHERE tablename=$1 AND policyname='by_project' AND schemaname=current_schema()",
          [table],
        )
      ).rowCount
    )
      await pool.query(
        'CREATE POLICY by_project ON ' +
          table +
          " USING (project=current_setting('stackato.project',true)) WITH CHECK (project=current_setting('stackato.project',true))",
      )
  }
}
export function server({ pool, identity, groups, config }) {
  const api = Fastify({ logger: false, bodyLimit: 8000 })
  api.setErrorHandler((err, req, res) =>
    res
      .code(err instanceof z.ZodError ? 400 : 409)
      .send({ error: 'Request failed. Check lesson, version and access.' }),
  )
  api.addHook('onRequest', async (req, res) => {
    res.header('Cache-Control', 'no-store')
  })
  api.get('/config', async () => config)
  api.route({
    method: ['GET', 'POST'],
    url: '/projects/:project/:action',
    handler: async (req, res) => {
      const project = projectName.parse(req.params.project)
      const action = req.params.action
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1]
      if (!token) return res.code(401).send()
      let user
      try {
        user = await identity(token)
      } catch {
        return res.code(401).send()
      }
      if (!user?.sub || !Array.isArray(user.groups) || !Object.hasOwn(groups, project))
        return res.code(403).send()
      const level = Math.max(
        -1,
        ...user.groups.map((g) =>
          Object.hasOwn(groups[project], g) ? roles.indexOf(groups[project][g]) : -1,
        ),
      )
      if (level < 0) return res.code(403).send()
      if (action === 'access') return { role: roles[level], project }
      const read = ['list', 'history', 'audit'].includes(action)
      if (!read && !['publish', 'withdraw', 'approve'].includes(action)) return res.code(404).send()
      if (req.method !== (read ? 'GET' : 'POST')) return res.code(405).send()
      if (level < (action === 'publish' ? 1 : ['audit', 'withdraw', 'approve'].includes(action) ? 2 : 0))
        return res.code(403).send()
      const db = await pool.connect()
      try {
        await db.query('BEGIN')
        await db.query("SELECT set_config('stackato.project',$1,true)", [project])
        let id = null,
          result
        if (read) {
          if (action === 'audit')
            result = (
              await db.query('SELECT * FROM audit WHERE project=$1 ORDER BY at DESC LIMIT 250', [project])
            ).rows
          else if (action === 'history') {
            id = z.string().uuid().parse(req.query.id)
            result = (
              await db.query('SELECT * FROM knowledge WHERE project=$1 AND id=$2 ORDER BY version DESC', [
                project,
                id,
              ])
            ).rows
          } else {
            result = (
              await db.query(
                "SELECT * FROM (SELECT DISTINCT ON (id) * FROM knowledge WHERE project=$1 ORDER BY id,version DESC) k WHERE status!='withdrawn' ORDER BY created DESC",
                [project],
              )
            ).rows
          }
        } else {
          let status, body, version
          if (action === 'publish') {
            const parsed = lesson.parse(req.body)
            english(parsed.note)
            english(parsed.title)
            if (
              /(^|\/)(\.env|\.git|\.\.)|secret|credential|\.pem|\.key/i.test(parsed.source) ||
              parsed.source.startsWith('/')
            )
              throw Error()
            body = parsed
            status = body.type === 'business_rule' ? 'pending' : 'approved'
            id = randomUUID()
            version = 1
          } else {
            id = z.string().uuid().parse(req.body.id)
            const last = (
              await db.query(
                'SELECT * FROM knowledge WHERE project=$1 AND id=$2 ORDER BY version DESC LIMIT 1 FOR UPDATE',
                [project, id],
              )
            ).rows[0]
            if (
              !last ||
              last.version !== req.body.version ||
              last.status === 'withdrawn' ||
              (action === 'approve' && last.status !== 'pending')
            )
              throw Error()
            status = action === 'withdraw' ? 'withdrawn' : 'approved'
            body = last.body
            version = last.version + 1
          }
          await db.query(
            'INSERT INTO knowledge(project,id,version,body,status,actor) VALUES($1,$2,$3,$4,$5,$6)',
            [project, id, version, body, status, user.sub],
          )
          result = { id, version, status }
        }
        await db.query('INSERT INTO audit(project,actor,action,id) VALUES($1,$2,$3,$4)', [
          project,
          user.sub,
          action,
          id,
        ])
        await db.query('COMMIT')
        return result
      } catch (e) {
        await db.query('ROLLBACK')
        throw e
      } finally {
        db.release()
      }
    },
  })
  return api
}
export function authorizer({ issuer, audience, keys, userInfo }) {
  if (!issuer || !audience) throw Error('Set the OIDC issuer and API audience.')
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience, requiredClaims: ['sub', 'exp'] })
    const user = await userInfo(token, payload.sub)
    if (user.sub !== payload.sub) throw Error('OIDC subject mismatch.')
    return user
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = {
    issuer: process.env.OIDC_ISSUER,
    client: process.env.OIDC_CLIENT_ID,
    scope: process.env.OIDC_SCOPE || 'openid profile groups',
  }
  const configOIDC = await oidc.discovery(new URL(config.issuer), config.client, undefined, oidc.None())
  const pool = new pg.Pool()
  const role = (await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user'))
    .rows[0]
  if (role.rolsuper || role.rolbypassrls) throw Error('Use a restricted database role.')
  await migrate(pool)
  const groups = JSON.parse(process.env.PROJECT_GROUPS)
  const identity = authorizer({
    issuer: config.issuer,
    audience: process.env.OIDC_AUDIENCE,
    keys: createRemoteJWKSet(new URL(configOIDC.serverMetadata().jwks_uri)),
    userInfo: (token, sub) => oidc.fetchUserInfo(configOIDC, token, sub),
  })
  const api = server({ pool, groups, config, identity })
  await api.listen({ host: '0.0.0.0', port: 8080 })
}
