import { join } from 'node:path'
import { source, json, git } from './core.mjs'
import { checkout } from './repository.mjs'

export const policy = json(join(source, 'policies/example-quality.json'))
export function pilot(id, workflow, text, fix = false) {
  // Persist this distinction on new assignments. Older remediation cards still
  // have their original design and contract stages, even after a restart.
  if (fix && workflow === 'fix-bug') return { version: policy.version, deep: true, fromReview: true }
  if (id !== 'demo-echo' || !['fix-bug', 'implement-feature', 'build'].includes(workflow)) return
  const deep =
    workflow === 'fix-bug' ||
    policy.risks.some((r) => new RegExp(r.pattern, 'iu').test(text)) ||
    /migration|payment|permission|identity|database|temporal|persist|security|auth|concuren|roluri/i.test(
      text,
    )
  return { version: policy.version, deep }
}
export function stages(flow, pilot) {
  if (pilot?.fromReview) return ['developer']
  return pilot?.deep ? ['analyst', 'architect', 'qa', 'reviewer', 'developer'] : flow
}
export function risks(info) {
  if (!info?.pilot || info.id !== 'demo-echo') return []
  const paths = git(checkout(info), 'diff', '--name-only', '--no-renames', info.head, '--')
  const inputs = [info.request, paths, JSON.stringify(info.remediation?.findings || [])]
  return policy.risks.filter((r) => inputs.some((t) => new RegExp(r.pattern, 'iu').test(t)))
}
export function checks(info) {
  return Object.fromEntries(risks(info).flatMap((r) => r.checks.map((name) => [name, policy.checks[name]])))
}
