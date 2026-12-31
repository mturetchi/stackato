import { useEffect, useState } from 'react'
import { Activity, Clock3, Layers, Wrench, Coins, ArrowRight, CornerDownLeft, ArrowDown } from 'lucide-react'
import type { ModelRun, RunEvent } from '../../../packages/contracts/index'
import { Stamp, roleName, Badge, Glyph, type Detail } from './ui'

import Markdown from 'react-markdown'
import { activitySteps, type ActivityStep } from './timeline'

const engineName = (provider?: string) =>
  provider?.startsWith('custom:stackato-native-') ? 'Codex Native' : 'Hermes'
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
          {engineName(run.provider)} · {run.actual || run.model} ·{' '}
          {run.effort === 'xhigh' ? 'Extra high' : run.effort} effort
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

function Route({ step }: { step: ActivityStep }) {
  return (
    <span className="handoff-route">
      {roleName(step.role)} <ArrowRight size={14} /> {roleName(step.to!)}
    </span>
  )
}

function Handoff({ step }: { step: ActivityStep }) {
  const { text, run, status, round } = step
  const returned = status === 'changes_requested'
  const review = status === 'review_requested'
  const notes = run?.reviewNotes || []
  return (
    <div id={'handoff-' + step.key} className={'handoff ' + status}>
      <div className="handoff-heading">
        {returned && <CornerDownLeft size={15} />}
        <Route step={step} />
        <span>
          {run?.authorizedAt
            ? 'User authorized round ' + round
            : returned
              ? 'Changes requested · Round ' + round
              : review
                ? step.to === 'qa'
                  ? 'Independent QA'
                  : step.to === 'architect' || step.to === 'analyst'
                    ? 'Escalation'
                    : 'Review requested'
                : 'Next assignment'}
        </span>
        <Stamp at={run?.authorizedAt ?? step.ended} />
      </div>
      {(text || (returned ? 'No reason recorded.' : 'No summary recorded.'))
        .split(/\s+(?=F\d+:\s)/)
        .map((part, index) => {
          const ref = part.match(/^F\d+:/)?.[0]
          return (
            <p key={index} className="whitespace-pre-wrap">
              {ref && <strong>{ref}</strong>}
              {part.slice(ref?.length || 0)}
            </p>
          )
        })}
      {!!notes.length && (
        <details className="review-notes">
          <summary>Reviewer comments · {notes.length}</summary>
          {notes.map((n) => (
            <div key={n.id}>
              <Stamp label={'Comment #' + n.id} at={n.at} />
              <Markdown skipHtml components={{ img: () => null, a: ({ children }) => <>{children}</> }}>
                {n.text}
              </Markdown>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

export function AgentTimeline({ detail, inspect }: { detail: Detail; inspect?: (id: string) => void }) {
  const steps = activitySteps(detail)
  const latest = steps.findLast((s) => s.to)
  const returns = steps.filter((s) => s.status === 'changes_requested')
  const lastReturn = returns.at(-1)
  const jump = (step: ActivityStep) =>
    document.getElementById('handoff-' + step.key)?.scrollIntoView({ block: 'center' })
  if (inspect)
    return (
      <>
        {latest && (
          <button className={'rail-handoff ' + latest.status} onClick={() => inspect(latest.card.id)}>
            <span>Latest handoff</span>
            <Route step={latest} />
            <Stamp at={latest.run?.authorizedAt ?? latest.ended} />
            {latest.text && <span className="rail-event">{latest.text}</span>}
          </button>
        )}
        {steps.map(({ key, card, role, pass, run, status, started, created }) => (
          <button className="flowstep" key={key} onClick={() => inspect(card.id)}>
            <Glyph name={role} />
            <span>
              {roleName(role)}
              {pass > 1 ? ' · ' + pass : ''}
            </span>
            <Badge status={status} />
            <span className="flowstep-details">
              <small className="block text-muted text-[10px]">
                {engineName(run?.provider || card.provider)} · {run?.actual || run?.model || card.model} ·{' '}
                {run?.effort || card.effort}
              </small>
              {run && <Attempt compact run={run} live={status === 'running' && !run.ended} />}
              <Stamp label={started ? 'Started' : 'Created'} at={started || created} />
            </span>
          </button>
        ))}
      </>
    )
  return (
    <div className="agent-timeline">
      {detail.memory?.learning && <div className="box">
        <strong>Learning · {detail.memory.learning.state}</strong>
        {detail.memory.learning.state==='completed' && <p>{detail.memory.learning.active} verified · {detail.memory.learning.pending} pending · {detail.memory.learning.duplicate} duplicates · {detail.memory.learning.skipped} excluded</p>}
        {detail.memory.learning.usage && <small>Input {amount(detail.memory.learning.usage.input)} · Output {amount(detail.memory.learning.usage.output)}</small>}
      </div>}
      {latest && (
        <div className="handoff-index">
          <button onClick={() => jump(latest)}>
            Latest handoff <Route step={latest} /> <ArrowDown size={14} />
          </button>
          {lastReturn && (
            <button className="warning" onClick={() => jump(lastReturn)}>
              <CornerDownLeft size={14} /> Changes requested · {returns.length}{' '}
              {returns.length === 1 ? 'round' : 'rounds'}
            </button>
          )}
        </div>
      )}
      {steps.map((step) => {
        const { key, card, role, run, pass, status, started, created, ended } = step
        return (
          <div key={key} className="hand agent-step">
            <div className="row">
              <span className="flex items-center gap-2">
                <Glyph name={role} small />
                {roleName(role)}
                {pass > 1 && <span className="text-muted text-xs">Run {pass}</span>}
              </span>
              <Badge status={status} />
            </div>
            <div className="flex flex-wrap gap-x-4 mt-1">
              <Stamp label="Created" at={created} />
              <Stamp label="Started" at={started} />
              <Stamp label="Ended" at={ended} />
            </div>
            {run ? (
              <Attempt run={run} live={status === 'running' && !run.ended} />
            ) : (
              card.model && (
                <p>
                  {engineName(card.provider)} · {card.model} · {card.effort} effort
                </p>
              )
            )}
            {detail.memory?.runs.filter(m=>m.card===card.id && m.run===run?.run).map((m,i)=><details key={i}>
              <summary>Memory & context · {m.selected} selected · {m.tokens} tokens · {m.ms} ms</summary>
              <p>{m.matched} matched · {m.stale} outdated or unavailable</p>
              {m.titles.map((t,j)=><div key={j}>{t}</div>)}
            </details>)}
            {step.to ? (
              <Handoff step={step} />
            ) : (
              step.text && <p className="whitespace-pre-wrap">{step.text}</p>
            )}
            {!run && card.comment && !card.result && !card.failure && (
              <Stamp label="Comment" at={card.commentAt} />
            )}
          </div>
        )
      })}
    </div>
  )
}
