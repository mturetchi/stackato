import { execFileSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { root, directory, source } from './paths.ts'
import type { ExecutionEngine, Packet, Progress, Availability } from './contracts.ts'
import { profiles, profileFor } from '../../scripts/core.mjs'
import { PolicyError } from './codex.ts'

export function hermesRuntime() {
  const home = directory(join(root, 'hermes'))
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    HERMES_HOME: directory(join(home, '.hermes')),
    STACKATO_AUTH_HOME: join(profiles, profileFor('orchestrator')),
    CODEX_HOME: join(home, 'unused'),
    PYTHONDONTWRITEBYTECODE: '1',
  }
  const options = { env, cwd: home }
  const [python, ...args] = JSON.parse(
    execFileSync('hermes', ['--print-runtime-command'], {
      ...options,
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 8000,
    }),
  )
  const start = args.pop()
  if (!start?.includes('runpy.run_module(')) throw Error('Unsupported Hermes runtime.')
  args.push(
    start.split('runpy.run_module(')[0] + "runpy.run_path(sys.argv[1],run_name='__main__')",
    join(source, 'hermes.py'),
  )
  return { python, args, options }
}
export class HermesEngine implements ExecutionEngine {
  id = 'hermes' as const
  private async request(
    signal: AbortSignal,
    action: 'inspect' | 'review',
    packet?: Packet,
    notify?: Progress,
  ): Promise<any> {
    signal.throwIfAborted()
    const { python, args, options } = hermesRuntime()
    signal.throwIfAborted()
    const child = spawn(python, args, { ...options, stdio: 'pipe', detached: true })
    const stop = () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* already closed */
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await new Promise((resolve, reject) => {
        const fail = () =>
          reject(
            Error(
              'Hermes could not complete the request. Check the shared connection in Settings and model access.',
            ),
          )
        child.on('error', fail).on('close', fail)
        child.stdin.on('error', fail)
        child.stderr.resume()
        createInterface({ input: child.stdout }).on('line', (line) => {
          try {
            const v = JSON.parse(line)
            if (v.kind === 'activity') notify?.(v.message, v.usage)
            if (v.kind === 'done') resolve(v)
            if (v.kind === 'policy') reject(new PolicyError('Hermes refused the tool-free session.'))
            if (v.kind === 'error')
              v.limited ? reject(Error('Provider limit reached. Retry after reset.')) : fail()
          } catch {
            fail()
          }
        })
        child.stdin.end(JSON.stringify({ action, packet }))
      })
    } finally {
      signal.removeEventListener('abort', stop)
      stop()
    }
  }
  async inspect(signal: AbortSignal): Promise<Availability> {
    const v = await this.request(signal, 'inspect')
    return { id: this.id, status: v.status, models: v.models }
  }
  async review(p: Packet, notify: Progress, signal: AbortSignal): Promise<string> {
    return (await this.request(signal, 'review', p, notify)).text
  }
}
