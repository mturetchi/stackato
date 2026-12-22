import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { git } from './core.mjs'
import { snapshot } from './snapshot.mjs'
import { readPullRequest, listPullRequests } from '../packages/hermes-client/atlassian.mjs'

export const hasPullRequest = (text) => /bitbucket\.org\/[^\s]*pull-requests\//i.test(text)
const normalized = (text) => (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const prName = /\b(?:pr|pull[ -]request)(?:-?ul)?\b/
const repeat =
  /\b(?:again|re-?review|another review|once more|din nou|inca o data|mai (?:fa|verifica|revizuieste)|iar)\b/
const local = /\b(?:local(?:ly|e|a)?|working tree|worktree|uncommitted|staged)\b/

export function requiresComparison(text) {
  const s = normalized(text)
  return hasPullRequest(text) || (prName.test(s) && /review|revizui/.test(s))
}

export const reviewUrl = ({ workspaceId, repoId, prId }) =>
  `https://bitbucket.org/${workspaceId}/${repoId}/pull-requests/${prId}`

// Only inherit identity. Every launch must get the current comparison from MCP and Git.
export function resolveReview(repo, text, previous) {
  if (hasPullRequest(text)) return text
  const s = normalized(text)
  const explicit = prName.test(s)
  if (!explicit && (local.test(s) || !repeat.test(s) || !previous.length)) return text
  const numbers = new Set(
    Array.from(s.matchAll(/\b(?:pr|pull[ -]request)(?:-?ul)?\s*#?\s*(\d+)\b/g), (m) => Number(m[1])),
  )
  const select = 'Choose a pull request or paste its Bitbucket link to review the latest revision.'
  if (numbers.size > 1 || [...s.matchAll(/#(\d+)\b/g)].some((m) => !numbers.has(Number(m[1]))))
    throw Error(select)
  let target
  if (numbers.size) {
    const [prId] = numbers
    if (!Number.isSafeInteger(prId) || prId < 1) throw Error(select)
    target = { ...bitbucketOrigin(repo), prId }
  } else {
    if (previous.length !== 1 || /\b(?:other|different|another pr|alt|altul)\b|\b[a-z]+-\d+\b/.test(s))
      throw Error(select)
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
  let pr
  try {
    pr = lookup(target)
  } catch (e) {
    throw new ReviewError(e.message)
  }
  const url = reviewUrl(target)
  if (pr.url !== url || pr.id !== target.prId || pr.state !== 'OPEN' || !pr.diff?.trim())
    throw new ReviewError(
      'Atlassian MCP did not return an open matching PR with a complete diff. Check the link and access.',
    )
  const temp = mkdtempSync(join(tmpdir(), 'stackato-review-'))
  let info
  try {
    // Read both named refs into a private object database. No writes to the registered checkout.
    git(temp, 'init', '--bare', '--quiet', '--template=')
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
    // Bitbucket abbreviates blob IDs according to repository size. Reproduce
    // its Git format locally and still require an exact match of every byte.
    const diff = (width) =>
      execFileSync(
        'git',
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--abbrev=' + width,
          '--src-prefix=a/',
          '--dst-prefix=b/',
          base,
          head,
          '--',
        ],
        { cwd: temp, maxBuffer: 8 * 1024 * 1024 },
      )
    const remotePatch = Buffer.from(pr.diff)
    const width = /^index ([0-9a-f]{7,12})\.\.[0-9a-f]+(?: |$)/m.exec(pr.diff)?.[1].length ?? 7
    let patch = diff(width)
    if (width !== 7 && !patch.equals(remotePatch)) patch = diff(7)
    if (!patch.length || !patch.equals(remotePatch))
      throw new ReviewError(
        'The Git comparison differs from the Atlassian MCP diff. Check for moved branches, forks or truncated results and retry.',
      )
    git(temp, 'symbolic-ref', 'HEAD', 'refs/heads/candidate')
    info = snapshot(id, temp, { base, nuget: options.nuget }, storage)
    const expected = git(temp, 'diff', '--no-renames', '--name-only', '-z', base, head, '--')
      .split('\0')
      .filter(Boolean)
      .sort()
    const actual = [
      git(info.workspace, 'diff', '--no-renames', '--name-only', '-z', '--'),
      git(info.workspace, 'ls-files', '--others', '--exclude-standard', '-z'),
    ]
      .flatMap((s) => s.split('\0'))
      .filter(Boolean)
      .sort()
    if (!expected.length || JSON.stringify(expected) !== JSON.stringify(actual))
      throw new ReviewError(
        'The PR includes changes missing from the filtered workspace. A complete review is unavailable.',
      )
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
        sha256: hash(patch),
        files: expected.length,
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
