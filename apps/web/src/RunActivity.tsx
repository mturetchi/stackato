import { useEffect, useState } from 'react'
import { Activity, Clock3, Layers, Wrench, Coins } from 'lucide-react'
import type { ModelRun, RunEvent } from '../../../packages/contracts/index'
import { Stamp, roleName, type Card } from './ui'

const numbers = new Intl.NumberFormat('en-US')
const amount = (n?: number) => (n == null ? '—' : numbers.format(n))
const count = (n: number | undefined, noun: string) => amount(n) + ' ' + noun + (n === 1 ? '' : 's')
const labels = {
  tool: 'Tool',
  progress: 'Update',
  checkpoint: 'Checkpoint',
  check: 'Verification',
  compaction: 'Context',
  blocked: 'Blocked',
}
function duration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's'
  return Math.floor(s / 3600) + 'h ' + (Math.floor(s / 60) % 60) + 'm ' + (s % 60) + 's'
}
function useClock(live: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [live])
  return now
}
function ago(now: number, at: number) {
  return duration((now - at) / 1000) + ' ago'
}
const eventText = (e: RunEvent) => e.text + (e.count ? ' × ' + e.count : '')
function Heartbeat({ at, now }: { at?: number; now: number }) {
  return (
    <span className="pulse-time" title={at ? new Date(at).toString() : undefined}>
      <Activity size={13} />
      {at ? 'Heartbeat ' + ago(now, at) : 'Awaiting first heartbeat'}
    </span>
  )
}
function Attempt({ run, live, compact = false }: { run: ModelRun; live: boolean; compact?: boolean }) {
  const now = useClock(live)
  const elapsed = live ? (now - Date.parse(run.at)) / 1000 : run.duration
  const events = run.events || []
  const latest = events.at(-1)
  const update = events.findLast((e) => ['progress', 'checkpoint', 'check'].includes(e.kind))
  const clock = elapsed == null ? '—' : duration(elapsed)
  const activity = latest ? eventText(latest) + ' · ' + ago(now, latest.at) : 'No work events reported yet'
  if (compact)
    return (
      <span className="compact-run">
        <span>
          {clock} · {count(run.tokens, 'token')}
        </span>
        <span>
          {count(run.tools, 'tool call')} · {count(run.compactions, 'compaction')}
        </span>
        {live && (
          <>
            <Heartbeat now={now} at={run.heartbeat} />
            <span className="rail-event">{activity}</span>
          </>
        )}
      </span>
    )
  return (
    <div className="run-activity">
      <div className="run-config">
        <span>
          {run.actual || run.model} · {run.effort === 'xhigh' ? 'Extra high' : run.effort} effort
        </span>
        {live && <Heartbeat now={now} at={run.heartbeat} />}
      </div>
      <div className="run-metrics">
        <span>
          <Clock3 />
          {clock}
        </span>
        <span>
          <Coins />
          {count(run.tokens, 'token')}
        </span>
        <span>
          <Wrench />
          {count(run.tools, 'tool call')}
        </span>
        <span>
          <Layers />
          {count(run.compactions, 'compaction')}
        </span>
      </div>
      {live && (
        <div className="run-latest">
          {update && (
            <>
              <Stamp label={labels[update.kind]} at={update.at} /> · {ago(now, update.at)}
              <p>{eventText(update)}</p>
            </>
          )}
          {(!update || latest !== update) && <span>{activity}</span>}
        </div>
      )}
      <details className="run-log">
        <summary>
          Activity & usage · {events.length} {events.length === 1 ? 'event' : 'events'}
        </summary>
        {run.tokens == null ? (
          <p>Hermes has not reported token usage for this run.</p>
        ) : (
          <>
            <div className="run-usage">
              <span>
                Input <b>{amount(run.inputTokens)}</b>
              </span>
              <span>
                Output <b>{amount(run.outputTokens)}</b>
              </span>
              <span>
                Reasoning <b>{amount(run.reasoningTokens)}</b>
              </span>
              <span>
                Cache reads <b>{amount(run.cacheRead)}</b>
              </span>
              <span>
                Cache writes <b>{amount(run.cacheWrite)}</b>
              </span>
              <span>
                Model calls <b>{amount(run.calls)}</b>
              </span>
            </div>
            <small>Tokens count input and output. Cache and reasoning figures are shown separately.</small>
          </>
        )}
        <div className="run-dates">
          <Stamp label="Started" at={run.at} />
          <Stamp label="Ended" at={run.ended} />
          <Stamp label="Last heartbeat" at={run.heartbeat} />
        </div>
        <ol aria-label={roleName(run.role) + ' events'}>
          {events
            .slice()
            .reverse()
            .map((e, i) => (
              <li key={e.at + '-' + i} className={'event-' + e.kind}>
                <Stamp at={e.at} />
                <span>
                  <b>{labels[e.kind]}</b>
                  {eventText(e)}
                </span>
              </li>
            ))}
        </ol>
      </details>
      {run.error && <p className="warning">{run.error}</p>}
    </div>
  )
}

export function RunActivity({
  card,
  models,
  compact = false,
}: {
  card: Card
  models?: ModelRun[]
  compact?: boolean
}) {
  const runs = models?.filter((m) => m.card === card.card && m.run != null) ?? []
  const latest = runs.at(-1)
  const last = latest?.role === card.role ? latest : undefined
  const previous = last ? runs.slice(0, -1) : runs
  const live = card.status === 'running' && !last?.ended
  return (
    <>
      {last ? (
        <Attempt key={last.run} run={last} live={live} compact={compact} />
      ) : (
        !compact &&
        card.model && (
          <p>
            {card.model} · {card.effort} effort
          </p>
        )
      )}
      {!compact && previous.length > 0 && (
        <details className="prior-runs">
          <summary>Previous runs · {previous.length}</summary>
          {previous
            .slice()
            .reverse()
            .map((r) => (
              <div key={r.run}>
                <strong>
                  {roleName(r.role)} · {r.status}
                </strong>
                <Attempt run={r} live={false} />
              </div>
            ))}
        </details>
      )}
    </>
  )
}
