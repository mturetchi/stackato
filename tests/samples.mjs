// Synthetic repositories for automated tests. Never read the operator's registry.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
export const defaults = Object.fromEntries(
  ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'].map((name) => [
    'demo-' + name,
    { directory: name + '-sample', brief: 'Check the example documentation.' },
  ]),
)
export function samplePolicies(home) {
  const root = join(home, '.local/share/stackato')
  mkdirSync(root, { recursive: true })
  const unit = { unittest: 'tests/sample/test_example.py' }
  const policies = {
    'demo-alpha': { sensitive: true },
    'demo-delta': {
      checks: { discussion: unit },
      reviewRootEnv: true,
      sourcePattern: '^Secrets/Sample[.]Secrets[.]Abstractions/[^/]+[.]cs$',
      protectedPattern: '^Sample[.]Store/Migrations/',
    },
    'demo-echo': {
      checks: { diagnostics: unit },
      quality: {
        version: 1,
        risks: [
          {
            name: 'Ordering',
            pattern: 'SampleQueue',
            checks: ['executor', 'gateway', 'activity'],
            criteria: ['Order items consistently.'],
          },
          {
            name: 'Repeat',
            pattern: 'SampleQueue|retry|re[îi]ncerc',
            checks: ['operation-store'],
            criteria: ['Avoid duplicate items.'],
          },
        ],
        checks: { executor: unit, gateway: unit, activity: unit, 'operation-store': unit },
      },
    },
    'demo-foxtrot': { checks: { policy: unit } },
  }
  writeFileSync(join(root, 'project-policies.json'), JSON.stringify(policies), { mode: 0o600, flag: 'wx' })
}
