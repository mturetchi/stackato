import { activity as memoryActivity } from '../context/index.mjs'
import { previewConflicts } from '../../scripts/conflicts.mjs'
import { profileFor, roleFor } from '../../scripts/core.mjs'
import { commentStatus, preliminaryFindings, reportFor, reviewHandoff, refs } from './reports.mjs'
import { createHash } from 'node:crypto'
import {
  targetFor,
  requiresComparison,
  reviewUrl,
  reviewRemote,
  ReviewError,
  matchesRevisions,
} from '../../scripts/review.mjs'
import { history } from './telemetry.mjs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { existsSync, readFileSync, realpathSync, lstatSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { board, readRegistry, roles, profiles, git, read, json } from '../../scripts/core.mjs'
import { effective, modelFor, runKanbanAdapter } from '../../scripts/models.mjs'
import { agentSkills, profileStatus, yaml } from '../../scripts/agents.mjs'
import { refresh, flows, automaticCorrections } from '../../scripts/workflows.mjs'
import { readPullRequest } from '../hermes-client/atlassian.mjs'
import { intent, mentioned, reportedFinding } from '../../scripts/routing.mjs'
import { reviewFix } from '../../scripts/merge-suite.mjs'
import { prepareQA, rejectedAssessment } from './fix-verification.mjs'
import { canCompare, mergeReport, evidencePath } from '../../scripts/merge-evidence.mjs'
import { startComparison } from '../../scripts/merge-job.mjs'
import { checkout, sourceOrigin, checkSource, sourcePR } from '../../scripts/repository.mjs'
import { gate, required, displayResults } from '../../scripts/verification.mjs'
import { recoveryOffer } from '../../scripts/recovery.mjs'
import { projectPolicy } from '../../scripts/project-policy.mjs'
import { pilot, stages } from '../../scripts/quality-policy.mjs'
import { viewQuality } from '../../scripts/quality.mjs'
import { proposal, publishApproved } from './delivery.mjs'
import { canOfferPush } from '../contracts/delivery.ts'
import { qualityStats } from './quality-stats.mjs'
import { assignment, assign, resume, dispatchBoard } from './assignments.mjs'

