import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { json, save } from './core.mjs'
import { digest, mergeBinding, reviewFix } from './merge-suite.mjs'

const hex = /^[a-f0-9]{64}$/
function validateRun(run, binding, check, revision) {
  const invalid = () => {
    throw Error('Missing, inconsistent or incomplete merge test evidence.')
  }
  if (
    !run ||
    run.binding !== digest(binding) ||
    run.check !== check.name ||
    run.revision !== revision ||
    !Array.isArray(run.rows) ||
    run.rows.length !== run.total ||
    !Number.isFinite(Date.parse(run.at)) ||
    !run.total ||
    !(run.executed > 0) ||
    (check.expected != null && check.expected !== run.total)
  )
    invalid()
  const byId = new Map()
  let passed = 0,
    failed = 0
  for (const row of run.rows) {
    if (!Array.isArray(row)) invalid()
    const [key, status, label, signature] = row
    if (!hex.test(key) || byId.has(key)) invalid()
    if (status === 'pass') passed++
    else {
      if (!['skip', 'infra', 'fail'].includes(status) || !label || !hex.test(signature)) invalid()
      if (status !== 'skip') failed++
    }
    byId.set(key, row)
  }
  if (
    passed !== run.passed ||
    failed !== run.failed ||
    passed + failed !== run.executed ||
    run.status !== (failed ? 1 : 0)
  )
    invalid()
  return byId
}

// Equal failure counts are insufficient. Compare the exact case, outcome and
// diagnostic signature against the original PR or both parents, including skips.
export function compareRuns(binding, runs, replays = []) {
  const repair = binding.revisions.length === 2
  if (
    ![2, 3].includes(binding.revisions.length) ||
    new Set(binding.revisions).size !== binding.revisions.length ||
    !binding.checks.length ||
    !Array.isArray(replays) ||
    (!repair && replays.length) ||
    runs.some((r) => r.replay) ||
    runs.length !== binding.checks.length * binding.revisions.length
  )
    throw Error('Missing registered merge suite.')
  const known = [],
    blockers = [],
    replayed = [],
    suites = []
  for (const check of binding.checks) {
    const counts = []
    const [candidate, source, destination] = binding.revisions.map((revision) => {
      const run = runs.find((r) => r.check === check.name && r.revision === revision)
      const cases = validateRun(run, binding, check, revision)
      const { total, executed, passed, failed, at } = run
      counts.push({ revision, total, passed, failed, notRun: total - executed, at })
      return cases
    })
    suites.push({ name: check.name, counts })
    for (const [key, row] of candidate) {
      const [, status, label, signature] = row
      if (status === 'pass') continue
      const issue = {
        check: check.name,
        test: label,
        case: key.slice(0, 12),
        status,
        signature: signature.slice(0, 12),
      }
      const matches = (parent) => parent.get(key)?.[1] === status && parent.get(key)?.[3] === signature
      if (status === 'infra') blockers.push({ ...issue, reason: 'Infrastructure or timeout' })
      else if (!matches(source) || (destination && !matches(destination)))
        blockers.push({
          ...issue,
          reason: repair ? 'New or different from original PR' : 'New or different on at least one parent',
        })
      else known.push(issue)
    }
    // A supplemental run must pass exactly one missing case from the original
    // suite on this candidate. It never replaces a failing or skipped result.
    const covered = new Set()
    for (const run of replays.filter((r) => r.check === check.name)) {
      const cases = validateRun(run, binding, { name: check.name }, binding.revisions[0])
      const [key] = cases.keys()
      const meta = run.replay
      if (
        run.total !== 1 ||
        run.passed !== 1 ||
        source.get(key)?.[1] !== 'pass' ||
        candidate.has(key) ||
        covered.has(key) ||
        meta?.source !== binding.revisions[1] ||
        !meta.file ||
        !meta.test
      )
        throw Error('Invalid supplemental test replay.')
      covered.add(key)
      replayed.push({
        check: check.name,
        case: key.slice(0, 12),
        test: meta.test,
        file: meta.file,
        at: run.at,
      })
    }
    for (const key of source.keys()) {
      if (covered.has(key)) continue
      if ((!destination || destination.has(key)) && !candidate.has(key))
        blockers.push({
          check: check.name,
          case: key.slice(0, 12),
          reason: repair ? 'Original PR test missing from candidate' : 'Shared test missing from merge',
        })
    }
  }
  if (replayed.length !== replays.length) throw Error('Unknown supplemental check.')
  return {
    replayed,
    kind: repair ? 'fix' : 'merge',
    status: blockers.length ? 'blocked' : known.length ? 'known' : 'clean',
    digest: digest(replays.length ? [binding, runs, replays] : [binding, runs]),
    commit: binding.revisions[0],
    suites,
    known,
    blockers,
  }
}
export const evidencePath = (info) => join(dirname(info.workspace), 'merge-evidence.json')
export function recordComparison(info, runs, replays = []) {
  const binding = mergeBinding(info)
  const report = compareRuns(binding, runs, replays)
  save(evidencePath(info), { binding, runs, replays })
  return report
}
export function mergeReport(info) {
  if (!(info.remediation?.merge || reviewFix(info)) || !existsSync(evidencePath(info))) return
  try {
    const { binding, runs, progress, replays } = json(evidencePath(info))
    if (digest(binding) !== digest(mergeBinding(info))) return { status: 'stale' }
    if (progress) {
      if (progress.status === 'running') {
        try {
          process.kill(progress.pid, 0)
        } catch {
          return { status: 'error' }
        }
      }
      const { pid, ...visible } = progress
      return { ...visible, kind: reviewFix(info) ? 'fix' : 'merge' }
    }
    return compareRuns(binding, runs, replays)
  } catch {
    return { status: 'stale' }
  }
}

