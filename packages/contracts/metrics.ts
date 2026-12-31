export type Rating = 'correct' | 'partial' | 'incorrect'
type Result = { uid: string; start: number; end: number | null; rating?: Rating }
export type MetricRun = Result & {
  role: string
  card: number
  authorized?: boolean
  consultation?: boolean
  candidate?: number
  legacy: boolean
  outcome: string
  checks?: { attempts: number; passed: number; zero: number }
  verdict?: string
  findings?: number
  tokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheRead?: number
  cacheWrite?: number
  reasoningTokens?: number
  tools?: number
  calls?: number
  compactions?: number
}
export type MetricTask = Result & {
  key: string
  project: string
  pr?: number
  workflow: string
  write: boolean
  status: string
  memory?: {
   calls: {role:string;matched:number;selected:number;stale:number;ms:number;tokens:number;cited:number;mismatches:number;repeat:boolean;rated:number;relevant:number}[]
   input?:number;output?:number;duplicates:number;reopened:number
  }
  approved: boolean
  delivered: boolean
  corrections?: number
  runs: MetricRun[]
}
export type MetricSnapshot = {
  at: number
  tasks: MetricTask[]
  warnings: { project: string; board?: boolean; skipped: number; logs?: boolean; state?: boolean }[]
}
export type Scope = { project: string; role: string; workflow: string; version: string; days: number }
export const defaultScope: Scope = { project: '', role: '', workflow: '', version: '', days: 7 }

export function dayStart(at: number, shift = 0) {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + shift)
  return d.getTime()
}

// Cohorts use task creation. Keep all attempts of each selected task together,
// including retries across midnight. Agent filters only narrow run attribution.
export function scoped(snapshot: MetricSnapshot, scope: Scope) {
  const since = scope.days ? dayStart(snapshot.at, 1 - scope.days) : 0
  return snapshot.tasks.flatMap((task) => {
    if (
      task.start < since ||
      task.start > snapshot.at ||
      (scope.project && scope.project !== task.project) ||
      (scope.workflow && scope.workflow !== task.workflow)
    )
      return []
    const runs = task.runs.filter(
      (r) =>
        (!scope.role ||
          r.role === scope.role ||
          (scope.role === 'amelia' && ['developer', 'reviewer'].includes(r.role))) &&
        (!scope.version || (r.legacy ? 'legacy' : 'bmad') === scope.version),
    )
    if (!runs.length && (scope.role || scope.version)) return []
    return [{ ...task, runs }]
  })
}

