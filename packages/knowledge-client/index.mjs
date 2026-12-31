import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import * as oidc from 'openid-client'
import { randomUUID } from 'node:crypto'
import { save, json, mkdir } from '../../scripts/core.mjs'
import { space, entry, validity, english, record } from '../memory/store.mjs'

const path = (id) => join(space(id), 'team.json')
const pending = new Map()
async function request(url, token, data) {
  const r = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    body: data ? JSON.stringify(data) : undefined,
  })
  if (!r.ok) throw Error('Team library unavailable. Check sign-in and project access.')
  return r.json()
}
function connection(id) {
  if (!existsSync(path(id))) return
  return json(path(id))
}
function url(c, action) {
  return c.server + '/projects/' + c.project + '/' + action
}
export async function startLogin(id, server, project) {
  const parsed = new URL(server)
  if (parsed.protocol !== 'https:' || parsed.origin !== server || !/^[a-z][a-z0-9_-]{0,62}$/.test(project))
    throw Error('Supply the HTTPS server origin and project slug.')
  const { issuer, client, scope } = await request(server + '/config')
  if (new URL(issuer).protocol !== 'https:') throw Error('The OIDC issuer must use HTTPS.')
  const config = await oidc.discovery(new URL(issuer), client, undefined, oidc.None())
  const challenge = await oidc.initiateDeviceAuthorization(config, { scope })
  if (new URL(challenge.verification_uri).protocol !== 'https:') throw Error('Invalid verification URL.')
  const login = { state: 'pending', server, project, controller: new AbortController() }
  pending.get(id)?.controller.abort()
  pending.set(id, login)
  void (async () => {
    try {
      const token = await oidc.pollDeviceAuthorizationGrant(
        config,
        challenge,
        {},
        { signal: login.controller.signal },
      )
      if (!token.claims()?.sub) throw Error()
      const c = { server, project, token: token.access_token, key: randomUUID() }
      await request(url(c, 'access'), c.token)
      if (pending.get(id) !== login) return
      mkdir(space(id))
      save(path(id), c)
      pending.delete(id)
    } catch {
      login.state = 'failed'
    }
  })()
  return { code: challenge.user_code, url: challenge.verification_uri }
}
export function disconnect(id) {
  pending.get(id)?.controller.abort()
  pending.delete(id)
  if (existsSync(path(id))) unlinkSync(path(id))
  return { ok: true }
}
export async function team(id, action = 'list', data = {}) {
  const c = connection(id)
  if (action === 'status') {
    if (pending.has(id)) {
      const v = pending.get(id)
      return { state: v.state, server: v.server, project: v.project }
    }
    if (!c) return { state: 'disconnected' }
    const { server, project, key } = c
    try {
      return { ...(await request(url(c, 'access'), c.token)), key, state: 'connected', server, project }
    } catch {
      return { state: 'offline', server, project }
    }
  }
  if (!c || pending.has(id)) throw Error('Connect to a team project first.')
  if (action === 'publish') {
    const e = entry(id, data.entry)
    if (
      data.confirm !== true ||
      data.key !== c.key ||
      e.state !== 'approved' ||
      validity(e) !== 'current' ||
      e.type === 'personal'
    )
      throw Error('Review the current lesson and destination first.')
    const { type, source, revision, blob } = e
    const result = await request(url(c, 'publish'), c.token, {
      type,
      source,
      revision,
      blob,
      title: english(data.title),
      note: english(data.note),
    })
    record(id, 'published', e.id, { publication: result.id })
    return result
  }
  if (action === 'list' || action === 'audit') return request(url(c, action), c.token)
  if (action === 'history') return request(url(c, 'history?id=' + encodeURIComponent(data.id)), c.token)
  if (['withdraw', 'approve'].includes(action))
    return request(url(c, action), c.token, { id: data.id, version: data.version })
  throw Error('Invalid library action.')
}
export async function sharedMatches(id, words) {
  if (!words.length || !connection(id)) return []
  try {
    const items = await team(id)
    return items
      .filter(
        (r) =>
          r.status === 'approved' &&
          words.some((w) =>
            (r.body.title + ' ' + r.body.note + ' ' + r.body.source).toLowerCase().includes(w),
          ),
      )
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        shared: true,
        source: r.body.source,
        blob: r.body.blob,
        revision: r.body.revision,
        type: r.body.type,
        note: english(r.body.note),
      }))
  } catch {
    return []
  }
}
