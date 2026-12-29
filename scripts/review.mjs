import { captureDiscussion } from '../packages/core/discussion.mjs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { git } from './core.mjs'
import { snapshot } from './snapshot.mjs'
import { readPullRequest, listPullRequests } from '../packages/hermes-client/atlassian.mjs'

export const hasPullRequest = (text) => /bitbucket\.org\/[^\s]*pull-requests\//i.test(text)
const normalized = (text) => (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const prName = /\b(?:pr|pull[ -]request)(?:-?ul)?\b/
export const chooseReviewTarget =
  'Choose a pull request or paste its Bitbucket link to review the latest revision.'
// These labels identify a different kind of object. Keep bare #numbers
// ambiguous so that "PR #40 and #41" still requires a single selection.
const relatedNumber =
  /\b(?:pipeline|build|job|run|issue|ticket|comment|finding|comentariul|observatia)(?:-?ul)?\s*#\s*\d+\b/g
const local = /\b(?:local(?:ly|e|a)?|working tree|worktree|uncommitted|staged|checkout)\b/
const findings = /\b(?:findings?|observations?|feedback|review comments?|observati\w*|constatari\w*)\b/

// A short report of completed fixes can be a follow-up without a review verb.
// Match the whole statement so questions, negation and quoted examples stay out.
export function reportsResolution(text) {
  const s = normalized(text)
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ')
  const english = s
    .replace(
      /^(?:(?:the )?(?:author|developer|user|dev)|they|i|we) (?:has |have )?(?:fixed|addressed|resolved) /,
      '',
    )
    .replace(/ (?:are|were|have been) (?:fixed|addressed|resolved)$/, '')
  if (english !== s)
    return /^(?:all (?:of )?)?(?:(?:the|your|my|these|those|previous|remaining|review|\d+) )*(?:observations?|findings?|comments?|feedback)$/.test(
      english,
    )
  const romanian = s
    .replace(
      /^(?:(?:autorul|developerul|dezvoltatorul|utilizatorul) )?(?:a|am|au) (?:rezolvat|corectat|remediat|reparat) /,
      '',
    )
    .replace(/ (?:sunt|au fost) (?:rezolvate|corectate|remediate|reparate)$/, '')
  return (
    romanian !== s &&
    /^(?:toate )?(?:observatiile|constatarile|comentariile)(?: tale| anterioare| din review)?$/.test(romanian)
  )
}

export function followsFindings(text) {
  const s = normalized(text)
  return (
    !local.test(s) &&
    ((findings.test(s) && /review|revizui|verific|check|retest/.test(s)) || reportsResolution(s))
  )
}

export function requiresComparison(text) {
  const s = normalized(text)
  return hasPullRequest(text) || (prName.test(s) && /review|revizui/.test(s)) || followsFindings(s)
}

export const reviewUrl = ({ workspaceId, repoId, prId }) =>
  `https://bitbucket.org/${workspaceId}/${repoId}/pull-requests/${prId}`

// Only inherit identity. Every launch must get the current comparison from MCP and Git.
export function resolveReview(repo, text, previous) {
  if (hasPullRequest(text)) return text
  const s = normalized(text)
  const explicit = prName.test(s)
  // The review workflow inherits its conversation target regardless of phrasing.
  if (!explicit && (local.test(s) || (!previous.length && !followsFindings(s)))) return text
  const numbers = new Set(
    Array.from(s.matchAll(/\b(?:pr|pull[ -]request)(?:-?ul)?\s*#?\s*(\d+)\b/g), (m) => Number(m[1])),
  )
  const references = s.replace(relatedNumber, '')
  if (numbers.size > 1 || [...references.matchAll(/#\s*(\d+)\b/g)].some((m) => !numbers.has(Number(m[1]))))
    throw Error(chooseReviewTarget)
  let target
  if (numbers.size) {
    const [prId] = numbers
    if (!Number.isSafeInteger(prId) || prId < 1) throw Error(chooseReviewTarget)
    target = { ...bitbucketOrigin(repo), prId }
  } else {
    if (previous.length !== 1 || /\b(?:other|different|another pr|alt|altul)\b|\b[a-z]+-\d+\b/.test(s))
      throw Error(chooseReviewTarget)
    target = previous[0]
  }
  const resolved = text + '\n' + reviewUrl(target)
  if (resolved.length > 10000) throw Error('Shorten the request to fit the pull request link.')
  return resolved
}
export class ReviewError extends Error {
  name = 'ReviewError'
}

// Keep the registered checkout untouched. Bitbucket Cloud moved Git over SSH
// to ssh.bitbucket.org, while HTTPS links still use bitbucket.org.
export function reviewRemote(repo) {
  return git(repo, 'remote', 'get-url', 'origin')
    .replace(/^git@bitbucket\.org:/i, 'git@ssh.bitbucket.org:')
    .replace(/^ssh:\/\/git@bitbucket\.org(?=[:/])/i, 'ssh://git@ssh.bitbucket.org')
}

export function bitbucketOrigin(repo) {
  const origin = git(repo, 'remote', 'get-url', 'origin')
  const match = origin.match(
    /^(?:git@(?:ssh\.)?bitbucket\.org:|ssh:\/\/git@(?:ssh\.)?bitbucket\.org(?::(?:443|22))?\/|https:\/\/(?:[\w.-]+@)?bitbucket\.org\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
  )
  if (!match || match.slice(1).some((part) => part === '.' || part === '..'))
    throw Error('This project needs a Bitbucket Cloud origin to list pull requests.')
  return { workspaceId: match[1], repoId: match[2] }
}

export function openPullRequests(repo, page = 1, lookup = listPullRequests) {
  const origin = bitbucketOrigin(repo)
  const result = lookup({ ...origin, page })
  if (!Array.isArray(result?.values) || (result.page != null && result.page !== page))
    throw Error('Atlassian MCP returned an invalid pull request list.')
  const items = result.values
    .filter((pr) => pr?.state === 'OPEN' && Number.isSafeInteger(pr.id) && pr.id > 0)
    .map((pr) => {
      const text = (value) => (typeof value === 'string' ? value.trim() : '')
      const date = (value) => (Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined)
      return {
        id: pr.id,
        title: text(pr.title) || 'Untitled pull request',
        author: text(pr.author?.display_name),
        source: text(pr.source?.branch?.name),
        destination: text(pr.destination?.branch?.name),
        created: date(pr.created_on),
        updated: date(pr.updated_on),
        url: reviewUrl({ ...origin, prId: pr.id }),
      }
    })
  const length = result.pagelen > 0 ? result.pagelen : 25
  const more =
    result.values.length > 0 &&
    (Number.isInteger(result.size)
      ? page * length < result.size
      : !!result.next || result.values.length >= length)
  return { items, nextPage: more ? page + 1 : null }
}

export function targetFor(repo, text) {
  if (!hasPullRequest(text)) return
  const links = [
    ...text.matchAll(
      /https:\/\/bitbucket\.org\/([\w.-]+)\/([\w.-]+)\/pull-requests\/([1-9]\d*)(?=$|[\s/?#),.>])/gi,
    ),
  ]
  if (links.length !== 1 || text.match(/bitbucket\.org\/[^\s]*?pull-requests\//gi)?.length !== 1)
    throw Error('Supply one complete Bitbucket Cloud pull request URL.')
  const [, workspaceId, repoId, number] = links[0]
  const prId = Number(number)
  const project = bitbucketOrigin(repo)
  if (!Number.isSafeInteger(prId) || project.workspaceId !== workspaceId || project.repoId !== repoId)
    throw Error('The Bitbucket link must match the selected project’s origin.')
  return { workspaceId, repoId, prId }
}
function branch(repo, name) {
  if (typeof name !== 'string' || name.startsWith('-') || name.length > 255) throw Error('Invalid branch.')
  const ref = 'refs/heads/' + name
  git(repo, 'check-ref-format', ref)
  return ref
}
const hash = (data) => createHash('sha256').update(data).digest('hex')
// Leave headroom for JSON escaping and the MCP envelope in the 8 MiB transport.
const inlineLimit = 4 * 1024 * 1024

export function matchesRevisions(pr, target, head, base) {
  const repo = target.workspaceId + '/' + target.repoId
  const matches = (full, prefix) =>
    /^[0-9a-f]{40}$/.test(full) && /^[0-9a-f]{12,40}$/.test(prefix) && full.startsWith(prefix)
  return (
    pr.sourceRepo === repo && pr.destinationRepo === repo && matches(head, pr.head) && matches(base, pr.base)
  )
}

export function fileDigest(path) {
  const digest = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const block = Buffer.allocUnsafe(256 * 1024)
    let count
    while ((count = readSync(fd, block))) digest.update(block.subarray(0, count))
    return digest.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function fetchBranches(repo, remote, source, destination) {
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
      remote,
      source + ':refs/heads/candidate',
      destination + ':refs/heads/destination',
    ],
    { cwd: repo, timeout: 60000, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
  )
}

export function reviewSnapshot(
  id,
  repo,
  target,
  options,
  lookup = readPullRequest,
  fetchRefs = fetchBranches,
  storage,
) {
  const url = reviewUrl(target)
  function read(metadataOnly, withDiscussion = false) {
    let pr
    try {
      pr = lookup(target, metadataOnly, withDiscussion)
    } catch (e) {
      throw new ReviewError(e.message)
    }
    if (pr.url !== url || pr.id !== target.prId || pr.state !== 'OPEN')
      throw new ReviewError('Atlassian MCP did not return an open matching PR. Check the link and access.')
    if (
      [pr.sourceRepo, pr.destinationRepo].some(
        (name) => name && name !== target.workspaceId + '/' + target.repoId,
      )
    )
      throw new ReviewError(
        'This PR uses a different source or destination repository. Fork reviews are unavailable.',
      )
    return pr
  }
  const pr = read(true)
  const temp = mkdtempSync(join(tmpdir(), 'stackato-review-'))
  let info
  try {
    // Read both named refs into a private object database. No writes to the registered checkout.
    git(temp, 'init', '--bare', '--quiet', '--template=')
    // Reuse objects only in the disposable fetch repository. The exported
    // snapshot gets its own index and never inherits the local object store.
    const objects = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
    if (!/[\r\n]/.test(objects)) writeFileSync(join(temp, 'objects/info/alternates'), objects + '\n')
    const source = branch(repo, pr.source)
    const destination = branch(repo, pr.destination)
    try {
      fetchRefs(temp, reviewRemote(repo), source, destination)
    } catch (error) {
      const message = String(error.stderr || '')
      if (error.code === 'ETIMEDOUT')
        throw new ReviewError('Git timed out fetching the PR branches. Retry the review.')
      if (/couldn.t find remote ref/i.test(message))
        throw new ReviewError(
          'Git could not find a PR branch. Refresh the pull request and check for a fork or deleted branch.',
        )
      if (/permission denied|publickey|host key verification/i.test(message))
        throw new ReviewError(
          'Git SSH authentication failed. Check your SSH key and Bitbucket host configuration.',
        )
      throw new ReviewError(
        'Atlassian returned the PR, but Git could not fetch its branches. Check Git read access and your network connection.',
      )
    }
    const head = git(temp, 'rev-parse', 'refs/heads/candidate')
    const destinationHead = git(temp, 'rev-parse', 'refs/heads/destination')
    const base = git(temp, 'merge-base', destinationHead, head)
    if ((pr.head && !head.startsWith(pr.head)) || (pr.base && !destinationHead.startsWith(pr.base)))
      throw new ReviewError('The PR changed during lookup. Retry to load its latest revision.')
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
    ]
    const path = join(temp, 'comparison.patch')
    execFileSync('git', [...args, '--no-renames', '--full-index', '--output=' + path, base, head, '--'], {
      cwd: temp,
      timeout: 30000,
      stdio: 'pipe',
    })
    const bytes = statSync(path).size
    if (!bytes) throw new ReviewError('There are no changes between the merge base and PR head.')
    const large = bytes > inlineLimit
    if (large && !matchesRevisions(pr, target, head, destinationHead))
      throw new ReviewError('Large PR requires both repository names and commit IDs from Atlassian MCP.')
    const confirmed = read(large, true)
    if (
      confirmed.source !== pr.source ||
      confirmed.destination !== pr.destination ||
      (confirmed.head && !head.startsWith(confirmed.head)) ||
      (confirmed.base && !destinationHead.startsWith(confirmed.base)) ||
      (large && !matchesRevisions(confirmed, target, head, destinationHead))
    )
      throw new ReviewError('The PR changed during lookup. Retry to load its latest revision.')
    let sha256
    if (large) {
      sha256 = fileDigest(path)
    } else {
      // Preserve exact MCP patch verification for inline diffs, including Git's abbreviated blob IDs.
      if (!confirmed.diff?.trim()) throw new ReviewError('Atlassian MCP returned an empty PR diff.')
      const diff = (width) =>
        execFileSync('git', [...args, '--abbrev=' + width, base, head, '--'], {
          cwd: temp,
          maxBuffer: 8 * 1024 * 1024,
        })
      const remotePatch = Buffer.from(confirmed.diff)
      const width = /^index ([0-9a-f]{7,12})\.\.[0-9a-f]+(?: |$)/m.exec(confirmed.diff)?.[1].length ?? 7
      let patch = diff(width)
      if (width !== 7 && !patch.equals(remotePatch)) patch = diff(7)
      if (!patch.equals(remotePatch))
        throw new ReviewError(
          'The Git comparison differs from the Atlassian MCP diff. Check for moved branches, forks or truncated results and retry.',
        )
      sha256 = hash(patch)
    }
    git(temp, 'symbolic-ref', 'HEAD', 'refs/heads/candidate')
    info = snapshot(id, temp, { base, nuget: options.nuget }, storage)
    const expected = git(temp, 'diff', '--no-renames', '--name-only', '-z', base, head, '--')
      .split('\0')
      .filter(Boolean)
      .sort()
    // An exported addition is tracked at the PR head but absent from the base
    // index. Make ignored additions visible to ordinary git diff in this copy.
    const paths = new Set(expected)
    const ignored = git(info.workspace, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z')
      .split('\0')
      .filter((file) => paths.has(file))
    if (ignored.length)
      execFileSync(
        'git',
        [
          '--literal-pathspecs',
          '-c',
          'core.hooksPath=/dev/null',
          'add',
          '-N',
          '-f',
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        {
          cwd: info.workspace,
          input: ignored.join('\0') + '\0',
          stdio: 'pipe',
        },
      )
    const actual = [
      git(info.workspace, 'diff', '--no-renames', '--name-only', '-z', '--'),
      git(info.workspace, 'ls-files', '--others', '--exclude-standard', '-z'),
    ]
      .flatMap((s) => s.split('\0'))
      .filter(Boolean)
      .sort()
    const visible = new Set(actual)
    const missing = expected.filter((file) => !visible.has(file))
    const extra = actual.filter((file) => !paths.has(file))
    // Allow a scoped read-only report only for deliberately withheld dotenv files.
    // Missing code, export-ignore, unexpected paths and empty exports still fail closed.
    if (
      extra.length ||
      (info.reviewRootEnv && missing.includes('.env')) ||
      missing.some((file) => !/(^|\/)\.env$/i.test(file))
    )
      throw new ReviewError(
        `PR snapshot mismatch. ${missing.length} missing and ${extra.length} unexpected paths out of ${expected.length}. Check protected files and Git export rules.`,
      )
    if (!actual.length) throw new ReviewError('No reviewable changes remain after excluding protected files.')
    // Only provide PR text as untrusted context. Never interpolate it into commands or instructions.
    return {
      ...info,
      reviewContext: { title: pr.title, description: pr.description },
      comparison: {
        ...target,
        url,
        source: pr.source,
        destination: pr.destination,
        destinationHead,
        discussion: captureDiscussion(info.workspace, confirmed.comments),
        sha256,
        verification: large ? 'mcp-revisions' : 'mcp-diff',
        bytes: large ? bytes : Buffer.byteLength(confirmed.diff),
        files: expected.length,
        ...(missing.length ? { excluded: missing } : {}),
      },
    }
  } catch (e) {
    if (info) rmSync(dirname(info.workspace), { recursive: true, force: true })
    if (e instanceof ReviewError) throw e
    throw new ReviewError(
      'Cannot prepare the PR snapshot. Check Git read access and the source and destination branches.',
    )
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
