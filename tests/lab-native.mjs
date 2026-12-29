// Exercise the installed app-server binary, with only a local deterministic Responses fixture.
// Run in a fresh process to set HOME before importing any Lab modules.
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, copyFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const originalPath = process.env.PATH
const work = mkdtempSync(join(tmpdir(), 'lab-native-'))
const lab = join(work, '.local/share/stackato-lab')
mkdirSync(join(lab, 'codex'), { recursive: true })
copyFileSync(join(process.env.HOME, '.local/share/stackato-lab/review.json'), join(lab, 'review.json'))
const bin = execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()
symlinkSync(bin, join(work, 'codex'))
symlinkSync('/usr/bin/git', join(work, 'git'))
process.env.HOME = work
process.env.PATH = work
const benchmarkResult = {
  findings: [
    {
      scenario: 'B',
      file: 'shipping.py',
      line: 4,
      expected: 0,
      actual: 600,
      explanation: 'Equality is excluded.',
      suggestion: 'Use >=.',
    },
  ],
}
let calls = 0,
  packet
const http = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses') || req.method !== 'POST') {
    res.writeHead(404)
    res.end()
    return
  }
  calls++
  const parts = []
  for await (const part of req) parts.push(part)
  packet = JSON.parse(Buffer.concat(parts).toString())
  const result =
    calls <= 2
      ? benchmarkResult
      : calls % 2
        ? { answer: '', tool: 'skills_list', arguments: '{}' }
        : { answer: 'STACKATO_OK', tool: '', arguments: '{}' }
  const item = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: JSON.stringify(result) }],
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const event of [
    { type: 'response.created', response: { id: 'res_1', status: 'in_progress' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    },
    {
      type: 'response.output_text.delta',
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: JSON.stringify(result),
    },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'res_1',
        status: 'completed',
        output: [item],
        usage: {
          input_tokens: 1234,
          input_tokens_details: { cached_tokens: 100 },
          output_tokens: 125,
          output_tokens_details: { reasoning_tokens: 25 },
          total_tokens: 1359,
        },
      },
    },
  ])
    res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  res.end()
})
await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
try {
  writeFileSync(
    join(lab, 'codex/config.toml'),
    `model_provider = "test"
[model_providers.test]
name = "Test provider"
base_url = "http://127.0.0.1:${http.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`,
  )
  const { CodexEngine } = await import('../apps/lab/codex.ts')
  const { fixture, score } = await import('../apps/lab/fixture.ts')
  const sample = fixture()
  const engine = new CodexEngine()
  const usage = {}
  const text = await engine.review(
    sample.packet,
    (m, u) => {
      console.log(m)
      Object.assign(usage, u)
    },
    AbortSignal.timeout(20000),
  )
  assert.deepEqual(score(text).confirmed, ['B'])
  assert.equal(calls, 1)
  assert.equal(packet.tools?.length || 0, 0)
  assert.ok(JSON.stringify(packet.input).includes('Shipping fees'))
  assert.equal(packet.model, sample.packet.model)
  assert.equal(packet.reasoning.effort, sample.packet.effort)
  assert.equal(usage.input, 1234)
  assert.equal(usage.reasoning, 25)
  console.log('Real Codex stdio, mock inference, no Hermes or user home. Passed.')
  if (process.argv.includes('--with-hermes')) {
    process.env.PATH = originalPath
    const { hermesRuntime } = await import('../apps/lab/hermes.ts')
    const { python, args, options } = hermesRuntime()
    args[args.length - 2] =
      args.at(-2).split('runpy.run_path(')[0] +
      readFileSync(new URL('./lab-hermes.py', import.meta.url), 'utf8')
    const child = spawn(python, args, { ...options, timeout: 120000, stdio: ['pipe', 'pipe', 'inherit'] })
    let raw = ''
    child.stdout.on('data', (chunk) => {
      raw += chunk
    })
    child.stdin.end(
      JSON.stringify({ packet: sample.packet, url: 'http://127.0.0.1:' + http.address().port + '/v1' }),
    )
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    assert.equal(code, 0)
    assert.equal(calls, 2)
    assert.equal(packet.tools?.length || 0, 0)
    assert.equal(packet.model, sample.packet.model)
    assert.equal(packet.reasoning.effort, sample.packet.effort)
    const events = raw
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    assert.deepEqual(score(events.at(-1).text).confirmed, ['B'])
    assert.equal(events.at(-2).usage.input, 1134)
    assert.equal(events.at(-2).usage.cached, 100)
    console.log('Real Hermes agent, mock inference, no gateway. Passed.')
    const { checkTransport } = await import('./native-transport.mjs')
    await checkTransport(hermesRuntime())
    assert.equal(calls, 6)
    assert.equal(packet.model, 'gpt-6.2-sol')
    assert.equal(packet.reasoning.effort, 'medium')
    assert.equal(packet.tools?.length || 0, 0)
    assert.ok(JSON.stringify(packet.input).includes('skills_list'))
    console.log(
      'Hermes → Codex App Server → Hermes skills_list → final reply passed for both provider routes.',
    )
  }
} finally {
  http.closeAllConnections()
  http.close()
  rmSync(work, { recursive: true, force: true })
}
