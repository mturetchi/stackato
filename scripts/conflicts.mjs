import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { git } from './core.mjs'
import { reviewRemote } from './review.mjs'

const command = (cwd, args, env = {}) =>
  spawnSync(
    'git',
    [
      '--no-replace-objects',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'rerere.enabled=false',
      '-c',
      'merge.autoStash=false',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 75000,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...env },
    },
  )

function revisions(binding) {
  const commits = [binding.head, binding.destinationHead]
  if (!commits.every((sha) => /^[0-9a-f]{40}$/.test(sha))) throw Error('Invalid PR merge revisions.')
  return commits
}

// Never update refs, the index or FETCH_HEAD in the registered checkout.
export function fetchMergeTips(dir, repo, binding, env = {}) {
  const missing = revisions(binding).filter(
    (sha) => command(dir, ['cat-file', '-e', sha + '^{commit}'], env).status !== 0,
  )
  if (
    missing.length &&
    command(
      dir,
      [
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        '--refmap=',
        reviewRemote(repo),
        ...missing,
      ],
      env,
    ).status !== 0
  )
    throw Error('Cannot fetch the pinned PR commits. Check Git read access and refresh the PR.')
}
function paths(output) {
  return output.split('\0').filter(Boolean).sort()
}
function mergeTree(dir, binding, env = {}) {
  const result = command(
    dir,
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ...revisions(binding)],
    env,
  )
  if (result.status === 0)
    throw Error('No merge conflicts found between the current PR branches. No changes were made.')
  const [tree, ...files] = (result.stdout || '').split('\0')
  const conflicts = files.filter(Boolean).sort()
  if (result.status !== 1 || !tree?.match(/^[0-9a-f]{40}$/) || !conflicts.length)
    throw Error('Cannot compute merge conflicts. Check the PR history and Git version.')
  return { tree, conflicts }
}

export function previewConflicts(repo, binding) {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-merge-'))
  try {
    git(dir, 'init', '--bare', '--quiet', '--template=')
    const env = {
      GIT_ALTERNATE_OBJECT_DIRECTORIES: git(
        repo,
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'objects',
      ),
    }
    fetchMergeTips(dir, repo, binding, env)
    return mergeTree(dir, binding, env).conflicts
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function beginMerge(info) {
  const dir = info.workspace
  const fix = info.remediation
  const result = mergeTree(dir, fix)
  const merge = command(dir, [
    'merge',
    '--no-commit',
    '--no-ff',
    '--no-edit',
    '-s',
    'ort',
    fix.destinationHead,
  ])
  if (merge.status !== 1 || JSON.stringify(result.conflicts) !== JSON.stringify(fix.conflicts))
    throw Error('Git could not reproduce the confirmed conflict set. Refresh the PR and try again.')
  verifyPendingMerge(info)
  git(dir, 'update-ref', 'refs/stackato/merge-preview', result.tree)
  info.mergeTree = result.tree
}

export function verifyPendingMerge(info) {
  const dir = info.workspace
  const fix = info.remediation
  const unmerged = command(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])
  const expected = JSON.stringify(fix.conflicts)
  if (
    git(dir, 'rev-parse', 'HEAD') !== fix.head ||
    !existsSync(join(dir, '.git/MERGE_HEAD')) ||
    git(dir, 'rev-parse', 'MERGE_HEAD') !== fix.destinationHead ||
    unmerged.status !== 0 ||
    JSON.stringify(paths(unmerged.stdout)) !== expected
  )
    throw Error(
      'The pending merge no longer matches the confirmed branches and conflicts. Select the PR again.',
    )
}

// The first new commit must merge exactly the two reviewed tips, in that order.
// Allow later linear corrections, but never edits outside the conflict set.
export function verifyMerge(info) {
  const fix = info.remediation
  if (!fix?.merge) return
  const dir = info.workspace
  if (
    !info.mergeTree ||
    existsSync(join(dir, '.git/MERGE_HEAD')) ||
    git(dir, 'ls-files', '-u') ||
    git(dir, 'status', '--porcelain', '--untracked-files=all')
  )
    throw Error('Finish the merge, resolve every conflict and commit a clean candidate before review.')
  const history = git(
    dir,
    '--no-replace-objects',
    'rev-list',
    '--first-parent',
    '--reverse',
    '--parents',
    fix.head + '..HEAD',
  ).split('\n')
  const [, first, second, ...others] = history[0].split(' ')
  if (
    first !== fix.head ||
    second !== fix.destinationHead ||
    others.length ||
    history.slice(1).some((line) => line.split(' ').length !== 2)
  )
    throw Error(
      'Expected a merge commit on the original PR source with the confirmed destination as second parent.',
    )
  const allowed = new Set(fix.conflicts)
  for (const line of history) {
    const [sha] = line.split(' ')
    const changed = command(dir, [
      'diff',
      '--no-ext-diff',
      '--no-renames',
      '--name-only',
      '-z',
      info.mergeTree,
      sha,
      '--',
    ])
    if (changed.status !== 0 || paths(changed.stdout).some((path) => !allowed.has(path)))
      throw Error('Resolution changes must be limited to the confirmed conflict paths.')
    const markers = command(dir, [
      '-c',
      'core.whitespace=-trailing-space,-space-before-tab',
      'diff',
      '--check',
      fix.head,
      sha,
      '--',
    ])
    if (markers.status !== 0)
      throw Error('Git detected conflict markers or an invalid merge diff. Inspect git diff --check.')
  }
}
