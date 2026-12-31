import { join, dirname, basename } from 'node:path'
import { beginMerge, verifyPendingMerge } from '../../scripts/conflicts.mjs'
import { inspectCandidate } from '../../scripts/verification.mjs'
import { realpathSync, rmSync } from 'node:fs'
import { runKanbanAdapter } from '../../scripts/models.mjs'
import { board, profileFor, roleFor, json, tasks, kanban, ensureGateway, readRegistry, git } from '../../scripts/core.mjs'
import { targetFor, reviewSnapshot, requiresComparison } from '../../scripts/review.mjs'
import { snapshot } from '../../scripts/snapshot.mjs'
import { checkout, repository, validateCheckout, checkSource, sourcePR } from '../../scripts/repository.mjs'
import { createFlow, resumeState } from '../../scripts/workflows.mjs'
import { context, safeText } from '../../scripts/memory.mjs'
import { attachPreviousReview } from './reports.mjs'
import { pilot } from '../../scripts/quality-policy.mjs'

export function assign({
  id,
  action,
  request,
  routing,
  head,
  live,
  write,
  options,
  memoryVersion,
  uiRequest,
  engine,
  previous,
  remediation,
}) {
  const { repo } = readRegistry()[id]
  if (git(repo, 'rev-parse', 'HEAD') !== head)
    throw Error('Project revision changed. Preview the request again.')
  const selected = targetFor(repo, request)
  if (
    remediation?.merge &&
    (!selected ||
      !uiRequest ||
      !routing?.resolveConflicts ||
      !write ||
      !live ||
      !remediation.sameBranch ||
      JSON.stringify(selected) !== JSON.stringify(remediation.target))
  )
    throw Error('Conflict resolution requires a confirmed assignment on this PR.')
  const target = remediation?.merge ? undefined : selected
  if (
    !target &&
    !write &&
    requiresComparison(request) &&
    (routing?.suggested === 'review-change' || ['review', 'review-change'].includes(action))
  )
    throw Error('Choose a pull request or supply its Bitbucket link before starting a PR review.')
  if (
    target &&
    (write ||
      live ||
      options.working ||
      options.base ||
      !['task', 'review', 'review-change'].includes(action))
  )
    throw Error('Use a separate read-only PR review without local revision or implementation options.')
  const input = target
    ? reviewSnapshot(id, repo, target, options)
    : live
      ? repository(id, repo, remediation?.head ?? head, {
          ...options,
          prFix: remediation?.sameBranch ? remediation : undefined,
        })
      : snapshot(id, repo, { ...options, write })
  // The local preview revision is only a launch guard. Intake must see the actual PR head.
  const intent = (target || remediation) && routing ? { ...routing, head: input.head } : routing || undefined
  const info = { ...input, memoryVersion, action, request, cards: {}, intent, uiRequest, remediation, engine }
  if (write && input.mode === 'worktree')
    info.pilot = pilot(id, routing?.suggested || action, request, !!remediation?.findings?.length)
  if (remediation?.merge) {
    try {
      info.initialProtectedHash = inspectCandidate(info).protectedHash
      beginMerge(info)
      context(info)
    } catch (error) {
      rmSync(dirname(info.workspace), { recursive: true, force: true })
      throw error
    }
  }
  if (previous) info.previousReview = attachPreviousReview(info, previous)
  if (!uiRequest) console.log('Workspace:', checkout(info), info.branch || '')
  createFlow(info, options.hold)
  return Object.keys(info.cards)[0]
}

export function assignment(id, task) {
  const workspace = realpathSync(task.workspace_path)
  const dir = dirname(workspace)
  if (dirname(dir) !== join(tasks, id) || basename(workspace) !== 'repo' || workspace !== task.workspace_path)
    throw Error('Card has no assigned Stackato copy.')
  const info = json(join(dir, 'task.json'))
  if (info.workspace !== workspace || info.id !== id || (info.cards && !Object.hasOwn(info.cards, task.id)))
    throw Error('Project or card mismatch.')
  validateCheckout(info)
  return info
}
export function resume(info, task, answer) {
  if (task.status !== 'blocked') throw Error('Only a blocked assignment can resume.')
  if (!info.write && requiresComparison(info.request) && !info.comparison)
    throw Error(
      'This snapshot has no verified PR diff. Send the review request again to load it via Atlassian MCP.',
    )
  // Before routing, the original unmerged index and both pinned tips must still
  // be available. Later stages have their own committed candidate and review gates.
  if (info.remediation?.merge && !info.workflow) {
    verifyPendingMerge(info)
    context(info)
    checkSource(info, { pr: sourcePR(info), base: info.head })
  }
  if (info.cards?.[task.id] === 'developer' && roleFor(task.assignee) === 'reviewer') {
    runKanbanAdapter('kanban-model.py', {
      board: board(info.id), card: task.id, workspace: info.workspace, resumeSkill: profileFor('reviewer'),
    })
  }
  resumeState(info, task)
  if (answer) kanban(info.id, 'comment', '--author', 'user', '--', task.id, safeText(answer))
  return kanban(info.id, 'unblock', task.id)
}
export function dispatchBoard(id) {
  ensureGateway()
  return JSON.parse(kanban(id, 'dispatch', '--max', '1', '--json'))
}
