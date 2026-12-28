import { Fragment } from 'react'
import { Repeat2 } from 'lucide-react'
import {
  analyzeCycles,
  seconds,
  tokenCounts,
  type MetricTask,
  type MetricRun,
} from '../../../packages/contracts/metrics'
import { Modal, pretty, Stamp, roleName, Button } from './ui'

const fields = [
  ['inputs', 'Input'],
  ['outputs', 'Output'],
  ['reasoning', 'Reasoning'],
  ['cache', 'Cache reads'],
  ['cacheWrites', 'Cache writes'],
  ['tokens', 'Input + output'],
] as const
type Usage = ReturnType<typeof tokenCounts>
const format = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US'))
export const tokenHeaders = fields.map(([key, name]) => <th key={key}>{name}</th>)
export function TokenCells({ usage, count }: { usage: Usage; count: number }) {
  return (
    <>
      {fields.map(([key]) => (
        <td key={key} title={usage[key].count + ' of ' + count + ' measured'}>
          {format(usage[key].sum)}
          {usage[key].count > 0 && usage[key].count < count ? ' *' : ''}
        </td>
      ))}
    </>
  )
}
export function TokenSummary({ usage, count }: { usage: Usage; count: number }) {
  return (
    <div className="token-summary">
      {fields.map(([key, name]) => (
        <div key={key}>
          {name}
          <b>{format(usage[key].sum)}</b>
          {usage[key].count < count && (
            <small>
              {usage[key].count} / {count} measured
            </small>
          )}
        </div>
      ))}
    </div>
  )
}

export function LoopWatch({ tasks, inspect }: { tasks: MetricTask[]; inspect: (id: string) => void }) {
  const suspects = tasks
    .map((task) => ({ task, ...analyzeCycles(task) }))
    .filter((c) => c.signals.length)
    .sort((a, b) => b.cycles.length - a.cycles.length)
  if (!suspects.length) return null
  return (
    <div className="loop-watch">
      <h3>
        <Repeat2 size={16} /> Possible loops · {suspects.length}
      </h3>
      {suspects.map(({ task, cycles, signals }) => (
        <button key={task.uid} onClick={() => inspect(task.key)}>
          <span>
            {task.project} · {task.pr ? 'PR #' + task.pr : task.key.split('~')[1]} · {signals.join(' · ')}
          </span>
          <span>
            {format(tokenCounts(cycles.flatMap((c) => c.runs).filter((r) => r.end != null)).tokens.sum)}{' '}
            tokens · Inspect cycles ↗
          </span>
        </button>
      ))}
      <small>
        Whole tasks with 3+ cycles, repeated checked candidates or 2+ consecutive retries. Inspect the
        handoffs before concluding work was wasted.
      </small>
    </div>
  )
}

function actor(r: MetricRun) {
  if (r.legacy) return r.role === 'qa' ? 'QA' : pretty(r.role)
  return r.role === 'reviewer' ? 'Amelia · Review' : roleName(r.role)
}
function elapsed(runs: MetricRun[]) {
  const timed = runs.map(seconds).filter((n): n is number => n != null)
  if (!timed.length) return '—'
  const s = timed.reduce((sum, n) => sum + n, 0)
  if (s < 60) return s + 's'
  return s >= 3600
    ? Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm'
    : Math.floor(s / 60) + 'm ' + (s % 60) + 's'
}
export function UsageDialog({
  task,
  run,
  close,
  open,
}: {
  task: MetricTask
  run?: MetricRun
  close: () => void
  open: (id: string) => void
}) {
  const { cycles, retries, signals } = analyzeCycles(task)
  const ended = task.runs.filter((r) => r.end != null)
  const later = cycles
    .slice(1)
    .flatMap((c) => c.runs)
    .filter((r) => r.end != null)
  const rows = run ? [run] : ended
  const name = task.project + ' · ' + (task.pr ? 'PR #' + task.pr : task.key.split('~')[1])
  const count = (n: number, noun: string, plural = noun + 's') => n + ' ' + (n === 1 ? noun : plural)
  return (
    <Modal title={run ? 'Run tokens · ' + actor(run) : 'Task cycles · ' + name} close={close}>
      <div className="usage-dialog">
        {run ? (
          <p>
            {name} · <Stamp at={run.start} /> · {run.end == null ? 'Live counters' : elapsed([run])}
          </p>
        ) : (
          <>
            <p>
              Whole task · {count(cycles.length, 'cycle')} ·{' '}
              {task.corrections != null ? count(task.corrections, 'recorded correction') + ' · ' : ''}
              {count(retries.size, 'retry', 'retries')} · {count(ended.length, 'ended run')}
            </p>
            {signals.length > 0 && <p className="metric-warning">Possible loop · {signals.join(' · ')}</p>}
          </>
        )}
        <TokenSummary usage={tokenCounts(rows)} count={rows.length} />
        {!run && (
          <>
            {later.length > 0 && (
              <p>
                After cycle 1 · <b>{format(tokenCounts(later).tokens.sum)} tokens</b> · {elapsed(later)} agent
                time
              </p>
            )}
            <p>
              Cycle 1 starts with intake. A return to development after QA or review on the same card starts
              the next cycle. A retry stays in its cycle. Totals cover ended runs across all agents.
            </p>
            <div className="metric-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Cycle / agent</th>
                    <th>Time</th>
                    {tokenHeaders}
                  </tr>
                </thead>
                <tbody>
                  {cycles.map(({ reason, runs, unchanged }, i) => {
                    const finished = runs.filter((r) => r.end != null)
                    return (
                      <Fragment key={i}>
                        <tr className="cycle-header">
                          <td>
                            Cycle {i + 1}
                            <small>{reason}</small>
                            {unchanged && (
                              <small className="metric-warning">Repeated checked candidate</small>
                            )}
                          </td>
                          <td>{elapsed(finished)}</td>
                          <TokenCells usage={tokenCounts(finished)} count={finished.length} />
                        </tr>
                        {runs.map((r) => (
                          <tr key={r.uid}>
                            <td>
                              {actor(r)}
                              {retries.has(r.uid) ? ' · Retry' : ''}
                              <small>
                                {pretty((r.verdict || r.outcome).replaceAll('_', ' '))}
                                {r.candidate ? ' · Candidate ' + r.candidate : ''}
                              </small>
                            </td>
                            <td>{r.end == null ? 'Live' : elapsed([r])}</td>
                            <TokenCells usage={tokenCounts([r])} count={1} />
                          </tr>
                        ))}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p>
              Candidate numbers identify the last snapshot checked in each run. Open the assignment for review
              comments and handoff reasons.
            </p>
          </>
        )}
        <p>
          Reasoning and cache counters are separate. A dash means unavailable. An asterisk marks partial
          coverage.
        </p>
        <Button
          className="mt-3"
          variant="secondary"
          onClick={() => {
            close()
            open(task.key)
          }}
        >
          Open assignment
        </Button>
      </div>
    </Modal>
  )
}
