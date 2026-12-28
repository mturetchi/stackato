import { discussionCurrent, duplicateBody, validateDiscussion } from './discussion.mjs'
import { profileFor } from '../../scripts/core.mjs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
  realpathSync,
  lstatSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { home, mkdir, save, readRegistry, git } from '../../scripts/core.mjs'
import { targetFor, reviewRemote, ReviewError, matchesRevisions, fileDigest } from '../../scripts/review.mjs'
import { readPullRequest, addComment } from '../hermes-client/atlassian.mjs'

const digest = (text) => createHash('sha256').update(text).digest('hex')
const clean = (text) => (typeof text === 'string' ? text.trim() : '')
const lines = (list) => (Array.isArray(list) ? list.map(clean).filter(Boolean) : [])
const receipts = join(home, 'ui', 'bitbucket')
const receiptFile = (id, dir) => join(dir, id + '.json')

function completed(db, card, role) {
  if (!card || card.status !== 'done') return
  const row = db
    .prepare(
      "select id, metadata, ended_at from task_runs where task_id=? and profile in (?,?) and status='done' and outcome='completed' order by id desc limit 1",
    )
    .get(card.card, profileFor(role), 'stackato-' + role)
  if (!row?.metadata) return
  try {
    return { run: row.id, at: row.ended_at ? row.ended_at * 1000 : undefined, data: JSON.parse(row.metadata) }
  } catch {
    return
  }
}

// The first generation of review cards stored the structured list only in the final report.
function normalize(item) {
  const area = clean(item?.area)
  const title = clean(item?.title) || area.charAt(0).toUpperCase() + area.slice(1)
  const location = clean(item?.location)
  let problem = clean(item?.finding) || clean(item?.problem)
  let fix = clean(item?.suggestion) || clean(item?.fix)
  if (!fix) {
    const start = problem.search(
      /(?<=\. )(?=Align |Remove |Assert |Require |Add |Update |Ensure |Change |Move |Validate |Replace )/,
    )
    if (start > 0) {
      fix = problem.slice(start)
      problem = problem.slice(0, start).trim()
    }
  }
  const severity = clean(item?.severity).toLowerCase()
  return {
    title: title || 'Review finding',
    threadId: item?.threadId ?? undefined,
    location,
    problem,
    fix,
    related: lines(item?.related),
    severity: ['low', 'medium', 'high', 'critical', 'info'].includes(severity) ? severity : '',
  }
}
function parseLocation(value) {
  const m = /^([^:\r\n]+):([1-9]\d*)(?:[-–,]\d+)*$/u.exec(value)
  if (!m || m[1].startsWith('/') || m[1].split('/').some((p) => !p || p === '..' || p === '.')) return
  return { path: m[1], line: Number(m[2]) }
}
function lineCount(path) {
  const fd = openSync(path, 'r')
  try {
    const block = Buffer.allocUnsafe(65536)
    let count = 0,
      length,
      last = 10
    while ((length = readSync(fd, block))) {
      const bytes = block.subarray(0, length)
      if (bytes.includes(0)) return 0
      for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) count++
      last = bytes[length - 1]
    }
    return count + Number(last !== 10)
  } finally {
    closeSync(fd)
  }
}

function fileAnchor(info, path) {
  const file = join(info.workspace, path)
  if (!existsSync(file) || realpathSync(file) !== file || !lstatSync(file).isFile()) return
  const literal = ':(literal)' + path
  // The private index contains the merge base. Files added by the PR appear
  // as untracked files in the export, so every line in those files is new.
  const added =
    git(info.workspace, 'ls-files', '--others', '--exclude-standard', '-z', '--', literal) === path + '\0'
  const lines = lineCount(file)
  if (!lines) return
  if (added) return (line) => (line <= lines ? { path, line } : undefined)
  const diff = git(info.workspace, 'diff', '--no-ext-diff', '--no-textconv', '--unified=0', '--', literal)
  if (!diff) return
  const ranges = [...diff.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm)]
  return (line) => {
    if (line > lines) return
    if (ranges.some(([, first, count]) => line >= Number(first) && line < Number(first) + Number(count ?? 1)))
      return { path, line }
    return { path }
  }
}
export function validateCoverage(comparison, verdict, discussion) {
  if (
    comparison?.discussion?.available === false ||
    comparison?.excluded?.length ||
    (Array.isArray(discussion) && discussion.some((d) => d?.status === 'unverified'))
  ) {
    if (!['incomplete', 'changes-required'].includes(verdict))
      throw Error('Review coverage is partial. Use incomplete or changes-required. Approval is unavailable.')
  } else if (verdict === 'incomplete') {
    throw Error('Incomplete is reserved for a review with missing files or discussion.')
  }
}

function aligned(info, data) {
  return (
    data?.revision === info.head &&
    data.base === info.baseline &&
    data.comparison_sha256 === info.comparison?.sha256
  )
}

