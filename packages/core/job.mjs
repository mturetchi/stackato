import { benchmarkPullRequest } from './benchmark-pr.mjs'
import { collectMetrics } from './metrics.mjs'
import { openPullRequests } from '../../scripts/review.mjs'
import { postFinding, commentStatus } from './reports.mjs'
import {
  agents,
  project,
  launch,
  resumeCard,
  stopCard,
  authorizeRework,
  mergeReview,
  publish,
  scorecard,
  details,
  diff,
  fixSource,
  reportedSource,
  conflictSource,
} from './workspace.mjs'
import { memory, onboard } from '../../scripts/memory.mjs'
import { git, readRegistry, changeProject } from '../../scripts/core.mjs'
process.umask(0o077)
process.once('message', ({ job, data }) => {
  try {
    const actions = {
      createProject: () => changeProject('create', data),
      restoreProject: () => changeProject('restore', data),
      agents: () => agents(data.sync === true),
      benchmarkPR: () => benchmarkPullRequest(data.id, project(data.id), data.prId),
      pullRequests: () => openPullRequests(project(data.id).repo, data.page),
      launch: () => launch(data),
      reportedSource: () => reportedSource(data),
      conflictSource: () => conflictSource(data),
      fixSource: () => fixSource(data),
      stop: () => stopCard(data),
      resume: () => resumeCard(data),
      mergeReview: () => mergeReview(data),
      rework: () => authorizeRework(data),
      publish: () => publish(data),
      metrics: () => collectMetrics(),
      quality: () => scorecard(data.id),
      details: () => details(data.key),
      comment: () => postFinding(details(data.key), data.finding),
      commentStatus: () => commentStatus(details(data.key)),
      diff: () => diff(data.key, data.file),
      memory: () => memory(data.action, data.id, data.entry),
      onboard: () => onboard(data.id, git(readRegistry()[data.id].repo, 'rev-parse', 'HEAD')),
    }
    process.send({ value: actions[job]() })
  } catch (e) {
    process.send({
      review: e.name === 'ReviewError',
      error: /^(Command failed|fatal:|ENOENT|EACCES|spawnSync)/.test(e.message)
        ? 'Local operation failed. Check the repository, gateway and permissions.'
        : e.message.slice(0, 250),
    })
  }
})
