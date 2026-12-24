import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmdirSync } from 'node:fs'
import { git } from '../../scripts/core.mjs'
import { checkout, remoteIdentity, originTransport } from '../../scripts/repository.mjs'
import { bitbucketOrigin, reviewUrl } from '../../scripts/review.mjs'
import { gate } from '../../scripts/verification.mjs'
import { deliver, file, refresh } from '../../scripts/workflows.mjs'
import { readPullRequest } from '../hermes-client/atlassian.mjs'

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
          state.delivery?.status === 'failed'
        ),
    )
  )
    return
  gate(info, state, a)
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
  if (
    fix &&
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

export function checkSource(info, plan, lookup = readPullRequest) {
  if (!plan.pr) throw Error('No verified pull request source for this assignment.')
  const { target } = info.remediation
  const repo = target.workspaceId + '/' + target.repoId
  const pr = lookup(target, true)
  if (
    pr.state !== 'OPEN' ||
    pr.id !== plan.pr.id ||
    pr.url !== plan.pr.url ||
    pr.sourceRepo !== repo ||
    pr.destinationRepo !== repo ||
    pr.source !== plan.pr.source ||
    !pr.destination ||
    pr.destination === pr.source ||
    !/^[a-f0-9]{12,40}$/.test(pr.head) ||
    !plan.base.startsWith(pr.head)
  )
    throw Error('The PR changed or closed. Review the latest revision before pushing.')
  const ref = 'refs/heads/' + pr.source
  const head = execFileSync('git', [...originTransport, 'ls-remote', '--refs', 'origin', ref], {
    cwd: checkout(info),
    stdio: 'pipe',
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim()
  if (head !== plan.base + '\t' + ref) throw Error('The PR source moved. Review its latest revision first.')
}

export function publishApproved(info, cards, { digest, destination, confirm }) {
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
    if (destination === 'pr') checkSource(info, plan)
    const branch = destination === 'pr' ? plan.pr.source : plan.branch
    const pinned = { ...info, origin: remoteIdentity(checkout(info)) }
    // Revalidate the exact checkout and origin after the network round trip.
    if (proposal(pinned, refresh(pinned, false), cards)?.digest !== digest)
      throw Error('The candidate or remote changed.')
    const result = deliver(pinned, state, state.approval.card, branch)
    if (result.status !== 'pushed') throw Error(result.error)
    return result
  } finally {
    rmdirSync(lock)
  }
}