// Blocked runs can leave a structured handoff in Kanban. Keep it separate
// from completed metadata so it can never authorize publication or a fix.
export function preliminaryFindings(info, state, card) {
  if (
    info.write ||
    !info.comparison ||
    state.restricted ||
    !state.fingerprint ||
    card?.role !== 'reviewer' ||
    card.status !== 'blocked' ||
    card.stopped
  )
    return
  const match = card.comment?.match(/```json\s*([\s\S]*?)```/i)
  if (!match) return
  let data
  try {
    data = JSON.parse(match[1])
  } catch {
    return
  }
  if (
    !aligned(info, data) ||
    data.fingerprint !== state.fingerprint ||
    (data.pr != null && String(data.pr) !== String(info.comparison.prId)) ||
    !Array.isArray(data.findings)
  )
    return
  return data.findings.map(normalize).filter((f) => f.problem && f.location)
}

export function buildReport(info, state, reviewer, report, dir = receipts) {
  const comparison = info.comparison
  const review = reviewer?.data
  if (!review || !['changes-required', 'approve', 'incomplete'].includes(review.verdict)) return
  const discussion = comparison?.discussion
  const partial = !!comparison?.excluded?.length || discussion?.available === false
  let valid = true

  const final = report?.data
  const source = Array.isArray(review.findings) ? review : final
  const list = Array.isArray(source?.findings) ? source.findings : []
  if (discussion) {
    try {
      validateDiscussion(discussion, { ...review, findings: list })
    } catch {
      valid = false
    }
  }
  const current =
    !!comparison &&
    valid &&
    !info.write &&
    aligned(info, review) &&
    aligned(info, source) &&
    review.fingerprint === state.fingerprint &&
    !state.restricted
  const anchors = new Map()
  const findings = list
    .map(normalize)
    .filter((f) => f.problem)
    .map((f) => {
      const thread = discussion?.threads.find((t) => t.id === f.threadId)
      const pos = comparison && !f.threadId && parseLocation(f.location)
      if (pos && !anchors.has(pos.path)) anchors.set(pos.path, fileAnchor(info, pos.path))
      const anchor = thread ? { parentCommentId: thread.id } : pos && anchors.get(pos.path)?.(pos.line)
      const body = [
        '**' + f.title + '**',
        '`' + f.location + '` · ' + info.head.slice(0, 8),
        f.problem,
        f.fix ? '**Suggested change**\n\n' + f.fix : '',
      ]
        .filter(Boolean)
        .join('\n\n')
      const inlineId = digest(JSON.stringify([comparison?.url, info.head, anchor, body]))
      // Earlier releases sent unanchored comments. Preserve their confirmed
      // and pending receipts so recalculating a location cannot resend them.
      const overviewId = digest(JSON.stringify([comparison?.url, info.head, null, body]))
      const overview = existsSync(receiptFile(overviewId, dir))
      const id = overview ? overviewId : inlineId
      const path = receiptFile(id, dir)
      const receipt = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
      const duplicate = duplicateBody(discussion, body)
      const eligible =
        current &&
        discussion?.available !== false &&
        !thread?.resolved &&
        !thread?.deleted &&
        !duplicate &&
        !!anchor &&
        !overview &&
        body.length <= 4000 &&
        !/-----BEGIN |bearer\s+\S+|(?:password|token|secret|api[_-]?key)\s*[:=]\s*\S+|[\x00-\x08]/i.test(body)
      return {
        ...f,
        body,
        id,
        anchor,
        duplicate,
        overview,
        eligible,
        posted: receipt?.commentId,
        locationUnverified: receipt?.locationUnverified,
        postedAt: receipt?.at,
        pending: receipt?.pending,
      }
    })
  return {
    verdict: (partial || !valid) && review.verdict === 'approve' ? 'incomplete' : review.verdict,
    at: reviewer.at,
    reported: report?.at,
    findings,
    discussion: discussion?.threads.map((thread) => {
      const row = Array.isArray(review.discussion) && review.discussion.find((r) => r?.threadId === thread.id)
      return {
        threadId: thread.id,
        resolved: thread.resolved,
        deleted: thread.deleted,
        count: thread.ids.length,
        status: clean(row?.status) || 'unverified',
        evidence: clean(row?.evidence),
        decisionCommentId: row?.decisionCommentId,
        duplicateOf: row?.duplicateOf,
      }
    }),
    reassessment: info.previousReview?.titles.map((title, i) => {
      const row = review.reassessment?.[i]
      return { title, status: clean(row?.status) || 'unverified', evidence: clean(row?.evidence) }
    }),
    current,
    checks: lines(source?.checks ?? review.checks),
    limits: [
      ...(discussion?.available === false
        ? ['Bitbucket discussion unavailable. Repeat the review before approval or posting.']
        : []),
      ...(comparison?.excluded?.length
        ? ['Protected .env changes were excluded. Review them separately before approval.']
        : []),
      ...lines(source?.unverified ?? review.limitations),
    ],
    evidence: ['business', 'documentation', 'implementation', 'consumers']
      .map((key) => ({ key, text: clean(review[key]) }))
      .filter((e) => e.text),
  }
}

