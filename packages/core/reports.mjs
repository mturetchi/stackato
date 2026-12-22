import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { home, mkdir, save, readRegistry, git } from '../../scripts/core.mjs'
import { targetFor, reviewRemote } from '../../scripts/review.mjs'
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
      "select id, metadata, ended_at from task_runs where task_id=? and profile=? and status='done' and outcome='completed' order by id desc limit 1",
    )
    .get(card.card, 'stackato-' + role)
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
function anchorFor(info, location) {
  const pos = parseLocation(location)
  if (!pos) return
  const diff = git(
    info.workspace,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--unified=0',
    '--',
    ':(literal)' + pos.path,
  )
  for (const [, first, count] of diff.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm)) {
    if (pos.line >= Number(first) && pos.line < Number(first) + Number(count ?? 1)) return pos
  }
}
export function buildReport(info, state, reviewer, report, dir = receipts) {
  const comparison = info.comparison
  const review = reviewer?.data
  if (!review || !['changes-required', 'approve'].includes(review.verdict)) return
  const aligned = (data) =>
    data?.revision === info.head &&
    data.base === info.baseline &&
    data.comparison_sha256 === comparison?.sha256
  const final = report?.data
  const source = Array.isArray(review.findings) ? review : final
  const list = Array.isArray(source?.findings) ? source.findings : []
  const current =
    !!comparison &&
    !info.write &&
    aligned(review) &&
    aligned(source) &&
    review.fingerprint === state.fingerprint &&
    !state.restricted
  const findings = list
    .map(normalize)
    .filter((f) => f.problem)
    .map((f) => {
      const anchor = comparison && anchorFor(info, f.location)
      const body = [
        '**' + f.title + '**',
        '`' + f.location + '` · ' + info.head.slice(0, 8),
        f.problem,
        f.fix ? '**Suggested change**\n\n' + f.fix : '',
      ]
        .filter(Boolean)
        .join('\n\n')
      const id = digest(JSON.stringify([comparison?.url, info.head, anchor, body]))
      const path = receiptFile(id, dir)
      const receipt = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
      const eligible =
        current &&
        !!parseLocation(f.location) &&
        body.length <= 4000 &&
        !/-----BEGIN |bearer\s+\S+|(?:password|token|secret|api[_-]?key)\s*[:=]\s*\S+|[\x00-\x08]/i.test(body)
      return {
        ...f,
        body,
        id,
        anchor,
        eligible,
        posted: receipt?.commentId,
        postedAt: receipt?.at,
        pending: receipt?.pending,
      }
    })
  return {
    verdict: review.verdict,
    at: reviewer.at,
    reported: report?.at,
    findings,
    current,
    checks: lines(source?.checks ?? review.checks),
    limits: lines(source?.unverified ?? review.limitations),
    evidence: ['business', 'documentation', 'implementation', 'consumers']
      .map((key) => ({ key, text: clean(review[key]) }))
      .filter((e) => e.text),
  }
}

export function reviewHandoff(report) {
  if (!report?.current) return
  return {
    verdict: report.verdict,
    findings: report.findings.map(({ severity, title, location, problem, fix }) => ({
      severity,
      title,
      location,
      problem,
      fix,
    })),
    checks: report.checks,
    unverified: report.limits,
  }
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

function refs(repo, comparison) {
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
  const pr = read(target)
  const [head, base] = tips(repo, c)
  if (
    pr.url !== c.url ||
    pr.id !== c.prId ||
    pr.state !== 'OPEN' ||
    pr.source !== c.source ||
    pr.destination !== c.destination ||
    head !== detail.head ||
    base !== c.destinationHead ||
    digest(pr.diff) !== c.sha256
  )
    throw Error('The PR changed or closed. Run a fresh review before posting.')
  // Reserve before sending. A lost write response must never cause an automatic duplicate.
  try {
    writeFileSync(path, JSON.stringify({ pending: true }), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (e.code === 'EEXIST') return existing()
    throw e
  }
  try {
    const receipt = send(target, finding.body, finding.anchor, c.sha256)
    if (receipt?.rejected) {
      unlinkSync(path)
      throw Error('Bitbucket rejected the comment. Verify write access and the selected line.')
    }
    if (!Number.isSafeInteger(receipt?.commentId) || receipt.commentId <= 0)
      throw Error('Comment not confirmed.')
    const record = { commentId: receipt.commentId, at: Date.now() }
    save(path, record)
    return record
  } catch (e) {
    if (existsSync(path)) throw Error('No confirmation from Bitbucket. Check the PR before posting again.')
    throw e
  }
}
