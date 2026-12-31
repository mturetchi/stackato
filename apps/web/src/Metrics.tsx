import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, CheckCheck, Clock3, Coins, ListChecks, RefreshCw, Star } from 'lucide-react'
import { api, Button, Glyph, pretty, profiles, roleName, Stamp, type Project } from './ui'
import {
  analyzeCycles,
  dayStart,
  defaultScope,
  scoped,
  seconds,
  summarizeMetrics,
  type MetricRun,
  type MetricSnapshot,
  type MetricTask,
  type Scope,
} from '../../../packages/contracts/metrics'
import { LoopWatch, TokenCells, tokenHeaders, TokenSummary, UsageDialog } from './MetricUsage'
import './metrics.css'

type Stats = ReturnType<typeof summarizeMetrics>
const number = (v?: number | null) => (v == null ? '—' : v.toLocaleString('en-US'))
const short = (v: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v)
const pct = (n: number, total: number) =>
  total ? ((100 * n) / total).toFixed(1).replace(/\.0$/, '') + '%' : '—'
function duration(s: number | null) {
  if (s == null) return '—'
  if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm'
  return s >= 60 ? Math.floor(s / 60) + 'm ' + Math.floor(s % 60) + 's' : s + 's'
}
const label = (role: string, version: string) =>
  version === 'legacy'
    ? role === 'qa'
      ? 'QA'
      : pretty(role)
    : role === 'reviewer'
      ? 'Amelia · Code Review'
      : role === 'developer'
        ? 'Amelia · Dev'
        : roleName(role)
const byDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

function Trend({ tasks, scope, at }: { tasks: MetricTask[]; scope: Scope; at: number }) {
  const [field, setField] = useState<'tokens' | 'runs' | 'seconds'>('tokens')
  const [hover, setHover] = useState<number | null>(null)
  const first = scope.days
    ? dayStart(at, 1 - scope.days)
    : Math.min(at, ...tasks.map((t) => dayStart(t.start)))
  const days = Math.round((dayStart(at) - first) / 86400000) + 1
  const step = Math.max(1, Math.ceil(days / 31))
  const buckets = Array.from({ length: Math.ceil(days / step) }, (_, i) => {
    const start = dayStart(first, i * step)
    const end = Math.min(dayStart(first, (i + 1) * step), dayStart(at, 1))
    const stats = summarizeMetrics(tasks.filter((t) => t.start >= start && t.start < end))
    const value = field === 'tokens' ? stats.tokens.sum : stats[field]
    return {
      label: byDate.format(start) + (step > 1 ? ' – ' + byDate.format(end - 1) : ''),
      value,
      runs: stats.runs,
    }
  })
  const peak = Math.max(...buckets.map((b) => b.value || 0))
  const format = (v: number | null) => (field === 'seconds' ? duration(v) : number(v))
  const focus = buckets[hover ?? -1] || buckets.find((b) => b.value === peak && b.runs)
  return (
    <section className="metric-panel">
      <div className="metric-heading">
        <h2>Activity</h2>
        <div className="metric-tabs">
          {(['tokens', 'runs', 'seconds'] as const).map((k) => (
            <button key={k} aria-pressed={k === field} onClick={() => setField(k)}>
              {k === 'seconds' ? 'Run time' : pretty(k)}
            </button>
          ))}
        </div>
      </div>
      <p className="metric-caption">
        {focus ? (
          <>
            {hover == null ? 'Peak · ' : ''}
            {focus.label} · <strong>{format(focus.value)}</strong> {field === 'seconds' ? '' : field}
          </>
        ) : (
          'No measured activity'
        )}
      </p>
      <div className="metric-bars" onMouseLeave={() => setHover(null)}>
        {buckets.map((b, i) => (
          <div
            key={i}
            tabIndex={0}
            role="img"
            aria-label={b.label + ' · ' + format(b.value) + ' ' + field}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            title={b.label + ' · ' + format(b.value) + ' ' + field}
            className={b === focus ? 'highlight' : ''}
          >
            <i style={{ height: peak && b.value ? Math.max(2, (b.value * 100) / peak) + '%' : 0 }} />
            <small>
              {i % Math.ceil(buckets.length / 7) === 0 ? byDate.format(dayStart(first, i * step)) : ''}
            </small>
          </div>
        ))}
      </div>
      <p className="metric-foot">
        Grouped by task start date · {step === 1 ? 'daily' : step + ' days per bar'}
      </p>
    </section>
  )
}

