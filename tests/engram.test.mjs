import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const archive = process.env.ENGRAM_TEST_ARCHIVE
const dir = mkdtempSync(join(tmpdir(), 'stackato-knowledge-'))
const originalHome = homedir()
process.env.HOME = dir
const { install, settings, root } = await import('../packages/engram-client/index.mjs')
const { memory } = await import('../scripts/memory.mjs')
const { store, act, propose, validity, list, entry, space, rateRecall } =
  await import('../packages/memory/store.mjs')
const { recall, continuity, activity, memoryMetrics } = await import('../packages/context/index.mjs')
const { learn } = await import('../packages/memory/learn.mjs')
const { tasks, home, save } = await import('../scripts/core.mjs')
assert.ok(home.startsWith(dir))
after(() => {
  process.env.HOME = originalHome
  rmSync(dir, { recursive: true, force: true })
})
const repo = join(tasks, 'sample', 'run-one', 'repo')
mkdirSync(repo, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
git('init', '-q')
writeFileSync(join(repo, 'README.md'), 'pay')
git('add', '.')
git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'one')
const info = {
  memoryVersion: 1,
  cards: { a: 'qa' },
  request: 'Verifică plata',
  id: 'sample',
  workspace: repo,
  head: git('rev-parse', 'HEAD'),
  report: 'end',
  models: { end: { model: 'fake', effort: 'medium' } },
}
save(join(home, 'projects.json'), { sample: { repo, brief: 'One' }, another: { repo, brief: 'Two' } })
save(join(repo, '../task.json'), info)
const actor = { role: 'qa', card: 'a', run: 3 }
const state = {
  bmadRun: 3,
  bmadCard: 'a',
  fingerprint: 'v1',
  results: {
    suite: { name: 'test', outcome: 'passed', selected: 2, fingerprint: 'v1', status: 0, role: 'qa' },
  },
  checkpoints: [
    { role: 'developer', at: '0', note: 'Confirm the payment is idempotent.' },
    ...Array.from({ length: 10 }, (_, i) => ({ ...actor, at: String(i + 1), note: 'Check the retry.' })),
  ],
}
save(join(repo, '../state.json'), state)
const input = {
  type: 'business_rule',
  title: 'Payment policy',
  source: 'README.md',
  note: 'Every payment must have an idempotency key before the retry.',
}
test('wrong checksum leaves the previous installation unchanged', async () => {
  await assert.rejects(install(false, Buffer.from('corrupt')), /checksum/)
  assert.equal(settings().installed, false)
})
test('task continuity keeps an older developer handoff', () => {
  assert.ok(continuity(info, state).checkpoints.some((p) => p.role === 'developer'))
  assert.equal(continuity(info, state).continuity.earlierNotes.length, 2)
})
test('MCP runtime, isolated stores, English recall and lifecycle', { skip: !archive }, async () => {
  await install(false, readFileSync(archive))
  assert.equal(settings().version, '3.9.0')
  await assert.rejects(install(false, Buffer.from('invalid')))
  assert.equal(settings().enabled, true)
  const id = 'sample'
  const first = await propose(id, input, info)
  assert.ok((await propose(id, input, info)).duplicate)
  assert.deepEqual((await recall(info, actor, 'payment')).knowledge, [])
  await act(id, first.id, 'approve')
  assert.notEqual(space(id), space('another'))
  // Run the worker in a fresh process with the same fields Guard supplies.
  const worker = () =>
    JSON.parse(
      execFileSync(process.execPath, ['scripts/worker.mjs'], {
        input: JSON.stringify({
          id,
          root: repo,
          actor,
          kind: 'operation',
          name: 'context',
          args: { note: 'payment idempotency' },
        }),
        encoding: 'utf8',
      }),
    )
  for (const engine of ['hermes', 'codex']) {
    save(join(repo, '../task.json'), { ...info, engine })
    const data = worker()
    assert.equal(data.knowledge[0]?.note, input.note)
    assert.equal(data.continuity.objective, info.request)
    assert.equal(data.shell, 'sandbox')
    assert.equal(data.autoPush, false)
  }
  save(join(repo, '../state.json'), state)
  assert.equal((await recall({ ...info, id: 'another' }, actor, 'payment')).knowledge.length, 0)
  assert.throws(() => entry('another', first.id))
  assert.equal(memory('list', id).length, 0)
  for (const text of ['plată', '付款', 'payment']) {
    const results = await recall({ ...info, request: text }, actor, 'payment idempotency')
    assert.equal(results.knowledge[0]?.note, input.note)
    assert.ok(results.memoryUsage.tokens <= 1000)
  }
  const rating = { entry: first.id, eventId: activity(info).runs.at(-1).eventId, relevant: true }
  assert.throws(() => rateRecall('another', rating))
  rateRecall(id, rating)
  assert.equal(memoryMetrics(info, state).calls.at(-1).relevant, 1)
  assert.ok((await propose(id, { ...input, title: 'Checking retries' }, info)).duplicate)
  assert.ok((await act(id, first.id, 'timeline')).timeline.includes('Payment'))
  writeFileSync(join(repo, 'README.md'), 'changed')
  assert.equal(validity(entry(id, first.id), info), 'stale')
  assert.equal((await recall(info, actor, 'payment')).knowledge.length, 0)
  writeFileSync(join(repo, 'README.md'), 'pay')
  assert.equal(
    (await propose(id, { ...input, note: 'Check for duplicate payments separately.' }, info)).conflict,
    true,
  )
  await act(id, first.id, 'forget')
  assert.equal((await recall(info, actor, 'payment')).knowledge.length, 0)
  await assert.rejects(propose(id, { ...input, source: '.env' }))
  await assert.rejects(propose(id, { ...input, note: 'Token=abc' }))
  await assert.rejects(propose(id, { ...input, note: '付款' }))
  await assert.rejects(propose(id, { ...input, note: 'Plata trebuie făcută o singură dată.' }))
  assert.equal(memoryMetrics(info, state).calls.at(-1).rated, 0)
  const p = await propose('@personal', {
    title: 'Output style',
    note: 'Use short paragraphs for the final report.',
  })
  await act('@personal', p.id, 'approve')
  assert.equal(
    (await recall({ ...info, id: 'another' }, actor, 'output')).knowledge[0].visibility,
    'personal',
  )
  const edited = await act('@personal', p.id, 'edit', {
    title: 'Output style',
    note: 'Use headings for longer explanations.',
  })
  assert.equal(entry('@personal', p.id).state, 'approved')
  await act('@personal', edited.id, 'approve')
  assert.equal(entry('@personal', p.id).state, 'retired')
  await act('@personal', edited.id, 'forget')
  await act('@personal', p.id, 'forget')
  await assert.rejects(propose('another', input, info))
  await assert.rejects(propose('sample', { ...input, source: '../README.md' }))
  assert.ok(existsSync(join(root, 'metadata.db')))
})
test('learning claims once and keeps model claims pending', { skip: !archive }, async () => {
  store((d) => d.prepare("INSERT INTO jobs VALUES('sample','run-one','queued',0,'{}')").run())
  let calls = 0
  const engine = {
    review: async (p, notify) => {
      calls++
      notify('', { input: 25, output: 33 })
      return JSON.stringify({ lessons: [input] })
    },
  }
  await learn(info, state, engine)
  await learn(info, state, engine)
  assert.equal(calls, 1)
  const a = activity(info)
  assert.equal(a.learning.state, 'completed')
  assert.equal(a.learning.active, 1)
  assert.equal(a.learning.pending, 1)
  assert.equal(a.learning.usage.output, 33)
  assert.ok(list('sample').some((e) => e.type === 'procedure' && e.state === 'approved'))
  settings({ enabled: false })
  assert.equal((await recall(info, actor, 'verification')).knowledge.length, 0)
})