export function percentile(samples: number[], fraction: number) {
  if (!samples.length) return null
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.ceil(samples.length * fraction) - 1]
}
export function seconds(r: Result) {
  return r.end != null && r.end >= r.start ? (r.end - r.start) / 1000 : null
}
export function ratings(items: Result[]) {
  const rated = items.filter((r) => r.rating)
  return {
    count: rated.length,
    correct: rated.filter((r) => r.rating === 'correct').length,
    partial: rated.filter((r) => r.rating === 'partial').length,
    incorrect: rated.filter((r) => r.rating === 'incorrect').length,
  }
}
function measured(values: (number | undefined)[]) {
  const known = values.filter((v): v is number => v != null && Number.isFinite(v) && v >= 0)
  return { count: known.length, sum: known.length ? known.reduce((a, b) => a + b, 0) : null }
}
export function tokenCounts(runs: MetricRun[]) {
  return {
    tokens: measured(runs.map((r) => r.tokens)),
    inputs: measured(runs.map((r) => r.inputTokens)),
    outputs: measured(runs.map((r) => r.outputTokens)),
    cache: measured(runs.map((r) => r.cacheRead)),
    cacheWrites: measured(runs.map((r) => r.cacheWrite)),
    reasoning: measured(runs.map((r) => r.reasoningTokens)),
  }
}
export function summarizeMetrics(tasks: MetricTask[]) {
  const all = tasks.flatMap((t) => t.runs)
  const ended = all.filter((r) => r.end != null)
  const times = ended.map(seconds).filter((s): s is number => s != null)
  const checks = ended.flatMap((r) => (r.checks ? [r.checks] : []))
  const done = tasks.filter((t) => t.status === 'done')
  const taskUsage = done
    .filter((t) => t.runs.length && t.runs.every((r) => r.end != null && r.tokens != null))
    .map((t) => t.runs.reduce((sum, r) => sum + (r.tokens ?? 0), 0))
  const implemented = tasks.filter((t) => t.write && t.approved && t.corrections != null)
  const approved = implemented.filter((t) => t.corrections === 0)
  const count = (outcome: string) => ended.filter((r) => r.outcome === outcome).length
  const blocked = count('blocked')
  const stopped = count('stopped')
  const handoffs = count('review_requested') + count('changes_requested')
  const completed = count('completed')
  return {
    medianTaskTokens: percentile(taskUsage, 0.5),
    measuredTasks: taskUsage.length,
    blockedTokens: measured(ended.filter((r) => r.outcome === 'blocked').map((r) => r.tokens)),
    tasks: tasks.length,
    done: done.length,
    active: tasks.filter((t) => t.status === 'running').length,
    waiting: tasks.filter((t) => t.status === 'blocked').length,
    queued: tasks.filter((t) => t.status === 'queued').length,
    taskSeconds: percentile(
      done.map(seconds).filter((s): s is number => s != null),
      0.5,
    ),
    taskRatings: ratings(done),
    runRatings: ratings(ended),
    runs: ended.length,
    live: all.length - ended.length,
    blocked,
    stopped,
    completed,
    handoffs,
    other: ended.length - completed - blocked - stopped - handoffs,
    median: percentile(times, 0.5),
    p95: percentile(times, 0.95),
    timed: times.length,
    seconds: measured(times).sum,
    ...tokenCounts(ended),
    tools: measured(ended.map((r) => r.tools)),
    calls: measured(ended.map((r) => r.calls)),
    compactions: measured(ended.map((r) => r.compactions)),
    checks: checks.reduce((n, c) => n + c.attempts, 0),
    passed: checks.reduce((n, c) => n + c.passed, 0),
    zero: checks.reduce((n, c) => n + c.zero, 0),
    reviews: ended.filter((r) => r.verdict).length,
    changes: ended.filter((r) => r.verdict === 'changes-required').length,
    findings: measured(ended.map((r) => r.findings)).sum,
    approvals: implemented.length,
    firstPass: approved.length,
    corrections: measured(tasks.filter((t) => t.write).map((t) => t.corrections)).sum,
    delivered: tasks.filter((t) => t.delivered).length,
  }
}

export type Cycle = { runs: MetricRun[]; reason: string; unchanged?: boolean }

// Always compute from the full task, before filtering contributors. One card
// can change owners many times, while intake and reporting use distinct cards.
export function analyzeCycles(task: MetricTask) {
  const cycles: Cycle[] = []
  const cards = new Map<
    number,
    {
      last?: MetricRun
      developer?: MetricRun
      review?: MetricRun
      retries: number
    }
  >()
  const retries = new Set<string>()
  let repeatedRetry = false
  for (const run of task.runs) {
    if (!cycles.length) cycles.push({ runs: [], reason: 'Initial work' })
    const state = cards.get(run.card) ?? { retries: 0 }
    if (state.last?.role === run.role && !['completed', 'stopped'].includes(state.last.outcome)) {
      retries.add(run.uid)
      if (++state.retries >= 2) repeatedRetry = true
    } else state.retries = 0

    if (task.write && run.role === 'developer') {
      if (state.developer && state.review && !state.last?.consultation) {
        const reviewer = state.review.role === 'qa' ? 'QA' : 'Review'
        const reason = state.review.authorized
          ? 'User-authorized rework'
          : state.review.outcome === 'changes_requested'
            ? 'Changes requested'
            : reviewer +
              (state.last?.role === 'architect' || state.last?.role === 'analyst'
                ? ' escalation'
                : ' returned to development')
        cycles.push({ runs: [], reason })
      }
      state.developer = run
      state.review = undefined
    }
    if (state.developer && (run.role === 'qa' || run.role === 'reviewer')) state.review = run
    state.last = run
    cards.set(run.card, state)
    cycles[cycles.length - 1].runs.push(run)
  }
  const signals: string[] = []
  if (cycles.length >= 3) signals.push(cycles.length + ' cycles')
  if (repeatedRetry) signals.push('Two or more consecutive retries')
  const submitted = new Set<number>()
  for (const cycle of cycles) {
    const candidate = cycle.runs.findLast(
      (r) => r.role === 'developer' && r.outcome === 'review_requested',
    )?.candidate
    if (candidate == null) continue
    if (submitted.has(candidate)) cycle.unchanged = true
    submitted.add(candidate)
  }
  if (cycles.some((c) => c.unchanged)) signals.push('Repeated checked candidate')
  return { cycles, retries, signals }
}