function Evidence({ stats: s }: { stats: Stats }) {
  return (
    <section className="metric-panel">
      <div className="metric-heading">
        <h2>Verification</h2>
        <CheckCheck size={18} className="text-accent" />
      </div>
      <div className="metric-pair">
        <span>Checks passed</span>
        <b>
          {s.passed} / {s.checks} · {pct(s.passed, s.checks)}
        </b>
      </div>
      <div className="metric-track">
        <i style={{ width: (s.checks ? (s.passed * 100) / s.checks : 0) + '%' }} />
      </div>
      <div className="metric-pair">
        <span>Zero-test attempts</span>
        <b>{s.zero}</b>
      </div>
      <div className="metric-pair">
        <span>Reviews requesting changes</span>
        <b>
          {s.changes} / {s.reviews}
        </b>
      </div>
      <div className="metric-pair">
        <span>Reported findings</span>
        <b>{number(s.findings)}</b>
      </div>
      <p className="metric-foot">Checks include retries. A review can succeed by finding defects.</p>
    </section>
  )
}

function Breakdown({
  tasks,
  scope,
  set,
  projects,
  roles,
}: {
  tasks: MetricTask[]
  scope: Scope
  set: (f: Partial<Scope>) => void
  projects: Project[]
  roles: string[]
}) {
  const [usage, showUsage] = useState(false)
  const [group, groupBy] = useState<'role' | 'project'>('role')
  const byAgent = group === 'role'
  const keys = byAgent
    ? scope.role === 'amelia'
      ? ['developer', 'reviewer']
      : roles
    : projects.map((p) => p.id)
  const rows = keys
    .filter((k) => !scope[group] || scope[group] === k || (byAgent && scope.role === 'amelia'))
    .map((key) => {
      const entries = byAgent
        ? tasks
            .map((t) => ({ ...t, runs: t.runs.filter((r) => r.role === key) }))
            .filter((t) => t.runs.length)
        : tasks.filter((t) => t.project === key)
      return { key, s: summarizeMetrics(entries) }
    })
    .sort((a, b) => (b.s.tokens.sum ?? -1) - (a.s.tokens.sum ?? -1))
  const total = rows.reduce((n, row) => n + (row.s.tokens.sum || 0), 0)
  return (
    <section className="metric-panel">
      <div className="metric-heading">
        <h2>Breakdown</h2>
        <div className="metric-tabs ml-auto">
          <button aria-pressed={!usage} onClick={() => showUsage(false)}>
            Performance
          </button>
          <button aria-pressed={usage} onClick={() => showUsage(true)}>
            Token types
          </button>
        </div>
        <div className="metric-tabs">
          <button aria-pressed={byAgent} onClick={() => groupBy('role')}>
            Agents
          </button>
          <button aria-pressed={!byAgent} onClick={() => groupBy('project')}>
            Projects
          </button>
        </div>
      </div>
      <div className="metric-scroll">
        <table>
          <thead>
            <tr>
              <th>{byAgent ? 'Agent / skill' : 'Project'}</th>
              <th>Runs</th>
              {usage ? (
                tokenHeaders
              ) : (
                <>
                  <th>Median</th>
                  <th>P95</th>
                  <th>Blocked</th>
                  <th>Correct / rated</th>
                  <th>Tokens</th>
                </>
              )}
              <th>Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, s }) => (
              <tr key={key}>
                <td>
                  <button onClick={() => set({ [group]: scope[group] === key ? '' : key })}>
                    <Glyph name={key} small />
                    {byAgent ? label(key, scope.version) : projects.find((p) => p.id === key)?.name}
                    <ArrowUpRight size={13} />
                  </button>
                </td>
                <td>{s.runs}</td>
                {usage ? (
                  <TokenCells usage={s} count={s.runs} />
                ) : (
                  <>
                    <td>{duration(s.median)}</td>
                    <td>{duration(s.p95)}</td>
                    <td className={s.blocked ? 'metric-warning' : ''}>{s.blocked}</td>
                    <td>{s.runRatings.count ? s.runRatings.correct + ' / ' + s.runRatings.count : '—'}</td>
                    <td title={s.tokens.count + ' of ' + s.runs + ' measured'}>{number(s.tokens.sum)}</td>
                  </>
                )}
                <td>
                  <div className="metric-share">
                    <div className="metric-track">
                      <i style={{ width: (total ? ((s.tokens.sum ?? 0) * 100) / total : 0) + '%' }} />
                    </div>
                    {s.tokens.sum == null ? '—' : pct(s.tokens.sum, total)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="metric-foot">
        Select a row to filter. Share uses measured input + output. * Partial coverage.{' '}
        {scope.version === '' && 'Historical roles are grouped by function with their BMAD successors.'}
      </p>
    </section>
  )
}

