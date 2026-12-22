import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import {
  existsSync,
  writeFileSync,
  readFileSync,
  openSync,
  closeSync,
  statSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { source, home, mkdir } from './core.mjs'
import { pathToFileURL } from 'node:url'

const url = 'http://127.0.0.1:41768'
const ui = join(home, 'ui')
const launch = join(ui, 'launch')
export function ticket() {
  mkdir(launch)
  for (const name of readdirSync(launch)) {
    const path = join(launch, name)
    if (/^[a-f0-9]{64}$/.test(name) && Date.now() - statSync(path).mtimeMs > 90000) unlinkSync(path)
  }
  const key = randomBytes(32).toString('hex')
  writeFileSync(join(launch, createHash('sha256').update(key).digest('hex')), '', { flag: 'wx', mode: 0o600 })
  return url + '/#' + key
}
async function ready() {
  try {
    const res = await fetch(url + '/instance', { signal: AbortSignal.timeout(900), redirect: 'error' })
    const code = readFileSync(join(ui, 'instance'), 'utf8')
    if (!res.ok || (await res.text()) !== createHash('sha256').update(code).digest('hex'))
      throw Error('Port 41768 is already occupied.')
    return true
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') return false
    throw err
  }
}
export async function start() {
  process.umask(0o077)
  mkdir(ui)
  if (!existsSync(join(source, 'apps/web/dist/index.html')))
    throw Error('Build Stackato before starting the desktop application.')
  if (!(await ready())) {
    const log = openSync(join(ui, 'server.log'), 'a', 0o600)
    const env = {
      ...process.env,
      PATH: [dirname(process.execPath), join(homedir(), '.local/bin'), process.env.PATH].join(':'),
    }
    const server = spawn(process.execPath, [join(source, 'apps/server/index.ts')], {
      cwd: source,
      env,
      detached: true,
      stdio: ['ignore', log, log],
    })
    server.unref()
    closeSync(log)
    for (let i = 0; i < 80; i++) {
      await delay(150)
      if (await ready()) return
    }
    throw Error('Cannot start Stackato. Check ' + join(ui, 'server.log'))
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await start()
    const browser = spawn('xdg-open', [ticket()], { detached: true, stdio: 'ignore' })
    browser.unref()
  } catch (err) {
    spawn('notify-send', ['Stackato', err.message])
    process.exitCode = 1
  }
}
