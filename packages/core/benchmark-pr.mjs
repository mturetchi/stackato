import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../../scripts/core.mjs'
import { bitbucketOrigin, reviewSnapshot } from '../../scripts/review.mjs'

// Reuse Stackato's revision checks and export policy. Only the disposable index changes.
export function benchmarkPullRequest(id, project, prId, prepare = reviewSnapshot) {
  const target = { ...bitbucketOrigin(project.repo), prId }
  const temp = mkdtempSync(join(tmpdir(), 'stackato-benchmark-pr-'))
  try {
    const { workspace, baseline, head, comparison, reviewContext } = prepare(
      id,
      project.repo,
      target,
      {},
      undefined,
      undefined,
      temp,
    )
    if (comparison.excluded?.length)
      throw Error('Protected files are missing. This PR cannot be benchmarked in full.')
    const local = (...args) => git(workspace, ...args)
    const added = local('ls-files', '--others', '--exclude-standard', '-z')
    if (added) local('add', '--intent-to-add', '--all', '--', '.')
    const patch = local('diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--')
    if (
      !patch ||
      patch.includes('\uFFFD') ||
      /^Binary files .* differ$/m.test(patch) ||
      (patch.match(/^diff --git /gm) || []).length !== comparison.files
    )
      throw Error('A complete text diff is required. Check binary files and protected paths.')
    const discussion = comparison.discussion
    const comments = discussion?.count
      ? readFileSync(join(workspace, '.git/stackato-discussion.jsonl'), 'utf8')
      : discussion?.available
        ? 'No comments'
        : 'Discussion unavailable'
    const context = JSON.stringify({ brief: project.brief, reviewContext, comments })
    if (Buffer.byteLength(context) + Buffer.byteLength(patch) > 120000)
      throw Error('This PR exceeds the 120 KB benchmark input limit. Choose a smaller PR.')
    return {
      project: id,
      prId,
      branch: comparison.source,
      destination: comparison.destination,
      files: comparison.files,
      base: baseline,
      head,
      patch,
      context,
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