export function project(id) {
  const all = readRegistry()
  if (!Object.hasOwn(all, id)) throw Error('Unknown project.')
  return all[id]
}
const boardFile = (id) => join(homedir(), '.hermes/kanban/boards', board(id), 'kanban.db')
export function projects() {
  return Object.entries(readRegistry()).map(([id, { repo, name, brief, revision }]) => {
    const data = {
      id,
      name,
      repo,
      brief,
      revision,
      checks: required(id),
      quality: !!projectPolicy(id).quality,
      board: existsSync(boardFile(id)),
    }
    try {
      return {
        ...data,
        available: true,
        branch: git(repo, 'branch', '--show-current') || 'Detached',
        head: git(repo, 'rev-parse', 'HEAD'),
      }
    } catch {
      return { ...data, available: false, branch: 'Unavailable', head: '' }
    }
  })
}
export function agents(sync = false) {
  return roles.map((role) => {
    const dir = join(profiles, profileFor(role))
    try {
      const config = yaml(join(dir, 'config.yaml'))
      return {
        role,
        ...effective(role, config),
        ...profileStatus(role, { config, sync }),
        shared:
          config.auth?.adopt_external_logins === false &&
          (!existsSync(join(dir, 'auth.json')) ||
            !json(join(dir, 'auth.json')).credential_pool?.['openai-codex']?.length),
        identity: read(join(dir, 'SOUL.md')).split('\n\n')[1],
        skills: agentSkills(role),
        auth: false,
        status: 'unverified',
      }
    } catch {
      return {
        role,
        ...profileStatus(role),
        ready: false,
        model: 'Unavailable',
        provider: '',
        auth: false,
        skills: [],
        identity: '',
      }
    }
  })
}
export function plan(id, text, reportedTarget = undefined) {
  const p = project(id)
  if (mentioned(readRegistry(), text).some((key) => key !== id))
    throw Error('Select the matching project. Each conversation belongs to one repository.')
  const routing = intent(id, p, text)
  const target = targetFor(p.repo, text)
  if (routing.resolveConflicts && !target) throw Error('Choose a pull request to resolve merge conflicts.')
  if (target && routing.write && !routing.resolveConflicts)
    throw Error('Review the PR first. Request implementation separately.')

  if (reportedTarget && (!routing.write || !reportedFinding(text) || routing.reviewFix))
    throw Error('Expected a single reported defect and a direct fix request.')
  const quality = pilot(id, routing.suggested, text, routing.reviewFix || !!reportedTarget)
  return {
    ...routing,
    ...(routing.reviewFix || reportedTarget ? { allowed: ['fix-bug'] } : {}),
    ...(reportedTarget ? { reportedTarget } : {}),
    ...(routing.resolveConflicts ? { conflictTarget: target } : {}),
    ...(target && !routing.resolveConflicts ? { target } : {}),
    head: git(p.repo, 'rev-parse', 'HEAD'),
    roles: [
      'orchestrator',
      ...stages(flows[routing.suggested], quality),
      ...(quality?.deep ? ['qa'] : []),
      ...(routing.write ? ['reviewer'] : []),
    ],
  }
}
function priorReview(id, target, history) {
  for (const entry of history) {
    if (!entry.card.startsWith(id + '~')) throw new ReviewError('Review history project mismatch.')
    const { info, group } = locate(entry.card)
    if (info.uiRequest !== entry.id || info.write || info.comparison?.url !== reviewUrl(target))
      throw new ReviewError('Review history does not match this request and pull request.')
    const reviewer = group.find((c) => c.role === 'reviewer' && c.status === 'done')
    if (!reviewer) continue
    const report = reportFor(info, refresh(info, false), group, boardFile(id))
    if (!report?.current) throw new ReviewError('The earlier review evidence could not be verified.')
    return { info, report, card: reviewer.card, group }
  }
}
// An implementation must use the exact report the user saw, never an older
// successful review selected by searching across conversations.
export function fixSource({ id, entry, target }, verifyRemote = false) {
  const prior = priorReview(id, target, [entry])
  if (!prior || !prior.group.every((card) => card.status === 'done') || prior.group[0].root !== entry.card)
    throw Error('Wait for this PR review to finish before requesting fixes.')
  const { info, report, group } = prior
  const repo = project(id).repo
  const url = info.comparison.url
  if (!targetFor(repo, url) || !report.findings.length)
    throw Error('This review has no verified findings to fix.')
  const { findings } = reviewHandoff(report)
  const evidence = JSON.stringify(findings)
  const binding = {
    entry,
    target,
    head: info.head,
    sameBranch: true,
    source: info.comparison.source,
    destination: info.comparison.destination,
    origin: sourceOrigin(repo, info.comparison.source, info.comparison.destination),
    count: findings.length,
    digest: createHash('sha256').update(evidence).digest('hex'),
  }
  if (verifyRemote) {
    const status = commentStatus({ ...info, cards: group, review: report }, { repo })
    if (!status.current)
      throw Error('PR revisions could not be confirmed. Review the latest revision before fixing findings.')
  }
  return { binding, findings }
}

// Bind authorization to both branch tips and the exact conflict paths.
export function conflictSource(
  { id, target, text },
  readPR = readPullRequest,
  tips = refs,
  inspect = previewConflicts,
) {
  const p = project(id)
  const url = reviewUrl(target)
  const link = targetFor(p.repo, text)
  if (!link || reviewUrl(link) !== url || !intent(id, p, text).resolveConflicts)
    throw Error('Select the matching PR and explicitly request conflict resolution.')
  const pr = readPR(target, true)
  const slug = target.workspaceId + '/' + target.repoId
  if (
    pr.state !== 'OPEN' ||
    pr.url !== url ||
    pr.id !== target.prId ||
    pr.sourceRepo !== slug ||
    pr.destinationRepo !== slug
  )
    throw Error('Select an open PR with both branches in the registered repository.')
  const { source, destination } = pr
  const origin = sourceOrigin(p.repo, source, destination)
  git(p.repo, 'check-ref-format', 'refs/heads/' + destination)
  const [head, destinationHead] = tips(p.repo, pr)
  if (!matchesRevisions(pr, target, head, destinationHead))
    throw Error('Atlassian and Git disagree on the PR revisions. Refresh before resolving conflicts.')
  const binding = {
    merge: true,
    target,
    source,
    destination,
    head,
    destinationHead,
    sameBranch: true,
    origin,
    count: 0,
  }
  return { binding: { ...binding, conflicts: inspect(p.repo, binding) }, findings: [] }
}

