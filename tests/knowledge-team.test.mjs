import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { server, migrate } from '../apps/knowledge-server/index.mjs'

const token = randomBytes(18).toString('hex')
const grants = { alice: ['authors'], reader: ['read'], owner: ['owners'], other: ['second'] }
const apiFor = (pool) =>
  server({
    pool,
    groups: {
      sample: { read: 'Reader', authors: 'Contributor', owners: 'Maintainer' },
      another: { second: 'Administrator' },
    },
    config: {},
    identity: async (sub) => ({ sub, groups: grants[sub] }),
  })
test('team API requires membership before opening a database connection', async () => {
  const app = apiFor(null)
  const url = '/projects/sample/list'
  assert.equal((await app.inject({ url })).statusCode, 401)
  assert.equal((await app.inject({ url, headers: { authorization: 'Bearer other' } })).statusCode, 403)
  assert.equal(
    (
      await app.inject({
        url: '/projects/sample/publish',
        method: 'POST',
        headers: { authorization: 'Bearer reader' },
      })
    ).statusCode,
    403,
  )
  await app.close()
})
test(
  'self-hosted PostgreSQL isolation, audit, role changes and withdrawal',
  { skip: !process.env.STACKATO_TEAM_TEST },
  async (t) => {
    const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim()
    const id = docker(
      'run',
      '--rm',
      '-d',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD=' + token,
      '-e',
      'APP_PASSWORD=' + token,
      '-v',
      process.cwd() + '/deploy/team/init.sh:/docker-entrypoint-initdb.d/knowledge.sh:ro',
      'postgres:17-alpine',
    )
    let pool
    t.after(async () => {
      try {
        await pool?.end()
      } finally {
        docker('stop', '--time', '1', id)
      }
    })
    pool = new pg.Pool({
      host: '127.0.0.1',
      port: Number(docker('port', id, '5432/tcp').split(':').at(-1)),
      user: 'knowledge',
      database: 'knowledge',
      password: token,
      max: 1,
    })

    for (let i = 0; i < 50; i++) {
      try {
        await pool.query('SELECT 1')
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
    await migrate(pool)
    const api = apiFor(pool)
    t.after(() => api.close())
    const request = (who, action, payload, project = 'sample') =>
      api.inject({
        method: payload ? 'POST' : 'GET',
        url: '/projects/' + project + '/' + action,
        payload,
        headers: { authorization: 'Bearer ' + who },
      })
    const body = {
      title: 'Shipment tracking',
      note: 'Use the shipment identifier when checking the status of a delivery.',
      source: 'src/shipping.ts',
      blob: '0'.repeat(64),
      revision: 'a'.repeat(40),
      type: 'procedure',
    }
    assert.equal((await request('alice', 'publish', { ...body, log: 'private' })).statusCode, 400)
    const posted = await request('alice', 'publish', body)
    assert.equal(posted.statusCode, 200)
    const { id: key, version } = posted.json()
    assert.equal((await request('reader', 'list')).json()[0].body.note, body.note)
    assert.deepEqual((await request('other', 'list', undefined, 'another')).json(), [])
    assert.equal((await pool.query('SELECT * FROM knowledge')).rowCount, 0)
    grants.reader = []
    assert.equal((await request('reader', 'list')).statusCode, 403)
    assert.equal((await request('alice', 'withdraw', { id: key, version })).statusCode, 403)
    assert.equal((await request('owner', 'withdraw', { id: key, version })).statusCode, 200)
    assert.equal((await request('owner', 'withdraw', { id: key, version })).statusCode, 409)
    assert.deepEqual((await request('alice', 'list')).json(), [])
    assert.equal((await request('owner', 'history?id=' + key)).json().length, 2)
    assert.ok((await request('owner', 'audit')).json().some((e) => e.action === 'withdraw'))
  },
)
test('signed access tokens require issuer, expiry, API audience and fresh group membership', async () => {
  const { SignJWT, generateKeyPair, createLocalJWKSet, exportJWK } = await import('jose')
  const { authorizer } = await import('../apps/knowledge-server/index.mjs')
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const issuer = 'https://issuer.example'
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] })
  const audience = 'sample-api'
  const sign = (aud, expiration = '5m') =>
    new SignJWT({ groups: ['authors'] })
      .setSubject('member')
      .setIssuer(issuer)
      .setAudience(aud)
      .setExpirationTime(expiration)
      .setProtectedHeader({ alg: 'RS256' })
      .sign(privateKey)
  let groups = ['authors']
  const identity = authorizer({ issuer, audience, keys, userInfo: async (_, sub) => ({ sub, groups }) })
  const jwt = await sign(audience)
  assert.deepEqual((await identity(jwt)).groups, ['authors'])
  groups = []
  assert.deepEqual((await identity(jwt)).groups, [])
  await assert.rejects(identity(await sign('wrong-audience')))
  await assert.rejects(identity(await sign(audience, 1)))
  assert.throws(() => authorizer({ issuer, keys }))
})
