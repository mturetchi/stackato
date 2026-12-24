// A local, operator-prepared .NET fixture. The browser can only confirm its digest.
// Restore the old test project in a disposable copy to avoid retargeting the probes
// when a developer edits the project's ordinary tests.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { git } from './core.mjs'

function load(info, card, run) {
  if (!Number.isSafeInteger(run) || run <= 0) throw Error('Invalid recovery run.')
  const path = join(dirname(info.workspace), 'recovery-' + run + '.json')
  if (!existsSync(path)) return
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 90000)
    throw Error('Invalid local recovery file.')
  const bytes = readFileSync(path)
  const data = JSON.parse(bytes)
  const { project, commit, dotnet, filter, expected, scope, patch } = data
  if (
    project !== info.id ||
    data.card !== card ||
    data.run !== run ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    !/^tests\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(dotnet) ||
    !/^[\w.]+$/.test(filter) ||
    !Number.isSafeInteger(expected) ||
    expected < 1 ||
    typeof patch !== 'string' ||
    !/^[A-Za-z0-9+/]+=*$/.test(patch) ||
    !Array.isArray(scope) ||
    !scope.length ||
    scope.length > 12 ||
    scope.some((x) => typeof x !== 'string' || !x.trim() || x.length > 900)
  )
    throw Error('Invalid recovery scope or test fixture.')
  return { ...data, digest: createHash('sha256').update(bytes).digest('hex') }
}

export function recoveryOffer(info, card, run, fingerprint) {
  if (info.mode !== 'worktree' || info.recovery) return
  const draft = load(info, card, run)
  if (!draft) return
  const { commit, digest, scope, expected } = draft
  if (
    draft.fingerprint !== fingerprint ||
    git(info.workspace, 'rev-parse', 'HEAD') !== commit ||
    git(info.workspace, 'status', '--porcelain')
  )
    throw Error('Recovery requires the original clean candidate.')
  return { commit, digest, scope, expected }
}

export function recoveryChecks(info) {
  if (!info?.recovery) return {}
  const { card, run, digest } = info.recovery
  const fixture = load(info, card, run)
  if (!fixture || fixture.digest !== digest || info.cards[card] !== 'developer')
    throw Error('Restore the approved recovery fixture.')
  const { dotnet, filter, expected, commit, patch } = fixture
  return { recovery: { dotnet, filter, expected, commit, patch, digest } }
}

export function recoverySetup(spec) {
  // A fresh copy has no Git metadata. Fail closed on a stale patch or missing base.
  return `git -C /work archive ${spec.commit} -- ${spec.dotnet} | tar -x -f -
echo ${spec.patch} | base64 -d | gzip -d | git apply --whitespace=nowarn -
`
}
