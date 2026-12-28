import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { samplePolicies, defaults } from './samples.mjs'

const home = mkdtempSync(join(tmpdir(), 'stackato-samples-'))
process.env.HOME = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
samplePolicies(home)
const entries = Object.keys(defaults).map((id) => [
  id,
  {
    name: id === 'demo-alpha' ? 'AlphaSample' : id === 'demo-echo' ? 'Echo Sample' : id,
    repo: process.cwd(),
  },
])
writeFileSync(join(home, '.local/share/stackato/projects.json'), JSON.stringify(Object.fromEntries(entries)))
