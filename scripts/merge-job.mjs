import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, dirname } from 'node:path'
import { json, save } from './core.mjs'
import { mergeBinding, runSuite, digest } from './merge-suite.mjs'
import { recordComparison, evidencePath, mergeReport } from './merge-evidence.mjs'

// The API and a worker hook can race. flock releases ownership even on a
// process crash, and the winner rechecks the saved result under the lock.
const script = fileURLToPath(import.meta.url)
export function startComparison(info) {
  const path = evidencePath(info)
  const binding = mergeBinding(info)
  const child = spawn(
    '/usr/bin/flock',
    ['-n', '-F', path + '.lock', process.execPath, script, dirname(path), digest(binding)],
    { stdio: 'ignore', detached: true },
  )
  child.unref()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077)
  const info = json(join(process.argv[2], 'task.json'))
  const path = evidencePath(info)
  const binding = mergeBinding(info)
  const previous = mergeReport(info)
  if (digest(binding) !== process.argv[3] || (previous && !['error', 'stale'].includes(previous.status)))
    process.exit(0)
  let progress
  try {
    const runs = []
    for (const { name } of binding.checks) {
      for (const revision of binding.revisions) {
        progress = {
          status: 'running',
          pid: process.pid,
          completed: runs.length,
          total: binding.checks.length * binding.revisions.length,
          check: name,
          revision,
        }
        save(path, { binding, progress })
        runs.push(runSuite(info, binding, name, revision))
      }
    }
    recordComparison(info, runs)
  } catch {
    save(path, { binding, progress: { ...progress, status: 'error' } })
  }
}
