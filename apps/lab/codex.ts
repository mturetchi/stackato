import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join, dirname } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { createInterface } from 'node:readline'
import defaults from '../../bmad/models.json' with { type: 'json' }
import { directory, root } from './paths.ts'
import type { ExecutionEngine, Packet, Progress, Availability } from './contracts.ts'

type Message = Record<string, any>
export class PolicyError extends Error {}
function codexProcess() {
  const bin = process.env.PATH?.split(':')
    .map((p) => join(p, 'codex'))
    .find((p) => existsSync(p))
  if (!bin) throw Error('Install the Codex CLI to use this engine.')
  const path = realpathSync(bin)
  // npm distributes a JS shim. Only mount its platform binary in the lab.
  const platform = process.arch === 'arm64' ? 'arm64' : 'x64'
  const triple = (platform === 'arm64' ? 'aarch64' : 'x86_64') + '-unknown-linux-musl'
  const exe = path.endsWith('.js')
    ? join(dirname(path), '../node_modules/@openai/codex-linux-' + platform, 'vendor', triple, 'bin/codex')
    : path
  if (!existsSync(exe)) throw Error('Codex Linux binary unavailable. Check the CLI installation.')
  const home = directory(join(root, 'codex'))
  const files = [
    '/etc/ssl',
    '/etc/resolv.conf',
    '/etc/hosts',
    '/etc/nsswitch.conf',
    '/etc/ld.so.cache',
    '/etc/localtime',
  ].filter((p) => existsSync(p))
  const args = [
    '--unshare-all',
    '--share-net',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    '/usr',
    '/usr',
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    ...files.flatMap((p) => ['--ro-bind', realpathSync(p), p]),
    '--ro-bind',
    exe,
    '/opt/codex',
    '--bind',
    home,
    '/lab',
    '--ro-bind',
    directory(join(root, 'empty')),
    '/work',
    '--chdir',
    '/work',
    '--setenv',
    'HOME',
    '/lab',
    '--setenv',
    'CODEX_HOME',
    '/lab',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '/opt/codex',
    'app-server',
    '--listen',
    'stdio://',
    '-c',
    'cli_auth_credentials_store="file"',
    '-c',
    'web_search="disabled"',
    ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'shell_snapshot'].flatMap((f) => [
      '--disable',
      f,
    ]),
  ]
  return spawn('/usr/bin/bwrap', args, { cwd: home, env: { LANG: 'C.UTF-8' }, stdio: 'pipe' })
}
const appError = (message: string) =>
  /429|quota|rate.limit/i.test(message)
    ? 'Provider limit reached. Retry manually after reset.'
    : /401|authentication|not signed in/i.test(message)
      ? 'Sign in again with OpenAI.'
      : /model|effort/i.test(message)
        ? 'The selected model or effort is unavailable.'
        : 'Codex request failed. Check access and CLI compatibility.'