export function reviewHandoff(report) {
  if (!report?.current) return
  return {
    verdict: report.verdict,
    discussion: report.discussion?.map(({ threadId, status, decisionCommentId }) => ({
      threadId,
      status,
      decisionCommentId,
    })),
    findings: report.findings.map(({ severity, title, location, problem, fix, related, threadId }) => ({
      ...(threadId ? { threadId } : {}),
      severity,
      title,
      location,
      problem,
      fix,
      related,
    })),
    checks: report.checks,
    reassessment: report.reassessment,
    unverified: report.limits,
  }
}

// Compare only the two filtered snapshots, including additions and deletions. The
// temporary index is separate from both review indexes, even after a force push.
export function attachPreviousReview(info, { info: old, report, card }) {
  if (
    !report?.current ||
    old.id !== info.id ||
    info.write ||
    old.write ||
    !info.comparison ||
    old.comparison?.url !== info.comparison.url
  )
    throw new ReviewError('Cannot attach a review from a different or unverified comparison.')
  const temp = mkdtempSync(join(tmpdir(), 'stackato-recheck-'))
  try {
    git(temp, 'init', '--quiet', '--bare', '--template=')
    function tree(workspace) {
      const run = (...args) => git(workspace, '--git-dir=' + temp, '--work-tree=' + workspace, ...args)
      run('read-tree', '--empty')
      run('-c', 'core.autocrlf=false', 'add', '-f', '--', '.')
      return run('write-tree')
    }
    const before = tree(old.workspace)
    const after = tree(info.workspace)
    const args = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
    const files = git(temp, ...args, '--name-only', '-z', before, after)
      .split('\0')
      .filter(Boolean).length
    const patch = '.git/stackato-since-review.patch'
    const output = join(info.workspace, patch)
    writeFileSync(output, '', { flag: 'wx', mode: 0o600 })
    execFileSync('git', [...args, '--output=' + output, before, after], { cwd: temp, stdio: 'pipe' })
    const previous = {
      card,
      revision: old.head,
      comparison: old.comparison.sha256,
      titles: report.findings.map((finding) => finding.title),
      files,
      sha256: fileDigest(output),
      report: '.git/stackato-previous.json',
      patch,
    }
    save(join(info.workspace, previous.report), {
      card,
      revision: old.head,
      ...reviewHandoff(report),
      evidence: report.evidence,
    })
    return previous
  } catch {
    throw new ReviewError(
      'Could not prepare the previous findings and revision comparison. Retry the review.',
    )
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function validateReassessment(previous, evidence) {
  if (!previous?.titles.length) return
  const rows = evidence.reassessment
  if (
    !Array.isArray(rows) ||
    rows.length !== previous.titles.length ||
    previous.titles.some(
      (_, i) =>
        rows[i]?.index !== i + 1 ||
        !['fixed', 'open', 'unverified'].includes(rows[i].status) ||
        !clean(rows[i].evidence),
    )
  )
    throw Error('Include one reassessment per prior finding in order, with index, status and evidence.')
  if (evidence.verdict === 'approve' && rows.some((r) => r.status !== 'fixed'))
    throw Error('Prior findings remain open or unverified. Request changes or block the review.')
}

export function reportFor(info, state, cards, boardFile) {
  const card = cards.find((c) => c.role === 'reviewer' && c.status === 'done')
  if (!card) return
  const db = new DatabaseSync(boardFile, { readOnly: true })
  try {
    const reviewer = completed(db, card, 'reviewer')
    const report = completed(
      db,
      cards.find((c) => c.card === info.report),
      'orchestrator',
    )
    return buildReport(info, state, reviewer, report)
  } finally {
    db.close()
  }
}

export function refs(repo, comparison) {
  const names = [comparison.source, comparison.destination].map((name) => 'refs/heads/' + name)
  const output = execFileSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', 'ls-remote', '--refs', reviewRemote(repo), ...names],
    {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 25000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    },
  )
  const tips = new Map(
    output
      .trim()
      .split('\n')
      .map((line) => line.split('\t').reverse()),
  )
  return names.map((name) => tips.get(name))
}

function checkRemote(detail, target, repo, read, tips, preview) {
  const c = detail.comparison
  const pinned = c.verification === 'mcp-revisions'
  const pr = read(target, preview || pinned, !!c.discussion)
  const blocked = (message, canRefresh = false) => ({ current: false, message, canRefresh })
  if (pr.url !== c.url || pr.id !== c.prId || pr.state !== 'OPEN')
    return blocked('The PR changed or closed. Check Bitbucket before posting.')
  const [head, base] = tips(repo, c)
  if (pr.source !== c.source || pr.destination !== c.destination || !head || !base)
    return blocked('The PR branches changed or are unavailable. Check Bitbucket before posting.', true)
  if (head !== detail.head || base !== c.destinationHead) {
    const moved =
      head !== detail.head
        ? 'PR #' + c.prId + ' moved from ' + detail.head.slice(0, 8) + ' to ' + head.slice(0, 8)
        : 'The destination moved from ' + c.destinationHead.slice(0, 8) + ' to ' + base.slice(0, 8)
    return blocked(moved + '. Review the latest revision before posting.', true)
  }
  if (pinned || preview) {
    if (!matchesRevisions(pr, target, head, base))
      return blocked('Atlassian MCP and Git could not confirm the same PR revisions. Check again.')
  } else if (digest(pr.diff) !== c.sha256) {
    return blocked('The PR diff changed. Review the latest revision before posting.', true)
  }
  if (!discussionCurrent(c.discussion, pr.comments, detail.review.findings))
    return blocked(
      'Bitbucket discussion changed or is unavailable. Review the latest discussion before posting.',
      true,
    )
  return { current: true, message: '', canRefresh: false }
}

export function commentStatus(
  detail,
  { repo = readRegistry()[detail.cards[0].project].repo, read = readPullRequest, tips = refs } = {},
) {
  const c = detail.comparison
  if (
    !c ||
    detail.stale ||
    detail.write ||
    !detail.review?.current ||
    !detail.cards.length ||
    detail.cards.some((card) => card.status !== 'done')
  )
    throw Error('Only a completed review with matching evidence can post comments.')
  const target = targetFor(repo, c.url)
  if (!target || target.prId !== c.prId || target.workspaceId !== c.workspaceId || target.repoId !== c.repoId)
    throw Error('The PR no longer matches this project.')
  return checkRemote(detail, target, repo, read, tips, true)
}

export function postFinding(
  detail,
  id,
  {
    repo = readRegistry()[detail.cards[0].project].repo,
    read = readPullRequest,
    tips = refs,
    send = addComment,
    dir = receipts,
  } = {},
) {
  const c = detail.comparison
  const finding = detail.review?.findings.find((f) => f.id === id)
  if (
    !c ||
    !finding?.eligible ||
    !detail.review.current ||
    detail.write ||
    detail.stale ||
    detail.cards.some((card) => card.status !== 'done')
  )
    throw Error('Only a completed review with matching evidence can post this comment.')
  const target = targetFor(repo, c.url)
  if (!target || target.prId !== c.prId || target.workspaceId !== c.workspaceId || target.repoId !== c.repoId)
    throw Error('The PR no longer matches this project.')
  mkdir(dir)
  const path = receiptFile(id, dir)
  const existing = () => {
    const receipt = JSON.parse(readFileSync(path, 'utf8'))
    if (receipt.commentId) return receipt
    throw Error('A post is in progress or unconfirmed. Check Bitbucket before retrying.')
  }
  if (existsSync(path)) return existing()
  if (!finding.anchor) throw Error('Posting paused. No verified inline location for this finding.')
  if (finding.threadId != null || finding.anchor.parentCommentId != null) {
    const thread = c.discussion?.threads.find((t) => t.id === finding.threadId)
    if (!thread || thread.deleted || thread.resolved || finding.anchor.parentCommentId !== thread.id)
      throw Error('No verified open Bitbucket thread for this reply.')
  }
  const status = checkRemote(detail, target, repo, read, tips, false)
  if (!status.current) throw Error(status.message)
  // Reserve before sending. A lost write response must never cause an automatic duplicate.
  try {
    writeFileSync(path, JSON.stringify({ pending: true }), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (e.code === 'EEXIST') return existing()
    throw e
  }
  try {
    const revisions =
      c.verification === 'mcp-revisions'
        ? { head: detail.head, base: c.destinationHead, source: c.source, destination: c.destination }
        : undefined
    const receipt = send(target, finding.body, finding.anchor, c.sha256, revisions)
    if (receipt?.rejected) {
      unlinkSync(path)
      throw Error('Bitbucket rejected the comment. Verify write access and the selected location.')
    }
    if (!Number.isSafeInteger(receipt?.commentId) || receipt.commentId <= 0)
      throw Error('Comment not confirmed.')
    const record = {
      commentId: receipt.commentId,
      at: Date.now(),
      locationUnverified: receipt.locationUnverified,
    }
    save(path, record)
    return record
  } catch (e) {
    if (existsSync(path)) throw Error('No confirmation from Bitbucket. Check the PR before posting again.')
    throw e
  }
}