function Results({
  full,
  inspect,
  tasks,
  projects,
  open,
  runs,
  setRuns,
}: {
  full: Map<string, MetricTask>
  inspect: (key: string, run?: string) => void
  tasks: MetricTask[]
  projects: Project[]
  open: (id: string) => void
  runs: boolean
  setRuns: (v: boolean) => void
}) {
  const [limit, setLimit] = useState(10)
  const [sort, setSort] = useState('recent')
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: ({ uid, rating }: { uid: string; rating: string }) =>
      api('metrics/ratings', { uid, rating: rating || null }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['metrics'] }),
  })
  const entries = tasks
    .flatMap((task) => {
      const trace = analyzeCycles(full.get(task.key)!)
      const items: { task: MetricTask; run?: MetricRun }[] = runs
        ? task.runs.map((run) => ({ task, run }))
        : [{ task }]
      return items.map(({ task, run }) => ({
        task,
        run,
        item: run || task,
        cycle: run ? trace.cycles.findIndex((c) => c.runs.includes(run)) + 1 : trace.cycles.length,
        suspect: trace.signals.length > 0,
        retries: trace.retries.size,
        tokens: run ? (run.end != null ? run.tokens : null) : summarizeMetrics([task]).tokens.sum,
      }))
    })
    .sort((a, b) =>
      sort === 'cycles'
        ? b.cycle - a.cycle || b.retries - a.retries
        : sort === 'tokens'
          ? (b.tokens ?? -1) - (a.tokens ?? -1)
          : sort === 'duration'
            ? (seconds(b.item) ?? -1) - (seconds(a.item) ?? -1)
            : b.item.start - a.item.start,
    )
  return (
    <section className="metric-panel">
      <div className="metric-heading">
        <h2>Results & ratings</h2>
        <div className="metric-tabs">
          <button aria-pressed={!runs} onClick={() => setRuns(false)}>
            Tasks
          </button>
          <button aria-pressed={runs} onClick={() => setRuns(true)}>
            Agent runs
          </button>
        </div>
        <select aria-label="Sort results" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="recent">Most recent</option>
          <option value="tokens">Most tokens</option>
          <option value="duration">Longest first</option>
          <option value="cycles">Most cycles</option>
        </select>
      </div>
      <p className="metric-caption">
        Open the assignment to check the evidence. Rate whether{' '}
        {runs ? 'the agent fulfilled its role' : 'the final outcome met your request'}. Ratings stay local.
      </p>
      {save.isError && (
        <p role="alert" className="metric-warning">
          {save.error.message}
        </p>
      )}
      <div className="metric-scroll">
        <table>
          <thead>
            <tr>
              <th>{runs ? 'Agent / skill' : 'Workflow'}</th>
              <th>Project</th>
              <th>Outcome</th>
              <th>{runs ? 'Cycle' : 'Cycles'}</th>
              <th>Time</th>
              <th>Tokens</th>
              <th>Your rating</th>
            </tr>
          </thead>
          <tbody>
            {entries.slice(0, limit).map(({ task, run, item, tokens, cycle, suspect, retries }) => (
              <tr key={item.uid}>
                <td>
                  <button onClick={() => open(task.key)}>
                    {run ? label(run.role, run.legacy ? 'legacy' : 'bmad') : pretty(task.workflow)}{' '}
                    <ArrowUpRight size={14} />
                  </button>
                  <small>
                    <Stamp at={item.start} />
                  </small>
                </td>
                <td>
                  {projects.find((p) => p.id === task.project)?.name}
                  <small>{task.pr ? 'PR #' + task.pr : task.key.split('~')[1]}</small>
                </td>
                <td>
                  {pretty((run?.outcome || task.status).replaceAll('_', ' '))}
                  <small>
                    {run
                      ? run.legacy
                        ? 'Legacy'
                        : 'BMAD'
                      : task.corrections
                        ? task.corrections + (task.corrections === 1 ? ' correction' : ' corrections')
                        : ''}
                  </small>
                </td>
                <td>
                  <button
                    className={'usage-link' + (suspect ? ' metric-warning' : '')}
                    aria-label={'Inspect cycles for ' + task.key}
                    onClick={() => inspect(task.key)}
                  >
                    {cycle}
                    {!run && suspect ? ' · Check' : ''}
                  </button>
                  {!run && retries > 0 && (
                    <small>
                      {retries} {retries === 1 ? 'retry' : 'retries'}
                    </small>
                  )}
                </td>
                <td>{duration(seconds(item))}</td>
                <td>
                  <button
                    className="usage-link"
                    aria-label={'Inspect tokens for ' + item.uid}
                    onClick={() => inspect(task.key, run?.uid)}
                  >
                    {number(tokens)}
                  </button>
                </td>
                <td>
                  {(run ? run.end != null : task.status === 'done') ? (
                    <select
                      aria-label={'Rate ' + task.key + (run ? ' ' + run.role + ' ' + run.start : '')}
                      value={item.rating || ''}
                      disabled={save.isPending}
                      onChange={(e) => save.mutate({ uid: item.uid, rating: e.target.value })}
                    >
                      <option value="">Unrated</option>
                      <option value="correct">Correct</option>
                      <option value="partial">Partial</option>
                      <option value="incorrect">Incorrect</option>
                    </select>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {entries.length > limit && (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => setLimit(limit + 20)}>
          Show more · {entries.length - limit} remaining
        </Button>
      )}
    </section>
  )
}

export function Metrics({
  projects,
  open,
  scope,
  setScope,
}: {
  projects: Project[]
  open: (id: string) => void
  scope: Scope
  setScope: (s: Scope) => void
}) {
  const query = useQuery({
    queryKey: ['metrics'],
    queryFn: () => api<MetricSnapshot>('metrics'),
    refetchInterval: 60000,
    staleTime: 15000,
  })
  const results = useRef<HTMLDivElement>(null)
  const [detail, setDetail] = useState<{ key: string; run?: string }>()
  const inspect = (key: string, run?: string) => setDetail({ key, run })
  const [showRuns, setRuns] = useState(!!scope.role)
  const set = (f: Partial<Scope>) => {
    if (f.role !== undefined) setRuns(!!f.role)
    setScope({ ...scope, ...f })
  }
  const data = query.data
  if (!data)
    return (
      <div className="page">
        <h1>Metrics</h1>
        <p>{query.error?.message || 'Reading Hermes activity…'}</p>
        {query.isError && <Button onClick={() => query.refetch()}>Retry</Button>}
      </div>
    )
  const workflows = [...new Set(data.tasks.map((t) => t.workflow))].sort()
  const roles = [
    ...new Set([...Object.keys(profiles), ...data.tasks.flatMap((t) => t.runs.map((r) => r.role))]),
  ]
  const tasks = scoped(data, scope)
  const full = new Map(data.tasks.map((t) => [t.key, t]))
  const selectedTask = detail && full.get(detail.key)
  const selectedRun = selectedTask?.runs.find((r) => r.uid === detail?.run)
  const s = summarizeMetrics(tasks)
  const byAgent = !!scope.role
  const rating = byAgent ? s.runRatings : s.taskRatings
  const warnings = data.warnings.filter((w) => !scope.project || scope.project === w.project)
  return (
    <div className="metrics-page">
      <div className="metric-heading">
        <h1>Engineering metrics</h1>
        <div className="ml-auto flex items-center gap-2">
          <Stamp at={data.at} label="Updated" />
          <Button
            size="icon"
            variant="ghost"
            aria-label="Refresh metrics"
            disabled={query.isFetching}
            onClick={() => query.refetch()}
          >
            <RefreshCw size={15} className={query.isFetching ? 'spin' : ''} />
          </Button>
        </div>
      </div>
      <div className="metric-filters">
        <select
          aria-label="Metrics project"
          value={scope.project}
          onChange={(e) => set({ project: e.target.value })}
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label="Metrics agent" value={scope.role} onChange={(e) => set({ role: e.target.value })}>
          <option value="">All agents</option>
          <option value="amelia">
            {scope.version === 'legacy' ? 'Development + review' : 'Amelia · Dev + Review'}
          </option>
          {roles.map((r) => (
            <option key={r} value={r}>
              {label(r, scope.version)}
            </option>
          ))}
        </select>
        <select
          aria-label="Metrics workflow"
          value={scope.workflow}
          onChange={(e) => set({ workflow: e.target.value })}
        >
          <option value="">All workflows</option>
          {workflows.map((w) => (
            <option key={w} value={w}>
              {pretty(w)}
            </option>
          ))}
        </select>
        <select
          aria-label="Agent generation"
          value={scope.version}
          onChange={(e) => set({ version: e.target.value })}
        >
          <option value="">BMAD + legacy</option>
          <option value="bmad">BMAD only</option>
          <option value="legacy">Legacy only</option>
        </select>
        <div className="metric-tabs">
          {[7, 30, 90, 0].map((d) => (
            <button key={d} aria-pressed={scope.days === d} onClick={() => set({ days: d })}>
              {d ? d + 'd' : 'All time'}
            </button>
          ))}
        </div>
      </div>
      {query.error && (
        <p className="metric-warning" role="alert">
          Refresh failed. Showing the last available sample. {query.error.message}
        </p>
      )}
      {warnings.map((w) => (
        <p key={w.project} className="metric-warning">
          {w.project} · {w.board ? 'Board unavailable.' : ''}{' '}
          {w.skipped ? w.skipped + ' assignments unavailable.' : ''}{' '}
          {w.logs ? 'Check history incomplete.' : ''} {w.state ? 'Task records incomplete.' : ''}
        </p>
      ))}
      {(scope.role || scope.version) && (
        <p className="metric-caption">
          Task outcomes cover whole assignments involving this selection. Run statistics cover only matching
          agents.
        </p>
      )}
      {!tasks.length ? (
        <section className="metric-panel">
          <h2>No tasks in this selection</h2>
          <Button variant="secondary" className="mt-3" onClick={() => set({ ...defaultScope, days: 0 })}>
            Show all history
          </Button>
        </section>
      ) : (
        <>
          <div className="metric-grid">
            <div>
              <div>
                <ListChecks />
                Tasks completed
              </div>
              <strong>
                {s.done} <em>/ {s.tasks}</em>
              </strong>
              <small>
                {s.waiting} blocked · {s.active} running · {s.queued} queued
              </small>
            </div>
            <div>
              <div>
                <Clock3 />
                Median run
              </div>
              <strong>{duration(s.median)}</strong>
              <small>
                P95 {duration(s.p95)} · {s.timed} timed runs
              </small>
            </div>
            <div title={number(s.tokens.sum) + ' tokens'}>
              <div>
                <Coins />
                Tokens used
              </div>
              <strong>{s.tokens.sum == null ? '—' : short(s.tokens.sum)}</strong>
              <small>
                {s.tokens.count} of {s.runs} ended runs measured
              </small>
            </div>
            <button
              onClick={() => {
                setRuns(byAgent)
                results.current?.scrollIntoView({ block: 'start' })
              }}
            >
              <div>
                <Star />
                {byAgent ? 'Run' : 'Task'} correctness
              </div>
              <strong>{rating.count ? pct(rating.correct, rating.count) : 'Unrated'}</strong>
              <small>
                {rating.count
                  ? rating.correct +
                    ' correct · ' +
                    rating.partial +
                    ' partial · ' +
                    rating.incorrect +
                    ' incorrect'
                  : 'Rate results below'}{' '}
                ↘
              </small>
            </button>
          </div>
          <section className="metric-panel">
            <TokenSummary usage={s} count={s.runs} />
            <MemoryMetrics tasks={tasks} role={scope.role} />
            <p className="metric-foot">
              Reasoning, cache reads and cache writes are shown separately from input + output. Select a token
              count in Results for the full breakdown.
            </p>
            <LoopWatch tasks={tasks.map((t) => full.get(t.key)!)} inspect={inspect} />
          </section>
          {selectedTask && (!detail?.run || selectedRun) && (
            <UsageDialog
              task={selectedTask}
              run={selectedRun}
              open={open}
              close={() => setDetail(undefined)}
            />
          )}
          <div className="metric-split">
            <Trend tasks={tasks} scope={scope} at={data.at} />
            <Evidence stats={s} />
          </div>
          <Breakdown tasks={tasks} scope={scope} set={set} projects={projects} roles={roles} />
          <section className="metric-panel">
            <h2>Delivery & efficiency</h2>
            <div className="metric-facts">
              <div>
                Median task time<b>{duration(s.taskSeconds)}</b>
              </div>
              <div>
                First-pass approvals
                <b>
                  {s.firstPass} / {s.approvals}
                </b>
              </div>
              <div>
                Correction rounds<b>{number(s.corrections)}</b>
              </div>
              <div>
                Recorded pushes<b>{s.delivered}</b>
              </div>
              <div>
                Median tokens / done task<b>{number(s.medianTaskTokens)}</b>
              </div>
              <div>
                Tokens in blocked runs<b>{number(s.blockedTokens.sum)}</b>
              </div>
              <div>
                Tokens / measured run
                <b>{s.tokens.sum == null ? '—' : number(Math.round(s.tokens.sum / s.tokens.count))}</b>
              </div>
              <div>
                Block rate<b>{pct(s.blocked, s.runs)}</b>
              </div>
              <div>
                Agent time<b>{duration(s.seconds)}</b>
              </div>
              <div>
                Tool calls<b>{number(s.tools.sum)}</b>
              </div>
              <div>
                Model calls<b>{number(s.calls.sum)}</b>
              </div>
              <div>
                Compactions<b>{number(s.compactions.sum)}</b>
              </div>
            </div>
            <p className="metric-caption">
              {s.runs} ended runs · {s.completed} completed · {s.handoffs} handoffs · {s.blocked} blocked ·{' '}
              {s.stopped} stopped · {s.other} other
            </p>
            <details>
              <summary>Coverage & definitions</summary>
              <p>
                Task creation determines the period in local time. A task includes every card in its
                workspace. Agent time sums ended runs. Task time includes waiting. Median and P95 use nearest
                ranks across individual observations.
              </p>
              <p>
                First-pass approvals count approved implementations with zero correction rounds among recorded
                approvals with known rounds. Review verdicts and repeated findings are counted per run.
                Passing checks do not establish correctness.
              </p>
              <p>
                Correctness is your fully correct share of rated results. Partial and incorrect count against
                it. Task ratings and agent ratings are separate. {s.taskRatings.count} of {s.done} completed
                tasks and {s.runRatings.count} of {s.runs} ended runs rated.
              </p>
              <p>
                Median task tokens use {s.measuredTasks} completed tasks with full usage for the selected
                runs. Blocked usage covers {s.blockedTokens.count} of {s.blocked} blocked runs. Block rate
                counts blocked attempts even if later resumed.
              </p>
              <p>
                Missing values are excluded. Measured runs for tool calls {s.tools.count}, model calls{' '}
                {s.calls.count}, compactions {s.compactions.count}.
              </p>
              <p>
                Hermes Kanban assignments only. Conversations, pre-scheduling errors and synthetic benchmarks
                are outside this dashboard.
              </p>
            </details>
          </section>
          <div ref={results}>
            <Results
              full={full}
              inspect={inspect}
              key={scope.role}
              tasks={tasks}
              projects={projects}
              open={open}
              runs={showRuns}
              setRuns={setRuns}
            />
          </div>
        </>
      )}
    </div>
  )
}

function MemoryMetrics({ tasks, role }: { tasks: MetricTask[]; role: string }) {
  const selected = tasks.filter((t) => t.memory)
  const runs = selected
    .flatMap((t) => t.memory!.calls)
    .filter(
      (r) => !role || r.role === role || (role === 'amelia' && ['developer', 'reviewer'].includes(r.role)),
    )
  const calls = runs.length
  const picked = runs.reduce((n, v) => n + v.selected, 0)
  const times = runs.map((r) => r.ms).sort((a, b) => a - b)
  const jobs = selected.filter((t) => t.memory?.output != null && t.memory.input != null)
  const approvals = selected.filter((t) => t.write && t.end && t.approved)
  const measured = approvals.filter((t) => t.runs.length && t.runs.every((r) => r.tokens != null))
  const budget = measured.reduce((n, t) => n + t.runs.reduce((sum, r) => sum + r.tokens!, 0), 0)
  const metrics = [
    ['Recall requests', number(calls)],
    ['Lessons selected', number(picked)],
    [
      'Cited in checkpoints',
      pct(
        runs.reduce((n, v) => n + v.cited, 0),
        picked,
      ),
    ],
    ['Stale or unavailable', number(runs.reduce((n, v) => n + v.stale, 0))],
    ['Context tokens', number(runs.reduce((n, v) => n + v.tokens, 0))],
    ['P95 retrieval', calls ? number(times[Math.ceil(calls * 0.95) - 1]) + ' ms' : '—'],
    ['Repeated searches', number(runs.filter((r) => r.repeat).length)],
    [
      'Learning tokens',
      !role && jobs.length ? number(jobs.reduce((n, t) => n + t.memory!.input! + t.memory!.output!, 0)) : '—',
    ],
    ['Duplicate suggestions', !role ? number(selected.reduce((n, t) => n + t.memory!.duplicates, 0)) : '—'],
    ['Reopened findings', number(selected.reduce((n, t) => n + t.memory!.reopened, 0))],
    ['Correction rounds', number(selected.reduce((n, t) => n + (t.corrections || 0), 0))],
    [
      'First-pass approvals',
      pct(
        approvals.filter((t) => t.corrections === 0).length,
        selected.filter((t) => t.write && t.end).length,
      ),
    ],
    [
      'Precision on rated lessons',
      pct(
        runs.reduce((sum, r) => sum + r.relevant, 0),
        runs.reduce((sum, r) => sum + r.rated, 0),
      ),
    ],
    [
      'Run tokens per approved fix',
      !role && measured.length ? number(Math.round(budget / measured.length)) : '—',
    ],
    ['Blocked project mismatches', number(runs.reduce((sum, r) => sum + r.mismatches, 0))],
  ]
  return (
    <section className="box my-4">
      <h3>Memory effectiveness</h3>
      <p>
        {selected.length} new tasks · Repeated searches count identical terms by the same role in a task. Rate
        recalled lessons in Memory → Activity &amp; audit. Cost uses recorded run tokens for fully measured
        fixes.
      </p>
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
        {metrics.map(([name, value]) => (
          <div key={name}>
            <small>{name}</small>
            <strong className="block">{value}</strong>
          </div>
        ))}
      </div>
    </section>
  )
}