test(
  'temporary Engram 3.8 to 3.9 upgrade and rollback preserve approved knowledge',
  { skip: !(archive && process.env.ENGRAM_PREVIOUS_ARCHIVE && process.arch === 'x64') },
  async () => {
    const { digest } = await import('../packages/engram-client/index.mjs')
    const bytes = readFileSync(process.env.ENGRAM_PREVIOUS_ARCHIVE)
    assert.equal(digest(bytes), 'e2150199005ebb5b8177eae293497f5e9e798891b31e1a10d1ac5c68e0a57738')
    const binary = execFileSync('tar', ['-xzOf', '-', 'engram'], {
      input: bytes,
      maxBuffer: 128 * 1024 * 1024,
    })
    writeFileSync(join(root, 'engram-3.8.0'), binary, { mode: 0o700 })
    save(join(root, 'runtime.json'), {
      version: '3.8.0',
      sha: digest(binary),
      enabled: true,
      learning: false,
    })
    const sample = await propose('another', input)
    await act('another', sample.id, 'approve')
    assert.equal((await install(false, readFileSync(archive))).version, '3.9.0')
    assert.equal((await recall({ id: 'another' }, actor, 'payment')).knowledge[0]?.id, sample.id)
    assert.equal((await install(true)).version, '3.8.0')
    assert.equal(settings().learning, false)
    assert.equal((await recall({ id: 'another' }, actor, 'payment')).knowledge[0]?.id, sample.id)
  },
)

