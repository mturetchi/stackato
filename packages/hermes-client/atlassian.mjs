import { execFileSync, execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { home, profiles, source, json, save } from '../../scripts/core.mjs'

const active = join(home, 'atlassian-connection.json')

// Only the trusted intake process connects. Specialist workspaces never receive MCP credentials.
function runtime(candidate = '') {
  const env = { ...process.env, HERMES_HOME: dirname(profiles), HERMES_PROFILE: 'default' }
  const alias = candidate || (existsSync(active) ? json(active).alias : 'stackato-atlassian-v2')
  if (!/^stackato-atlassian-v2(?:-[a-f0-9]{32})?$/.test(alias)) throw Error('Invalid Atlassian connection.')
  env.STACKATO_ATLASSIAN_CONNECTION = alias
  for (const key of Object.keys(env)) if (/^HERMES_(KANBAN_|GATEWAY_|SESSION_)/.test(key)) delete env[key]
  const [python, ...args] = JSON.parse(
    execFileSync('hermes', ['--print-runtime-command'], { env, cwd: home, encoding: 'utf8' }),
  )
  const bootstrap = args.pop()
  if (!bootstrap.includes('runpy.run_module(')) throw Error('Unsupported Hermes installation.')
  args.push(
    bootstrap.split('runpy.run_module(')[0] + "runpy.run_path(sys.argv.pop(1),run_name='__main__')",
    join(source, 'packages/hermes-client/atlassian.py'),
  )
  return {
    python,
    args,
    options: { env, cwd: home, encoding: 'utf8', timeout: 75000, maxBuffer: 8 * 1024 * 1024 },
  }
}
function parse(raw) {
  let response
  try {
    response = JSON.parse(raw)
  } catch {
    throw Error('Atlassian MCP returned an invalid response.')
  }
  if (response.error) throw Error('Atlassian MCP · ' + response.error)
  return response
}
export function readPullRequest(target, metadataOnly = false, withDiscussion = false) {
  const pr = lookup(metadataOnly ? 'metadata' : 'review', target)
  if (withDiscussion) {
    try {
      pr.comments = lookup('discussion', target).comments
    } catch {
      // A failed read must never look like an empty discussion.
      pr.comments = null
    }
  }
  return pr
}
export const listPullRequests = (target) => lookup('list', target)

function lookup(action, target) {
  const { python, args, options } = runtime()
  let output
  try {
    output = execFileSync(python, [...args, action, JSON.stringify(target)], { ...options, stdio: 'pipe' })
  } catch (error) {
    const operation = {
      list: 'PR list',
      metadata: 'PR metadata',
      review: 'PR diff',
      discussion: 'PR comments',
    }[action]
    if (error.code === 'ETIMEDOUT')
      throw Error(`Atlassian MCP · ${operation} timed out after 75 seconds. Retry the request.`)
    if (error.code === 'ENOBUFS')
      throw Error(`Atlassian MCP · ${operation} exceeded the 8 MiB response limit.`)
    throw Error(`Atlassian MCP · ${operation} process failed. Retry the request.`)
  }
  return parse(output)
}
export function addComment(target, body, anchor, sha256, revisions) {
  const { python, args, options } = runtime()
  return parse(
    execFileSync(python, [...args, 'comment'], {
      ...options,
      stdio: 'pipe',
      input: JSON.stringify({ target, body, anchor, sha256, revisions }),
    }),
  )
}
export async function connection(login = false, signal, verify, onAuthorize) {
  try {
    // A fresh Hermes OAuth alias avoids reusing the current account during sign-in.
    const alias = login && verify ? 'stackato-atlassian-v2-' + randomUUID().replaceAll('-', '') : ''
    const { python, args, options } = runtime(alias)
    const command = [...args, login ? 'login' : 'check']
    if (alias) command.push(JSON.stringify({ ...verify, page: 1 }))
    const processResult = promisify(execFile)(python, command, {
      ...options,
      signal,
      timeout: login ? 360000 : 30000,
    })
    if (login) {
      const lines = createInterface({ input: processResult.child.stdout })
      lines.once('line', (line) => {
        try {
          const { authorize } = JSON.parse(line)
          if (typeof authorize === 'string') onAuthorize(authorize)
        } catch {
          // The final response is checked below. Never log OAuth output.
        }
      })
    }
    const { stdout } = await processResult
    const result = parse(stdout.trim().split('\n').at(-1))
    if (alias && result.state === 'connected' && !signal?.aborted) save(active, { alias })
    return result
  } catch (e) {
    return {
      state: 'error',
      error: e.message.startsWith('Atlassian MCP')
        ? e.message
        : 'Atlassian MCP connection failed. Retry sign-in.',
    }
  }
}
