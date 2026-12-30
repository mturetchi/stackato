import { createHash } from 'node:crypto'
import { mkdirSync, rmdirSync } from 'node:fs'
import { git } from '../../scripts/core.mjs'
import { checkout, remoteIdentity, sourcePR, validateCheckout } from '../../scripts/repository.mjs'
import { bitbucketOrigin, reviewUrl } from '../../scripts/review.mjs'
import { gate } from '../../scripts/verification.mjs'
import { deliver, file, refresh } from '../../scripts/workflows.mjs'
export { checkSource } from '../../scripts/repository.mjs'

// The browser can select only a server-proposed destination. Never accept a ref or URL as input.
export function proposal(info, state, cards) {
  const a = state.approval
  if (
    !a ||
    !info.write ||
    !info.checkout ||
    a.role !== 'reviewer' ||
    info.cards[a.card] !== 'developer' ||
    a.fingerprint !== state.fingerprint ||
    !a.commit ||
    a.commit === info.head ||
    state.delivery?.status === 'pushed' ||
    !cards.some((c) => c.card === a.card && c.status === 'done') ||
    cards.some(
      (c) =>
        c.status !== 'done' &&
        !(
          info.report === c.card &&
          ['blocked', 'triage'].includes(c.status) &&
          (state.delivery?.status === 'failed' || !!a.comparison)
        ),
    )
  )
    return
  const report = gate(info, state, a)
  if (report?.digest !== a.comparison) return
  const repo = checkout(info)
  if (
    git(repo, 'rev-parse', 'HEAD') !== a.commit ||
    git(repo, 'status', '--porcelain', '--untracked-files=all')
  )
    return
  git(repo, 'merge-base', '--is-ancestor', info.head, a.commit)
  const origin = remoteIdentity(repo)
  if (info.origin && info.origin !== origin) throw Error('The origin push destination changed.')
  let pr
  const fix = info.remediation
  if (fix?.sameBranch) {
    validateCheckout(info)
    pr = sourcePR(info)
  } else if (
    fix &&
    !fix.merged &&
    fix.head === info.head &&
    fix.source !== info.branch &&
    !/^(main|master|production|develop|release)$/i.test(fix.source)
  ) {
    try {
      const registered = bitbucketOrigin(repo)
      git(repo, 'check-ref-format', 'refs/heads/' + fix.source)
      if (
        registered.workspaceId === fix.target.workspaceId &&
        registered.repoId === fix.target.repoId &&
        git(repo, 'remote', 'get-url', '--push', 'origin') === git(repo, 'remote', 'get-url', 'origin')
      )
        pr = { id: fix.target.prId, source: fix.source, url: reviewUrl(fix.target) }
    } catch {
      /* Keep the assignment branch available if the PR cannot be identified. */
    }
  }
  const plan = {
    ...(report ? { comparison: report.digest } : {}),
    commit: a.commit,
    branch: info.branch,
    base: info.head,
    pr,
    count: Number(git(repo, 'rev-list', '--count', info.head + '..' + a.commit)),
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([info.id, a.card, a.run, a.fingerprint, origin, plan]))
    .digest('hex')
  return { ...plan, digest }
}

export function publishApproved(info, cards, { digest, destination, confirm, acceptComparison }) {
  const lock = file(info, 'publish.lock')
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch {
    throw Error('A push is already in progress. Refresh the assignment.')
  }
  try {
    const state = refresh(info, false)
    const plan = proposal(info, state, cards)
    if (!plan || confirm !== true || digest !== plan.digest || !['branch', 'pr'].includes(destination))
      throw Error('This delivery proposal is no longer valid. Refresh and check the approval.')
    if (plan.comparison !== acceptComparison || (plan.comparison && destination !== 'pr'))
      throw Error('Explicit acceptance of the current merge comparison is required.')
    if (destination === 'pr' && !plan.pr) throw Error('No verified PR source.')
    if (info.remediation?.sameBranch && destination !== 'pr')
      throw Error('This assignment can only update its original PR.')
    const branch = destination === 'pr' ? plan.pr.source : plan.branch
    const pinned = { ...info, origin: remoteIdentity(checkout(info)) }
    // Bind manual consent to the displayed proposal. The shared push path checks the live PR.
    if (proposal(pinned, refresh(pinned, false), cards)?.digest !== digest)
      throw Error('The candidate or remote changed.')
    const result = deliver(pinned, state, state.approval.card, branch, acceptComparison)
    if (result.status !== 'pushed') throw Error(result.error)
    return result
  } finally {
    rmdirSync(lock)
  }
}
