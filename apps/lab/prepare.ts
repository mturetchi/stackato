import { readFileSync, writeFileSync, rmSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { prepare, lockId, skillVersion } from '../../scripts/bmad.mjs'
import { root, directory } from './paths.ts'
import { createHash } from 'node:crypto'

process.umask(0o077)
const tmp = prepare(directory(root), ['reviewer'])
try {
  const base = join(tmp, 'hosts/bmad-code-review')
  const files = [
    'SKILL.md',
    ...readdirSync(join(base, 'references'))
      .filter((f) =>
        ['review-two-pass.md', 'triage-route.md', 'mode-change.md', 'verification-gap.md'].includes(f),
      )
      .sort()
      .map((f) => 'references/' + f),
  ]
  const workflow = files.map((f) => readFileSync(join(base, f), 'utf8')).join('\n')
  if (!workflow.includes('review-two-pass') || !workflow.includes('Pass 2'))
    throw Error('Missing BMAD two-pass review')
  const hash = createHash('sha256').update(workflow).digest('hex')
  writeFileSync(
    join(tmp, 'review.json'),
    JSON.stringify({ lockId, hash, version: skillVersion('bmad-code-review'), workflow }),
  )
  renameSync(join(tmp, 'review.json'), join(root, 'review.json'))
  console.log('Prepared BMAD Code Review · low · ' + hash.slice(0, 10))
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
