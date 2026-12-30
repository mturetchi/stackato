import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { git } from './core.mjs'
import { sandbox } from './workspace.mjs'
import { commandFor, recordedCommand, selectedSuites, inspectCandidate } from './verification.mjs'
import { verifyMerge } from './conflicts.mjs'

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const parser = readFileSync(new URL('./merge-trx.py', import.meta.url), 'utf8')
const settings = ' -- xUnit.ParallelizeTestCollections=false'
// The original, pinned PR source (not the last intermediate commit) is the
// baseline for a review fix. A conflict resolution still needs both parents.
export function reviewFix(info) {
  const fix = info.remediation
  return !!(
    info.write &&
    info.checkout &&
    info.pilot?.fromReview &&
    info.pilot.deep &&
    info.workflow === 'fix-bug' &&
    fix?.sameBranch &&
    !fix.merge &&
    !fix.merged &&
    fix.head === info.head &&
    info.branch === fix.source &&
    fix.target?.prId
  )
}
export function mergeBinding(info) {
  const repair = reviewFix(info)
  if (!repair && (!info.remediation?.merge || !info.checkout || info.pilot))
    throw Error('Expected a supported PR assignment.')
  verifyMerge(info)
  const { fingerprint } = inspectCandidate(info)
  const checks = Object.entries(selectedSuites(info.id, info)).map(([name, spec]) => {
    if (!spec.dotnet || spec.patch || spec.probe || spec.docs || spec.unittest)
      throw Error('Only standard .NET checks support merge comparisons.')
    return { name, command: digest(recordedCommand(spec, info)), expected: spec.expected || null }
  })
  if (!checks.length) throw Error('No registered checks.')
  const commit = git(info.checkout, 'rev-parse', 'HEAD')
  const revisions = [commit, info.head]
  if (repair) {
    if (commit === info.head || git(info.checkout, 'status', '--porcelain', '--untracked-files=all'))
      throw Error('Commit the PR corrections and leave a clean checkout before comparison.')
    git(info.checkout, '--no-replace-objects', 'merge-base', '--is-ancestor', info.head, commit)
  } else revisions.push(info.remediation.destinationHead)
  return { fingerprint, revisions, checks, runner: digest([settings, parser]), request: info.uiRequest }
}
// A renamed or replaced test may still exercise a different contract. Replay
// the original test file in a disposable copy of the corrected revision.
// No other source files are replaced and the normal suite remains separate.
export function replayCase(info, binding, check, file, test) {
  const spec = selectedSuites(info.id, info)[check]
  const root = spec?.dotnet?.replace(/\/[^/]+\.csproj$/, '')
  if (
    !reviewFix(info) ||
    !root ||
    spec.filter ||
    !/^[\w.-]+(?:\/[\w.-]+)*Tests\.cs$/.test(file) ||
    file.split('/').some((part) => part === '.' || part === '..') ||
    !file.startsWith(root + '/') ||
    !/^[\w.]+$/.test(test)
  )
    throw Error('Expected a single original test in the registered suite.')
  const replay = { file, test, source: info.head }
  const result = executeSuite(info, binding, check, binding.revisions[0], replay)
  if (result.status !== 0 || result.total !== 1 || result.passed !== 1)
    throw Error('Original test did not pass on the corrected revision.')
  return { ...result, replay }
}
export function runSuite(info, binding, check, revision) {
  return executeSuite(info, binding, check, revision)
}
function executeSuite(info, binding, check, revision, replay) {
  if (
    !binding.revisions.includes(revision) ||
    !binding.checks.some((c) => c.name === check) ||
    digest(mergeBinding(info)) !== digest(binding)
  )
    throw Error('The merge or check configuration changed.')
  const spec = selectedSuites(info.id, info)[check]
  const cmd = commandFor(spec, info)
  const overlay = replay
    ? 'git --no-replace-objects show ' +
      replay.source +
      ':' +
      replay.file +
      ' > /tmp/candidate/' +
      replay.file
    : ''
  const run = cmd
    .slice(cmd.indexOf('cd /tmp/candidate'))
    .replace(
      ' --logger ',
      replay ? ' --filter FullyQualifiedName=' + replay.test + ' --logger ' : ' --logger ',
    )
    .replace(
      ' --results-directory /tmp/results 2>&1',
      ' --results-directory /tmp/results' + settings + ' 2>&1',
    )
  // Export exact Git blobs for all revisions, bypassing archive exclusions and local build products.
  const script = `set -euo pipefail
mkdir /tmp/candidate
export GIT_INDEX_FILE=/tmp/pr-index
git --no-replace-objects read-tree ${revision}
git --no-replace-objects checkout-index --all --prefix=/tmp/candidate/
unset GIT_INDEX_FILE
${overlay}
set +e
(
set -e
${run}
) >/tmp/runner.log 2>&1
status=$?
set -e
test -s /tmp/results/run.trx || exit 2
/usr/bin/python3 -I - /tmp/results/run.trx <<'PY'
${parser}
PY
exit "$status"`
  const result = sandbox(
    info.checkout,
    false,
    script,
    info.nuget,
    undefined,
    info.checkout,
    1200000,
    spec.temporal,
    true,
  )
  if (result.error || ![0, 1].includes(result.status))
    throw Error('Merge suite did not finish. Check restore, the offline cache and the runner timeout.')
  const data = JSON.parse(result.output)
  if (digest(mergeBinding(info)) !== digest(binding)) throw Error('The candidate changed during comparison.')
  return {
    ...data,
    status: result.status,
    revision,
    check,
    binding: digest(binding),
    at: new Date().toISOString(),
  }
}