// The user supplied a new defect, not a request to replay an earlier review.
// Resolve the current PR on submission and again at confirmation.
export function reportedSource(
  { id, target, text },
  readPR = readPullRequest,
  tips = refs,
  fetchHead = fetchReviewedHead,
) {
  const repo = project(id).repo
  const finding = reportedFinding(text)
  const url = reviewUrl(target)
  if (!finding || !targetFor(repo, url) || !intent(id, project(id), text).write)
    throw Error('Invalid reported fix or PR target.')
  const pr = readPR(target, true)
  const merged = pr.state === 'MERGED'
  const slug = target.workspaceId + '/' + target.repoId
  if (
    (!merged && pr.state !== 'OPEN') ||
    pr.url !== url ||
    pr.id !== target.prId ||
    pr.sourceRepo !== slug ||
    pr.destinationRepo !== slug
  )
    throw Error('The PR is unavailable for this project. Check the current PR before requesting a fix.')
  if (merged && intent(id, project(id), text).push)
    throw Error('This PR has merged. Request a local fix without push and review its new branch first.')
  const { source, destination } = pr
  const origin = sourceOrigin(repo, source, destination)
  git(repo, 'check-ref-format', 'refs/heads/' + destination)
  const [sourceHead, destinationHead] = tips(repo, pr)
  const head = merged ? destinationHead : sourceHead
  if (merged) {
    // A merged PR can have a deleted source and a historical destination SHA.
    // Require the PR commit to be reachable from the current destination.
    if (!/^[0-9a-f]{12,40}$/.test(pr.head) || !/^[0-9a-f]{40}$/.test(head))
      throw Error('Cannot confirm the merged PR revision.')
    fetchHead(repo, head)
    try {
      const revision = git(repo, 'rev-parse', '--verify', pr.head + '^{commit}')
      if (!revision.startsWith(pr.head)) throw Error()
      git(repo, '--no-replace-objects', 'merge-base', '--is-ancestor', revision, head)
    } catch {
      throw Error('The PR commit could not be verified on the destination branch. Check its merge history.')
    }
  } else if (!matchesRevisions(pr, target, head, destinationHead))
    throw Error('Atlassian and Git disagree on the PR revisions. Refresh before requesting a fix.')
  const findings = [
    {
      title: 'Reported defect in ' + finding.location,
      severity: 'high',
      location: finding.location,
      problem: finding.description,
    },
  ]
  const digest = createHash('sha256').update(JSON.stringify(findings)).digest('hex')
  return {
    binding: {
      reported: true,
      target,
      head,
      source,
      destination,
      destinationHead,
      sameBranch: !merged,
      merged,
      origin,
      digest,
      count: 1,
    },
    findings,
  }
}

export function fetchReviewedHead(repo, head, remote = reviewRemote(repo)) {
  if (!/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid reviewed commit.')
  // The review snapshot has its own object database. Import only the verified
  // commit without moving the user's branch, index, remote refs or FETCH_HEAD.
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--refmap=',
      remote,
      head,
    ],
    {
      cwd: repo,
      timeout: 60000,
      stdio: 'pipe',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    },
  )
  if (git(repo, 'rev-parse', head + '^{commit}') !== head) throw Error('Reviewed commit unavailable.')
}

