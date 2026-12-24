import { profileFor } from '../../scripts/core.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { profiles, roles, home, source } from '../../scripts/core.mjs'

export type Event = { kind: string; [key: string]: any }
export function bridge(
  data: Record<string, string>,
  role = 'orchestrator',
  onEvent: (event: Event) => void = () => {},
  signal?: AbortSignal,
): Promise<Event> {
  if (!roles.includes(role)) throw Error('Unknown role')
  const shared = data.action === 'login'
  const profile = shared ? 'default' : profileFor(role)
  const env = {
    ...process.env,
    HERMES_HOME: shared ? dirname(profiles) : join(profiles, profile),
    HERMES_PROFILE: profile,
  }
  for (const k of Object.keys(env))
    if (/^HERMES_(KANBAN_|GATEWAY_|SESSION_)|^(GH_TOKEN|GITHUB_TOKEN|COPILOT_GITHUB_TOKEN)$/.test(k))
      delete (env as NodeJS.ProcessEnv)[k]
  if (shared) Object.assign(env, { CODEX_HOME: join(home, 'no-external-login') })
  const [python, ...args] = JSON.parse(
    execFileSync('hermes', ['--print-runtime-command'], { encoding: 'utf8', cwd: home, env }),
  )
  const start = args.pop()
  if (!start.includes('runpy.run_module(')) throw Error('Unsupported Hermes installation')
  args.push(
    start.split('runpy.run_module(')[0] + "runpy.run_path(sys.argv[1],run_name='__main__')",
    join(source, 'packages/hermes-client/bridge.py'),
  )
  return new Promise((resolve, reject) => {
    const child = spawn(python, args, {
      env,
      cwd: home,
      signal,
      timeout: data.action === 'login' ? 1200000 : data.action === 'submit' ? 600000 : 60000,
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(data))
    child.stderr.resume()
    child.on('error', () => reject(Error('Hermes connection closed.')))
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event: Event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (event.kind === 'error') reject(Error(event.message))
      else if (event.kind === 'done') resolve(event)
      else if (event.kind) onEvent(event)
    })
    child.on('close', () => reject(Error('Hermes stopped responding. Check the local gateway.')))
  })
}
