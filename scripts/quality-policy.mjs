import { projectPolicy } from './project-policy.mjs'
import { git } from './core.mjs'
import { checkout } from './repository.mjs'

export function pilot(id, workflow, text, fix = false) {
  const policy = projectPolicy(id).quality
  // Persist this distinction on new assignments. Older remediation cards still
  // have their original design and contract stages, even after a restart.
  if (fix && workflow === 'fix-bug') return { version: policy?.version ?? 1, deep: true, fromReview: true }
  if (!policy || !['fix-bug', 'implement-feature', 'build'].includes(workflow)) return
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
  const policy = projectPolicy(info?.id).quality
  if (!info?.pilot || !policy) return []
  const paths = git(checkout(info), 'diff', '--name-only', '--no-renames', info.head, '--')
  const inputs = [info.request, paths, JSON.stringify(info.remediation?.findings || [])]
  return policy.risks.filter((r) => inputs.some((t) => new RegExp(r.pattern, 'iu').test(t)))
}
export function checks(info) {
  const policy = projectPolicy(info?.id).quality
  return Object.fromEntries(risks(info).flatMap((r) => r.checks.map((name) => [name, policy.checks[name]])))
}
