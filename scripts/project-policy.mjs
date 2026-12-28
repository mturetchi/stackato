import { existsSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { projectHome } from './project-store.mjs'

// Trusted, operator-owned configuration. Never load policy from the checkout
// being reviewed or accept check definitions in project registration requests.
const path = join(projectHome, 'project-policies.json')
function load() {
  if (!existsSync(path)) return {}
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Use an owner-only project policy file (chmod 600).')
  const policies = JSON.parse(readFileSync(path, 'utf8'))
  if (!policies || typeof policies !== 'object' || Array.isArray(policies))
    throw Error('Expected local policies keyed by project ID.')
  return policies
}
const policies = load()
export function projectPolicy(id) {
  return Object.hasOwn(policies, id) ? policies[id] : {}
}