test(
  'TLS device login, destination confirmation, minimal publication and access revocation',
  { skip: !archive },
  async (t) => {
    const { startLogin, team, disconnect, sharedMatches } =
      await import('../packages/knowledge-client/index.mjs')
    const { createServer } = await import('node:https')
    const tls = await import('node:tls')
    const { SignJWT, generateKeyPair } = await import('jose')
    const { privateKey } = await generateKeyPair('RS256')
    const { once } = await import('node:events')
    const key = join(dir, 'issuer.key'),
      cert = join(dir, 'issuer.crt')
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
      ],
      { stdio: 'pipe' },
    )
    const roots = tls.getCACertificates()
    tls.setDefaultCACertificates([readFileSync(cert, 'utf8')])
    const published = []
    let allowed = true
    const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, async (req, res) => {
      res.setHeader('content-type', 'application/json')
      const reply = (value) => res.end(JSON.stringify(value))
      switch (req.url) {
        case '/config':
          return reply({ issuer, client: 'app', scope: 'openid groups' })
        case '/.well-known/openid-configuration':
          return reply({
            issuer,
            device_authorization_endpoint: issuer + '/device',
            token_endpoint: issuer + '/token',
            id_token_signing_alg_values_supported: ['RS256'],
          })
        case '/device':
          return reply({
            device_code: 'test',
            user_code: 'test-code',
            verification_uri: issuer + '/authorize',
            expires_in: 80,
            interval: 1,
          })
        case '/token':
          return reply({
            access_token: 'temporary',
            token_type: 'Bearer',
            id_token: await new SignJWT({})
              .setProtectedHeader({ alg: 'RS256' })
              .setAudience('app')
              .setSubject('user')
              .setIssuer(issuer)
              .setIssuedAt()
              .setExpirationTime('1h')
              .sign(privateKey),
          })
      }
      if (!allowed || req.headers.authorization !== 'Bearer temporary') {
        res.statusCode = 403
        return reply({})
      }
      if (req.url === '/projects/demo/access') return reply({ role: 'Contributor' })
      if (req.url === '/projects/demo/publish') {
        let raw = ''
        for await (const part of req) raw += part
        published.push({ id: 'shared', body: JSON.parse(raw), status: 'approved' })
        return reply({ id: 'shared' })
      }
      if (req.url === '/projects/demo/list') return reply(published)
      res.statusCode = 404
      reply({})
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      tls.setDefaultCACertificates(roots)
      server.closeAllConnections()
      server.close()
    })
    const issuer = 'https://127.0.0.1:' + server.address().port
    settings({ enabled: true })
    const id = 'sample'
    const device = await startLogin(id, issuer, 'demo')
    assert.equal(device.code, 'test-code')
    let status
    for (let i = 0; i < 65; i++) {
      status = await team(id, 'status')
      if (status.state !== 'pending') break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(status.state, 'connected')
    const proposal = await propose(id, { ...input, title: 'Recurring charges', type: 'procedure' })
    await act(id, proposal.id, 'approve')
    const data = { entry: proposal.id, title: input.title, note: input.note, key: status.key }
    await assert.rejects(team(id, 'publish', data))
    await assert.rejects(team(id, 'publish', { ...data, confirm: true, key: 'wrong' }))
    assert.equal(published.length, 0)
    await team(id, 'publish', { ...data, confirm: true })
    assert.deepEqual(Object.keys(published[0].body).sort(), [
      'blob',
      'note',
      'revision',
      'source',
      'title',
      'type',
    ])
    assert.equal((await sharedMatches(id, ['payment'])).length, 1)
    allowed = false
    assert.deepEqual(await sharedMatches(id, ['payment']), [])
    assert.equal((await team(id, 'status')).state, 'offline')
    disconnect(id)
    assert.equal((await team(id, 'status')).state, 'disconnected')
  },
)