class Rpc {
  child: ChildProcessWithoutNullStreams
  queue = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  next = 0
  event: (m: Message) => void = () => {}
  reject!: (e: Error) => void
  failed = new Promise<never>((_, reject) => (this.reject = reject))
  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child
    const fail = () => this.reject(Error('Codex stopped. Check the CLI and Bubblewrap installation.'))
    child.on('error', fail).on('close', fail)
    child.stdin.on('error', fail)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const m = JSON.parse(line)
        if (m.method && m.id != null) throw new PolicyError('A tool or permission request was denied.')
        if (m.method) {
          this.event(m)
          return
        }
        const callback = this.queue.get(m.id)
        if (callback) {
          this.queue.delete(m.id)
          if (m.error) callback.reject(Error(appError(m.error.message)))
          else callback.resolve(m.result)
        }
      } catch (e) {
        this.reject(e instanceof PolicyError ? e : Error('Invalid Codex event.'))
      }
    })
  }
  send(value: object) {
    this.child.stdin.write(JSON.stringify(value) + '\n')
  }
  async call(method: string, params: object = {}): Promise<any> {
    const id = ++this.next
    const result = new Promise((resolve, reject) => this.queue.set(id, { resolve, reject }))
    this.send({ id, method, params })
    return result
  }
}
export class CodexEngine implements ExecutionEngine {
  id = 'codex' as const
  start: typeof codexProcess
  constructor(start = codexProcess) {
    this.start = start
  }
  async connect<T>(signal: AbortSignal, fn: (rpc: Rpc) => Promise<T>) {
    signal.throwIfAborted()
    const rpc = new Rpc(this.start())
    const stop = () => rpc.reject(Error('Codex stopped.'))
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await Promise.race([
        rpc.failed,
        (async () => {
          await rpc.call('initialize', {
            clientInfo: { name: 'stackato_benchmark', title: 'Stackato', version: '0.1.0' },
          })
          rpc.send({ method: 'initialized' })
          return fn(rpc)
        })(),
      ])
    } finally {
      signal.removeEventListener('abort', stop)
      rpc.child.stdin.end()
      if (rpc.child.exitCode === null) rpc.child.kill('SIGTERM')
    }
  }
  async inspect(signal: AbortSignal): Promise<Availability> {
    const catalog = await this.catalog(signal)
    if (!catalog) return { id: this.id, status: 'unauthenticated', models: [] }
    const models = [...catalog.keys()].filter((model) => catalog.get(model)?.includes(defaults.reviewer[1]))
    return { id: this.id, status: 'authenticated', models }
  }
  async catalog(signal: AbortSignal) {
    return this.connect(signal, async (rpc) => {
      const { account } = await rpc.call('account/read', { refreshToken: false })
      if (!account) return null
      const models = new Map<string, string[]>()
      let cursor = null
      do {
        const page = await rpc.call('model/list', { cursor, limit: 100, includeHidden: true })
        for (const row of page.data)
          models.set(
            row.model,
            row.supportedReasoningEfforts.map((e: Message) => e.reasoningEffort),
          )
        cursor = page.nextCursor
      } while (cursor)
      return models
    })
  }
  async login(device: (v: { url: string; code: string }) => void, signal: AbortSignal) {
    return this.connect<void>(signal, async (rpc) => {
      let loginId: string
      const done = new Promise<void>((resolve, reject) => {
        rpc.event = (m) => {
          if (m.method === 'account/login/completed' && m.params.loginId === loginId) {
            if (m.params.success) resolve()
            else reject(Error('Codex login cancelled or expired.'))
          }
        }
      })
      const data = await rpc.call('account/login/start', { type: 'chatgptDeviceCode' })
      loginId = data.loginId
      device({ url: data.verificationUrl, code: data.userCode })
      await done
    })
  }
  async review(p: Packet, notify: Progress, signal: AbortSignal) {
    return this.connect<string>(signal, async (rpc) => {
      const t = await rpc.call('thread/start', {
        model: p.model,
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        config: { model_reasoning_effort: p.effort },
      })
      if (t.model !== p.model || t.reasoningEffort !== p.effort)
        throw Error('Codex model or effort mismatch. No fallback allowed.')
      if (t.sandbox?.type !== 'readOnly' || t.sandbox.networkAccess || t.approvalPolicy !== 'never')
        throw new PolicyError('Read-only policy not confirmed.')
      const threadId = t.thread.id
      let turnId: string | undefined,
        answer = '',
        compactions = 0
      notify('Read-only session ready', { tools: 0, compactions })
      const done = new Promise<string>((resolve, reject) => {
        rpc.event = ({ method, params: m }) => {
          if (!m || m.threadId !== threadId || (turnId && m.turnId && m.turnId !== turnId)) return
          if (method === 'thread/tokenUsage/updated') {
            const v = m.tokenUsage.total
            notify('Token usage updated', {
              input: v.inputTokens,
              output: v.outputTokens,
              cached: v.cachedInputTokens,
              cacheWrite: v.cacheWriteInputTokens,
              reasoning: v.reasoningOutputTokens,
            })
          }
          if (method === 'model/rerouted') reject(Error('Model changed. Comparison stopped.'))
          if (method === 'item/started') {
            const kind = m.item.type
            if (!['userMessage', 'agentMessage', 'reasoning', 'contextCompaction', 'plan'].includes(kind)) {
              notify('Tool blocked', { tools: 1 })
              reject(new PolicyError('Unexpected tool activity. Review stopped.'))
            } else if (kind === 'reasoning') notify('Examining the proposed change')
            else if (kind === 'contextCompaction') notify('Context compacted', { compactions: ++compactions })
            else if (kind === 'agentMessage') notify('Preparing findings')
          }
          if (method === 'item/completed' && m.item.type === 'agentMessage') answer = m.item.text
          if (method === 'turn/completed' && (!turnId || m.turn.id === turnId)) {
            if (m.turn.status === 'completed') resolve(answer)
            else reject(Error(appError(m.turn.error?.message || '')))
          }
        }
      })
      const interrupt = () => {
        if (turnId) rpc.send({ id: ++rpc.next, method: 'turn/interrupt', params: { threadId, turnId } })
      }
      signal.addEventListener('abort', interrupt, { once: true })
      try {
        const started = rpc
          .call('turn/start', {
            threadId,
            input: [{ type: 'text', text: p.text }],
            model: p.model,
            effort: p.effort,
            approvalPolicy: 'never',
            sandboxPolicy: { type: 'readOnly', networkAccess: false },
            outputSchema: p.schema,
          })
          .then((r) => {
            turnId = r.turn.id
            notify('Review started')
          })
        return (await Promise.all([started, done]))[1]
      } finally {
        signal.removeEventListener('abort', interrupt)
      }
    })
  }
}