export function mergeReceipt(info, state, actor, name) {
  const report = mergeReport(info)
  const suite = report?.suites?.find((s) => s.name === name)
  if (!suite)
    throw Error(
      'The independent PR comparison is unavailable. Wait for it to finish or block for assistance.',
    )
  const [candidate] = suite.counts
  return {
    receipt: {
      name,
      command: 'Independent PR comparison · ' + report.digest,
      selected: candidate.total,
      passed: candidate.passed,
      failed: candidate.failed,
      notRun: candidate.notRun,
      outcome: report.status,
      comparison: report.digest,
      fingerprint: state.fingerprint,
      checkedAt: candidate.at,
      at: new Date().toISOString(),
      ...actor,
    },
    output: report,
  }
}

export function conditionalGate(info, state, actor) {
  const h = state.handoff
  const report = mergeReport(info)
  const repair = reviewFix(info)
  if (repair) {
    const proof = state.fixComparison
    if (
      !proof ||
      proof.digest !== report?.digest ||
      !['known', 'clean'].includes(report?.status) ||
      proof.fingerprint !== state.fingerprint ||
      proof.card !== actor.card ||
      state.restricted
    )
      throw Error('The PR comparison is incomplete or no longer matches this candidate.')
    if (actor.role === 'developer') {
      if (actor.run !== proof.run || !canCompare(info, state, actor))
        throw Error('Missing Developer check for this comparison.')
      return report
    }
    const last = state.quality?.history.at(-1)
    const expected = actor.comparison ? 'reviewer' : actor.role === 'reviewer' ? 'qa' : 'developer'
    if (
      !['qa', 'reviewer'].includes(actor.role) ||
      h?.run !== proof.run ||
      !last ||
      last.role !== expected ||
      last.comparison !== proof.digest ||
      last.fingerprint !== proof.fingerprint ||
      last.card !== actor.card ||
      (actor.comparison
        ? actor.role !== 'reviewer' || last.run !== actor.run || last.next !== 'approve'
        : last.next !== actor.role || last.run === actor.run)
    )
      throw Error('The PR comparison requires an independent QA and review chain.')
  }
  if (
    (!repair && !h?.merge) ||
    !info.write ||
    !info.remediation?.sameBranch ||
    state.restricted ||
    (!repair && actor?.role !== 'reviewer') ||
    h.card !== actor.card ||
    info.cards[actor.card] !== 'developer' ||
    !actor.run ||
    actor.run === h.run ||
    h.fingerprint !== state.fingerprint ||
    !['known', 'clean'].includes(report?.status) ||
    (actor.comparison &&
      (actor.comparison !== report.digest ||
        actor.commit !== report.commit ||
        actor.fingerprint !== state.fingerprint))
  )
    throw Error('Independent review requires current, complete evidence without new failures.')
  for (const suite of report.suites) {
    const receipt = state.results[suite.name]
    if (
      receipt?.comparison !== report.digest ||
      receipt.card !== actor.card ||
      receipt.run !== actor.run ||
      receipt.role !== actor.role ||
      receipt.fingerprint !== state.fingerprint ||
      receipt.outcome !== report.status
    )
      throw Error('The current agent must inspect the independent comparison with check for ' + suite.name)
  }
  return report
}

// Only a completed, nonempty attempt can enter the exceptional review path.
// A missing check, a launch error or a stale candidate still fails closed.
export function canCompare(info, state, actor) {
  if (
    (!info.remediation?.merge && !reviewFix(info)) ||
    !info.remediation.sameBranch ||
    !info.write ||
    state.restricted ||
    actor.role !== 'developer' ||
    info.cards[actor.card] !== 'developer' ||
    state.approval ||
    state.delivery ||
    (info.pilot && !reviewFix(info))
  )
    return false
  if (!Object.values(state.results).some((r) => ['failed', 'unverified'].includes(r.outcome))) return false
  let binding
  try {
    binding = mergeBinding(info)
  } catch {
    return false
  }
  if (binding.fingerprint !== state.fingerprint) return false
  let failed = false
  for (const { name, command } of binding.checks) {
    const r = state.results[name]
    if (
      !r ||
      typeof r.command !== 'string' ||
      digest(r.command) !== command ||
      r.fingerprint !== state.fingerprint ||
      r.run !== actor.run ||
      r.card !== actor.card ||
      r.role !== 'developer' ||
      !(r.selected > 0) ||
      r.diagnostic?.startsWith('Check timed out') ||
      !['passed', 'failed', 'unverified'].includes(r.outcome)
    )
      return false
    if (r.outcome !== 'passed') failed = true
  }
  return failed
}

// A baseline result supplements, but never replaces, the original Developer
// receipt. QA and Code Review must each inspect every suite on their own run.
export function bindFixComparison(info, state, actor) {
  if (!reviewFix(info) || !canCompare(info, state, actor))
    throw Error('A completed Developer verification is required.')
  const report = mergeReport(info)
  if (!['known', 'clean'].includes(report?.status))
    throw Error(
      report?.status === 'blocked'
        ? 'The candidate has new or missing tests or infrastructure failures. Inspect the comparison.'
        : 'PR comparison pending or unavailable. Block for the result. Do not rerun or edit code.',
    )
  state.fixComparison = {
    card: actor.card,
    run: actor.run,
    fingerprint: state.fingerprint,
    digest: report.digest,
    initial: structuredClone(state.results),
  }
}
