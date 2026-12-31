import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs'
import { home, mkdir, save, json } from '../../scripts/core.mjs'
import manifest from '../../integrations/engram/manifest.json' with { type: 'json' }

export const root = join(home, 'knowledge')
export const pin = manifest.version
const current = join(root, 'runtime.json')
export function enabled() {
  try {
    return existsSync(current) && json(current).enabled === true
  } catch {
    return false
  }
}
export const digest = (b) => createHash('sha256').update(b).digest('hex')
export function settings(patch) {
  if (!existsSync(current)) return { installed: false, enabled: false, pin }
  const c = json(current)
  if (patch) {
    Object.assign(c, patch)
    save(current, c)
  }
  return {
    installed: true,
    pin,
    version: c.version,
    enabled: c.enabled,
    learning: c.learning,
    update: c.version !== pin,
    previous: c.previous?.version,
  }
}
export async function install(rollback = false, archive) {
  mkdir(root)
  const old = existsSync(current) ? json(current) : null
  const asset = manifest.assets[process.platform + '-' + process.arch]
  if (!asset) throw Error('Unsupported Engram platform.')
  let next = old?.previous
  if (!rollback) {
    const bytes =
      archive ??
      (await (async () => {
        const r = await fetch(asset.url, { signal: AbortSignal.timeout(90000) })
        if (!r.ok) throw Error('Engram archive unavailable.')
        return Buffer.from(await r.arrayBuffer())
      })())
    if (digest(bytes) !== asset.sha256) throw Error('Engram checksum mismatch.')
    const bin = execFileSync('tar', ['-xzOf', '-', 'engram'], { input: bytes, maxBuffer: 160 * 1024 * 1024 })
    const sha = digest(bin)
    const name = join(root, 'engram-' + pin)
    const tmp = name + '.' + randomUUID()
    writeFileSync(tmp, bin, { mode: 0o700, flag: 'wx' })
    try {
      if (execFileSync(tmp, ['version'], { encoding: 'utf8' }).trim() !== 'engram ' + pin)
        throw Error('Unsupported runtime.')
      renameSync(tmp, name)
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp)
    }
    next = { version: pin, sha }
  }
  if (!next) throw Error('No previous Engram installation.')
  const dir = mkdtempSync(join(root, 'test-'))
  try {
    await connect(
      dir,
      async (call) => {
        const first = await call('mem_save', {
          title: 'Runtime check',
          content: 'Validate search results.',
          topic_key: 'check',
        })
        await call('mem_update', { id: first.id, content: 'Validate search results and source updates.' })
        const hit = await call('mem_search', { query: 'validate', response_format: 'compact' })
        if (!first.id || hit.results?.[0]?.id !== first.id) throw Error('Engram compatibility check failed.')
        await call('mem_delete', { id: first.id, hard_delete: true })
      },
      next,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  save(current, {
    ...next,
    enabled: old?.enabled ?? true,
    learning: old?.learning ?? true,
    previous: old?.version === next.version ? old?.previous : old && { version: old.version, sha: old.sha },
  })
  return settings()
}

// No HTTP listener, project discovery in the user's repository, or inherited cloud settings.
export async function connect(dir, fn, runtime = json(current)) {
  const bin = join(root, 'engram-' + runtime.version)
  if (!runtime.sha || digest(readFileSync(bin)) !== runtime.sha) throw Error('Invalid Engram executable.')
  const project = basename(dir).toLowerCase()
  mkdir(join(dir, '.engram'))
  save(join(dir, '.engram/config.json'), { project_name: project })
  const child = spawn(bin, ['mcp', '--tools=all'], {
    cwd: dir,
    env: { HOME: dir, ENGRAM_DATA_DIR: dir, PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  let seq = 0
  function fail() {
    for (const p of pending.values()) p.reject(Error('Engram connection stopped.'))
    pending.clear()
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.on('close', fail)
  lines.on('line', (line) => {
    try {
      const { id, result, error } = JSON.parse(line)
      const p = pending.get(id)
      if (!p) return
      pending.delete(id)
      if (error || result?.isError) p.reject(Error('Engram operation rejected.'))
      else p.resolve(result)
    } catch {
      fail()
    }
  })
  function rpc(method, params) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      if (child.exitCode !== null) return reject(Error('Engram unavailable.'))
      pending.set(id, { resolve, reject })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }
  const timer = setTimeout(() => {
    fail()
    child.kill('SIGKILL')
  }, 12000)
  try {
    const hello = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'stackato', version: '1' },
    })
    if (hello.serverInfo.version !== runtime.version) throw Error('Unexpected Engram version.')
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    return await fn(async (name, data) => {
      const args = ['mem_delete', 'mem_update'].includes(name)
        ? { ...data, expected_project: project }
        : { ...data, project }
      const v = (await rpc('tools/call', { name, arguments: args })).content[0].text
      if (v.startsWith('{')) return JSON.parse(v)
      return { result: v }
    })
  } finally {
    clearTimeout(timer)
    child.stdin.end()
    lines.close()
    child.kill()
  }
}