export function launch({ id, text, memoryVersion, request, preview, engine, history = [], autoPush = false }) {
  const { fix, ...expected } = preview
  const routing = plan(id, text, fix?.reported ? fix.target : undefined)
  if (
    JSON.stringify(routing) !== JSON.stringify(expected) ||
    !!(routing.reviewFix || routing.reportedTarget || routing.resolveConflicts) !== !!fix ||
    !!routing.resolveConflicts !== !!fix?.merge
  )
    throw Error('The revision or permissions changed. Send a fresh request.')
  if (autoPush) {
    if (autoPush !== true || fix?.merged || !routing.write || routing.push || !canOfferPush(text))
      throw Error('Automatic delivery is unavailable for this request.')
    routing.push = true
  }
  let remediation
  if (fix) {
    const { binding, findings } = fix.merge
      ? conflictSource({ id, target: routing.conflictTarget, text })
      : fix.reported
        ? reportedSource({ id, target: fix.target, text })
        : fixSource({ id, entry: fix.entry, target: fix.target }, true)
    if (JSON.stringify(binding) !== JSON.stringify(fix))
      throw Error(
        fix.merge
          ? 'The PR changed after confirmation. Select it again to check the latest conflicts.'
          : 'The review changed after confirmation. Send a fresh request.',
      )
    if (!binding.merged && !binding.merge) fetchReviewedHead(project(id).repo, binding.head)
    remediation = { ...binding, findings }
  }
  const card = assign({
    id,
    action: 'task',
    request: text,
    routing,
    head: preview.head,
    write: routing.write,
    live: routing.write,
    options: { push: routing.push, nuget: true },
    memoryVersion,
    uiRequest: request,
    engine,
    remediation,
    previous: routing.target ? priorReview(id, routing.target, history) : undefined,
  })
  try {
    dispatchBoard(id)
  } catch {
    return { card, warning: 'Queued. Verify gateway availability.' }
  }
  return { card }
}
function rows(id) {
  project(id)
  if (!existsSync(boardFile(id))) return []
  const db = new DatabaseSync(boardFile(id), { readOnly: true })
  try {
    return db
      .prepare(
        `select id, title, assignee,status,model_override,provider_override,reasoning_effort, created_at, started_at, completed_at, created_by, workspace_path,body,
      case when status='running' then 'running:' || current_run_id
           when status in ('ready','review') then status || ':' || (select max(id) from task_events where task_id=t.id)
           end as stop_token,
      case when status='blocked' then (select case when json_valid(payload) then json_extract(payload,'$.stackato_stop') end
          from task_events where task_id=t.id and kind='blocked' order by id desc limit 1) end as stopped,
      (select ended_at from task_runs where task_id=t.id order by id desc limit 1) as ended,
      (select case when r.outcome='blocked' and r.ended_at is not null and
          (t.status='blocked' or (t.status='triage' and exists (
            select 1 from task_events e where e.task_id=t.id and e.run_id=r.id
              and e.kind='block_loop_detected' and json_valid(e.payload)
              and json_extract(e.payload,'$.kind')='needs_input'
              and json_extract(e.payload,'$.source_status')='review'
          ))) then r.id end from task_runs r
        where r.task_id=t.id order by r.id desc limit 1) as blocked_review,
      (select created_at from task_comments where task_id=t.id order by id desc limit 1) as comment_at,
      last_failure_error as failure, coalesce((select summary from task_runs where task_id=t.id and summary is not null order by id desc limit 1),result) as result,
      (select body from task_comments where task_id=t.id order by id desc limit 1) as comment
      from tasks t where created_by='stackato' order by created_at desc,rowid desc`,
      )
      .all()
  } finally {
    db.close()
  }
}
function summarize(id, list) {
  const roots = new Map()
  for (const r of list) roots.set(r.workspace_path, id + '~' + r.id)
  return list.map((r) => ({
    project: id,
    id: id + '~' + r.id,
    root: roots.get(r.workspace_path),
    card: r.id,
    title: r.title,
    role: roleFor(r.assignee),
    status: r.status,
    stopToken: r.stop_token || undefined,
    stopped: !!r.stopped,
    created: r.created_at * 1000,
    started: r.started_at ? r.started_at * 1000 : undefined,
    ended: r.completed_at || r.ended ? (r.completed_at || r.ended) * 1000 : undefined,
    commentAt: r.comment_at ? r.comment_at * 1000 : undefined,
    result: r.stopped ? 'Stopped by you. Resume the assignment to continue.' : r.result,
    comment: r.comment,
    failure: r.failure,
    model: r.model_override,
    provider: r.provider_override,
    effort: r.reasoning_effort,
  }))
}
export const cards = (id) => summarize(id, rows(id))
export function scorecard(id) {
  const samples = []
  let unavailable = 0
  const visited = new Set()
  for (const task of rows(id)) {
    if (visited.has(task.workspace_path)) continue
    visited.add(task.workspace_path)
    try {
      const info = assignment(id, task)
      if (!info.write) continue
      const state = json(join(dirname(info.workspace), 'state.json'))
      const runs = history(boardFile(id), info, state.checkpoints).filter((run) => run.run != null)
      samples.push({ quality: state.quality, approval: state.approval, runs })
    } catch {
      unavailable++
    }
  }
  return { ...qualityStats(samples), unavailable }
}
function locate(key) {
  const [id, card, extra] = key.split('~')
  if (extra !== undefined || !/^t_[\w-]+$/.test(card)) throw Error('Invalid assignment.')
  const list = rows(id)
  const task = list.find((r) => r.id === card)
  if (!task) throw Error('Unknown assignment.')
  const info = assignment(id, task)
  const group = summarize(
    id,
    list.filter((r) => r.workspace_path === task.workspace_path),
  ).reverse()
  return { task, info, group, list }
}
function mergeReviewOffer(info, state, task) {
  if (
    !task ||
    task.stopped ||
    task.status !== 'blocked' ||
    task.workspace_path !== info.workspace ||
    roleFor(task.assignee) !== 'developer' ||
    !task.blocked_review ||
    task.blocked_review !== state.lastRun ||
    !canCompare(info, state, { card: task.id, role: 'developer', run: state.lastRun })
  )
    return
  return {
    key: info.id + '~' + task.id,
    run: state.lastRun,
    fingerprint: state.fingerprint,
    ...(reviewFix(info) ? { next: 'qa' } : {}),
  }
}
export function mergeReview({ key, confirm, run, fingerprint, comparison, next }) {
  const { info, task } = locate(key)
  const stateHash = createHash('sha256')
    .update(readFileSync(join(dirname(info.workspace), 'state.json')))
    .digest('hex')
  const state = refresh(info, false)
  const offer = mergeReviewOffer(info, state, task)
  if (
    !offer ||
    confirm !== true ||
    offer.run !== run ||
    offer.fingerprint !== fingerprint ||
    offer.next !== next
  )
    throw Error('This PR assignment changed. Refresh before continuing.')
  const report = mergeReport(info)
  if (!comparison && (!report || ['error', 'stale'].includes(report.status))) {
    startComparison(info)
    return { started: true }
  }
  if (!comparison || report?.digest !== comparison)
    throw Error('Refresh the comparison before requesting review.')
  const evidenceHash = createHash('sha256')
    .update(readFileSync(evidencePath(info)))
    .digest('hex')
  const actor = { role: 'developer', card: task.id, run }
  const qaTransfer = reviewFix(info)
    ? prepareQA(info, state, actor, rejectedAssessment(boardFile(info.id), info, state, actor))
    : undefined
  checkSource(info, { pr: sourcePR(info), base: info.head })
  const selection = modelFor(
    info,
    qaTransfer ? 'qa' : 'reviewer',
    qaTransfer ? '' : 'Independent review of the committed merge and comparative test results',
  )
  if (mergeReport(info)?.digest !== comparison) throw Error('Comparison changed before handoff.')
  runKanbanAdapter('kanban-rework.py', {
    mergeReview: true,
    stateHash,
    qaTransfer,
    board: board(info.id),
    workspace: info.workspace,
    card: task.id,
    run,
    fingerprint,
    push: !!info.push,
    selection,
    commit: report.commit,
    evidenceHash,
  })
  try {
    dispatchBoard(info.id)
  } catch {
    return { warning: 'Review queued. Check gateway availability.' }
  }
  return { ok: true }
}
function reworkOffer(info, state, task) {
  if (
    task?.stopped ||
    !info.write ||
    !info.checkout ||
    state.restricted ||
    state.approval ||
    state.delivery ||
    !(state.corrections >= automaticCorrections) ||
    !['blocked', 'triage'].includes(task?.status) ||
    !(roleFor(task.assignee) === 'reviewer' || (info.pilot && roleFor(task.assignee) === 'qa')) ||
    (info.pilot &&
      (state.quality?.history.at(-1)?.next !== 'block' ||
        state.quality.history.at(-1).run !== task.blocked_review)) ||
    info.cards[task.id] !== 'developer' ||
    state.handoff?.card !== task.id ||
    state.handoff.fingerprint !== state.fingerprint ||
    !task.blocked_review ||
    task.blocked_review !== state.lastRun
  )
    return
  const local = state.localReview
  if (local?.blockedRun === task.blocked_review) {
    if (
      info.push ||
      info.pilot ||
      roleFor(task.assignee) !== 'reviewer' ||
      local.card !== task.id ||
      local.fingerprint !== state.fingerprint ||
      state.handoff.run !== 'local-' + local.commit ||
      git(checkout(info), 'rev-parse', 'HEAD') !== local.commit ||
      git(checkout(info), 'status', '--porcelain')
    )
      return
    gate(info, state, state.handoff)
    const { commit, base, summary } = local
    return {
      key: info.id + '~' + task.id,
      run: task.blocked_review,
      fingerprint: state.fingerprint,
      localReview: { commit, base, summary },
    }
  }
  const recovery = recoveryOffer(info, task.id, task.blocked_review, state.fingerprint)
  return { key: info.id + '~' + task.id, run: task.blocked_review, fingerprint: state.fingerprint, recovery }
}
export function authorizeRework({ key, confirm, push, run, fingerprint, recoveryDigest, reviewCommit }) {
  const { info, task } = locate(key)
  const state = refresh(info, false)
  const offer = reworkOffer(info, state, task)
  if (
    confirm !== true ||
    !offer ||
    offer.localReview?.commit !== reviewCommit ||
    offer.recovery?.digest !== recoveryDigest ||
    offer.run !== run ||
    offer.fingerprint !== fingerprint ||
    !!info.push !== push
  )
    throw Error('The review or permissions changed. Refresh the assignment before authorizing another round.')
  const selection = reviewCommit
    ? undefined
    : modelFor(info, 'developer', 'User authorized one additional correction')
  try {
    runKanbanAdapter('kanban-rework.py', {
      board: board(info.id),
      workspace: info.workspace,
      card: task.id,
      run,
      fingerprint,
      push,
      selection,
      recovery: offer.recovery,
      reviewCommit,
      corrections: state.corrections,
    })
  } catch {
    if (reviewCommit)
      throw Error('Could not resume independent review. Refresh the assignment and check its revision.')
    throw Error(
      'Could not return this review to Developer. Refresh and check the assignment and model overrides.',
    )
  }
  try {
    dispatchBoard(info.id)
  } catch {
    return { warning: (reviewCommit ? 'Reviewer' : 'Developer') + ' queued. Check gateway availability.' }
  }
  return { ok: true }
}
export function stopCard({ key, token }) {
  const { info, task } = locate(key)
  if (task.stop_token !== token || !roles.includes(roleFor(task.assignee)))
    throw Error('This run has changed. Refresh the assignment before stopping it.')
  try {
    runKanbanAdapter('kanban-stop.py', {
      board: board(info.id),
      card: task.id,
      profile: task.assignee,
      workspace: info.workspace,
      token,
    })
  } catch {
    throw Error('Hermes could not confirm the stop. Check the current run and retry if still active.')
  }
  return { stopped: true }
}
export function resumeCard({ key, text, allowWrite, push }) {
  const { info, task } = locate(key)
  if (!roles.includes(roleFor(task.assignee))) throw Error('Unknown agent.')
  if (!!info.write !== allowWrite || !!info.push !== push)
    throw Error('Confirm the existing assignment permissions before resuming.')
  resume(info, task, text)
  try {
    dispatchBoard(info.id)
  } catch {
    return { warning: 'Unblocked. Verify gateway availability.' }
  }
  return { ok: true }
}
function changed(info) {
  const repo = checkout(info)
  const base = info.checkout ? [info.head] : []
  const tracked = git(
    repo,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--name-only',
    '--no-renames',
    '-z',
    ...base,
    '--',
  )
  const fresh = git(repo, 'ls-files', '--others', '--exclude-standard', '-z')
  return Array.from(new Set([...tracked.split('\0'), ...fresh.split('\0')].filter(Boolean)))
}
export function publish({ key, ...input }) {
  const { info, group } = locate(key)
  return publishApproved(info, group, input)
}
export function details(key) {
  const { group, info, list } = locate(key)
  const path = join(dirname(info.workspace), 'state.json')
  const previous = existsSync(path) ? json(path) : null
  const state = previous ? refresh(info, false) : {}
  let approval = state.approval
  if (approval) {
    try {
      gate(info, state, approval)
    } catch {
      approval = null
    }
    if (!group.some((c) => c.card === approval?.card && c.status === 'done')) approval = null
  }
  const stale = !!previous && previous.fingerprint !== state.fingerprint
  let deliveryPlan, deliveryIssue
  if (approval && info.write && !stale) {
    try {
      deliveryPlan = proposal(info, state, group)
    } catch {
      deliveryIssue = 'Check the approved revision, branch and origin push destination.'
    }
  }
  const commits = info.checkout
    ? git(checkout(info), 'log', '-30', '--format=%h %s', info.head + '..HEAD', '--')
        .split('\n')
        .filter(Boolean)
    : []
  return {
    cards: group,
    memory: memoryActivity(info),
    preliminary: stale
      ? undefined
      : preliminaryFindings(
          info,
          state,
          group.find((c) => c.status === 'blocked'),
        ),
    review: info.pilot ? undefined : reportFor(info, state, group, boardFile(info.id)),
    models: history(boardFile(info.id), info, state.checkpoints, profiles, state.quality?.history),
    workflow: info.workflow || info.action || 'review',
    branch: info.branch,
    mode: info.mode || 'snapshot',
    head: info.head,
    comparison: info.comparison,
    previousReview: info.previousReview,
    needsComparison: !info.write && requiresComparison(info.request) && !info.comparison,
    write: info.write,
    push: !!info.push,
    corrections: state.corrections || 0,
    mergeComparison: mergeReport(info),
    initialVerification: state.fixComparison?.initial,
    mergeReview:
      info.remediation?.merge || reviewFix(info)
        ? mergeReviewOffer(
            info,
            state,
            list.find((t) => info.cards[t.id] === 'developer'),
          )
        : undefined,
    rework: reworkOffer(
      info,
      state,
      list.find((t) => t.id === state.handoff?.card && t.workspace_path === info.workspace),
    ),
    required: required(info.id, info),
    quality: viewQuality(info, state),
    stale,
    results: displayResults(info, state.results),
    approval,
    deliveryPlan,
    deliveryIssue,
    delivery: state.delivery,
    checkpoints: state.checkpoints || [],
    files: changed(info),
    commits,
  }
}
export function diff(key, file) {
  const { info } = locate(key)
  return fileDiff(info, file)
}
export function fileDiff(info, file) {
  const root = checkout(info)
  const trackedEnv = file === '.env' && info.reviewRootEnv && !info.checkout && !info.write && !info.working
  if (
    !changed(info).includes(file) ||
    file.split('/').includes('..') ||
    (!trackedEnv && /(^|\/)(\.env.*|credentials\.json|auth\.json|[^/]+\.(?:pem|key|pfx))$/i.test(file))
  )
    throw Error('File unavailable for preview.')
  const path = join(root, file)
  const limit = 1024 * 1024
  let original = Buffer.alloc(0),
    modified = Buffer.alloc(0)
  const ref = (info.checkout ? info.head : '') + ':' + file
  const args = { cwd: root, maxBuffer: limit, stdio: 'pipe' }
  if (
    info.checkout
      ? git(root, 'ls-tree', info.head, '--', ':(literal)' + file)
      : git(root, 'ls-files', '--', ':(literal)' + file)
  )
    original = execFileSync('git', ['show', ref], args)
  if (existsSync(path)) {
    if (realpathSync(path) !== path || !lstatSync(path).isFile() || lstatSync(path).size > limit)
      throw Error('Only small regular files can be shown.')
    modified = readFileSync(path)
  }
  if (original.includes(0) || modified.includes(0)) throw Error('Binary preview unavailable.')
  return { file, original: original.toString(), modified: modified.toString() }
}
