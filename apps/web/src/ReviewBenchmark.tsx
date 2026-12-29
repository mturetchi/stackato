import React, { useState, useEffect } from 'react'
import { api } from './ui'
import {
  Activity,
  ArrowRight,
  Check,
  ChevronRight,
  CircleCheck,
  Clock3,
  Code2,
  ExternalLink,
  FlaskConical,
  GitBranch,
  History,
  KeyRound,
  Layers3,
  LoaderCircle,
  LockKeyhole,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  X,
  Copy,
  GitPullRequest,
  Columns2,
} from 'lucide-react'
import './review-benchmark.css'
import type { Availability, EngineId, Experiment, Run, Usage } from '../../lab/contracts.ts'
import { PullRequests } from './PullRequests'
import { engines, scenarios, type Scenario } from '../../lab/contracts.ts'
type Mode = EngineId | 'both'
type Preview = Pick<Experiment, 'hash' | 'head' | 'base' | 'version' | 'fixture' | 'scope'>
type Info = Preview &
  Pick<Experiment, 'model' | 'effort'> & {
    engines: Availability[]
  }
type Entry = { fixture: string; id: string; created: number; runs: Pick<Run, 'engine' | 'status'>[] }
const label = { codex: 'Codex Native', hermes: 'Hermes', both: 'Compare both' }
const fmt = (time: number) =>
  new Date(time).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const number = (v?: number | null) => (v == null ? 'N/A' : v.toLocaleString('en-US'))
const percent = (v?: number | null) => (v == null ? 'N/A' : Math.round(v * 100) + '%')
const running = (row?: Entry) => !!row?.runs.some((r) => ['running', 'queued'].includes(r.status))
const icon = (id: Mode) => (id === 'codex' ? <Code2 /> : id === 'hermes' ? <Layers3 /> : <Columns2 />)
function duration(ms: number) {
  const units = Math.round(ms / 10)
  return Math.floor(units / 6000) + 'm ' + ((units % 6000) / 100).toFixed(2) + 's'
}
const usage: Record<keyof Usage, string> = {
  input: 'Input tokens',
  output: 'Output tokens',
  reasoning: 'Reasoning tokens',
  cached: 'Cache reads',
  cacheWrite: 'Cache writes',
  tools: 'Tool calls',
  compactions: 'Compactions',
}
function Engine({
  id,
  status,
  refresh,
  openSettings,
  disabled,
}: {
  id: EngineId
  status?: Availability
  openSettings: () => void
  refresh: () => void
  disabled: boolean
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const device = status?.device
  async function change(action: string) {
    setBusy(true)
    setError('')
    try {
      await api('engines/' + id + '/' + action, {})
      refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const signing = status?.status === 'signing-in'
  const connected = status?.status === 'authenticated'
  return (
    <div className="rb-account">
      <div className="rb-between">
        <div className="rb-row">
          {icon(id)}
          <strong>{label[id]}</strong>
        </div>
        {!status ? (
          <LoaderCircle className="spin" />
        ) : connected ? (
          <span className="rb-good rb-row">
            <CircleCheck />
            Connected
          </span>
        ) : status.status === 'unavailable' ? (
          <span className="rb-warn">Unavailable</span>
        ) : id === 'hermes' ? (
          <button className="rb-ghost" onClick={openSettings}>
            Open settings
          </button>
        ) : (
          <button
            className="rb-ghost"
            disabled={disabled || busy}
            onClick={() => change(signing ? 'cancel' : 'login')}
          >
            {signing ? (
              'Cancel'
            ) : (
              <>
                Sign in <ExternalLink />
              </>
            )}
          </button>
        )}
      </div>
      {device ? (
        <div className="rb-device">
          <p>Enter this code on the OpenAI device page.</p>
          <div className="rb-between">
            <button onClick={() => navigator.clipboard.writeText(device.code)}>
              <code>{device.code}</code>
              <Copy />
            </button>
            <a href={device.url} target="_blank" rel="noreferrer">
              Open OpenAI <ExternalLink />
            </a>
          </div>
        </div>
      ) : signing ? (
        <small>Waiting for the device code…</small>
      ) : null}
      {status?.error || error ? <p className="rb-warn">{error || status?.error}</p> : null}
      {status && ['unverified', 'rate-limited'].includes(status.status) && (
        <p className="rb-warn">
          {status.status === 'rate-limited'
            ? 'Quota exhausted. Refresh after reset.'
            : 'Could not verify model access.'}
        </p>
      )}
    </div>
  )
}
function Snapshot({ meta }: { meta: Preview }) {
  const scope = meta.scope
  const real = scope?.scenario === 'pr'
  return (
    <div className="rb-snapshot">
      <div className="rb-between">
        <span className="rb-row rb-accent">
          <GitPullRequest />
          {real ? 'Bitbucket pull request' : 'Synthetic pull request'} · {scope?.files ?? 1}{' '}
          {(scope?.files ?? 1) === 1 ? 'file' : 'files'}
        </span>
        <span className="rb-row">
          <LockKeyhole />
          Read-only
        </span>
      </div>
      <h2>{meta?.fixture || 'Shipping fees'}</h2>
      <p>{scope?.description ?? 'Eight shipping fee cases.'}</p>
      <div className="rb-row rb-refs">
        <GitBranch />
        {scope?.branch ?? 'simplify-fees'} <ArrowRight /> {scope?.destination ?? 'main'}{' '}
        <span className="rb-divider" />
        <code>
          {meta?.base.slice(0, 7)}…{meta?.head.slice(0, 7)}
        </code>
      </div>
      <details>
        <summary>Review evidence</summary>
        <p>
          {real
            ? 'Shared text diff, PR context and available discussion. Read-only, with no posting or test execution.'
            : scope?.scenario === 'agentic'
              ? 'Both engines receive the same task and tool options. They choose their own evidence. Only the synthetic ledger can be tested.'
              : 'Shared Git diff, business rules and inputs. Scoring checks the case, path, line and both amounts against a private answer key.'}
        </p>
        <small>Packet SHA-256</small>
        <code className="rb-hash">{meta?.hash}</code>
      </details>
    </div>
  )
}
function Report({ data, stop, now }: { data: Experiment; stop: () => void; now: number }) {
  const [first, second] = data.runs
  const locations = (run: Run) => new Set(run.observations?.map((f) => f.file + ':' + f.line))
  const secondLocations = second?.observations ? locations(second) : undefined
  const shared =
    first?.observations && secondLocations
      ? new Set([...locations(first)].filter((key) => secondLocations.has(key)))
      : undefined
  const row = (title: string, read: (run: Run) => React.ReactNode) => (
    <tr key={title}>
      <td>{title}</td>
      {data.runs.map((r) => (
        <td key={r.engine}>{read(r)}</td>
      ))}
    </tr>
  )
  return (
    <>
      <section className="rb-report rb-card">
        <div className="rb-between">
          <h2>Results</h2>
          <small>{fmt(data.created)}</small>
        </div>
        <small>
          {data.model} · {data.effort} · BMAD {data.version}
        </small>
        {running(data) && (
          <div className="rb-live">
            <div className="rb-row">
              <LoaderCircle className="spin" />
              {label[data.events.at(-1)?.engine || 'codex']} · {data.events.at(-1)?.message}
            </div>
            <small>Last event · {data.events.length ? fmt(data.events.at(-1)!.at) : 'Waiting'}</small>
          </div>
        )}
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              {data.runs.map((r) => (
                <th key={r.engine}>{label[r.engine]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {row('Status', (r) => (
              <span
                className={
                  r.status === 'completed' ? 'rb-good' : r.status === 'running' ? 'rb-accent' : 'rb-warn'
                }
              >
                {r.status}
              </span>
            ))}
            {row('Duration', (r) =>
              r.started && r.status !== 'interrupted'
                ? duration(Math.max(0, (r.ended || now) - r.started))
                : 'N/A',
            )}
            {row('Setup', (r) => {
              const first = data.events.find((e) => e.engine === r.engine && e.message === 'Review started')
              return first && r.started ? duration(first.at - r.started) : 'N/A'
            })}
            {row('After review start', (r) => {
              const first = data.events.find((e) => e.engine === r.engine && e.message === 'Review started')
              return first && r.status !== 'interrupted' ? duration((r.ended || now) - first.at) : 'N/A'
            })}
            {row('Model calls', (r) => number(r.calls))}
            {row('Total tokens', (r) => (
              <strong>{number(r.totalTokens)}</strong>
            ))}
            {Object.entries(usage).map(([key, title]) =>
              row(title, (r) => number(r.usage[key as keyof Usage])),
            )}
            {data.scope?.scenario === 'pr' ? (
              <>
                {row('Reported findings', (r) => number(r.observations?.length))}
                {shared &&
                  row('Locations only this engine flagged', (r) => number(locations(r).size - shared.size))}
              </>
            ) : (
              <>
                {row('Defects found', (r) => number(r.result?.confirmed.length))}
                {row('Missed', (r) => number(r.result?.missed.length))}
                {row('False positives', (r) => number(r.result?.falsePositives))}
                {row('Precision', (r) => percent(r.result?.precision))}
                {row('Recall', (r) => percent(r.result?.recall))}
              </>
            )}
            {row('Read-only policy', (r) =>
              r.permissions === undefined ? 'N/A' : r.permissions ? 'Respected' : 'Violation',
            )}
          </tbody>
        </table>
        <p className="rb-note">
          {shared && (
            <span className="block mb-2">
              Both engines flagged {shared.size} {shared.size === 1 ? 'location' : 'locations'} in common.
              Matching file and line numbers can still describe different issues.
            </span>
          )}
          Totals include cached input once. Codex input includes cache reads. Hermes reports fresh input
          separately. Reasoning is part of output. N/A means unavailable.
        </p>
      </section>
      {data.runs.map((r) => (
        <section className="rb-card rb-findings" key={r.engine}>
          <div className="rb-between">
            <h2 className="rb-row">
              {icon(r.engine)} {label[r.engine]}
            </h2>
            {r.status === 'running' ? (
              <button className="rb-stop" onClick={stop}>
                <Square /> Stop
              </button>
            ) : (
              <span className="rb-status">{r.status}</span>
            )}
          </div>
          {r.error && <p className="rb-warn">{r.error}</p>}
          {r.observations && (
            <>
              <p>
                {r.observations.length} {r.observations.length === 1 ? 'finding' : 'findings'} · Unscored
              </p>
              {r.observations.map((f, i) => (
                <details key={i}>
                  <summary>
                    {f.file} · line {f.line}
                    {shared && (
                      <small>
                        {' '}
                        · {shared.has(f.file + ':' + f.line) ? 'Both engines' : label[r.engine] + ' only'}
                      </small>
                    )}
                  </summary>
                  <p>{f.explanation}</p>
                  <strong>Suggested change</strong>
                  <p>{f.suggestion}</p>
                </details>
              ))}
            </>
          )}
          {r.result && (
            <>
              <p>
                Matched cases {r.result.confirmed.join(', ') || 'none'} · Missed{' '}
                {r.result.missed.join(', ') || 'none'}
              </p>
              {r.result.findings.map((f, i) => (
                <details key={i}>
                  <summary>
                    Case {f.scenario} · {f.file} · line {f.line}
                  </summary>
                  <p>{f.explanation}</p>
                  <p>
                    Expected {f.expected}¢ · Actual {f.actual}¢
                  </p>
                  <strong>Suggested change</strong>
                  <p>{f.suggestion}</p>
                </details>
              ))}
            </>
          )}
        </section>
      ))}
      <section className="rb-card">
        <h2 className="rb-row">
          <Activity />
          Activity
        </h2>
        {data.events
          .slice()
          .reverse()
          .map((e, i) => (
            <div className="rb-event" key={i}>
              <small>{fmt(e.at)}</small>
              <span>{label[e.engine]}</span>
              {e.message}
            </div>
          ))}
      </section>
    </>
  )
}
export function ReviewBenchmark({
  openSettings,
  projects,
  project,
}: {
  openSettings: () => void
  projects: { id: string; name: string }[]
  project: string
}) {
  const [scenario, setScenario] = useState<Scenario>('shipping')
  const [preview, setPreview] = useState<Preview>()
  const [repo, setRepo] = useState('')
  const projectId = repo || project || projects[0]?.id || ''
  const [picker, setPicker] = useState(false)
  const [loading, setLoading] = useState(false)
  const [info, setInfo] = useState<Info>()
  const [choice, setMode] = useState<Mode | undefined>()
  const mode = choice ?? 'both'
  const [entries, setEntries] = useState<Entry[]>([])
  const [show, setShow] = useState(false)
  const [current, setCurrent] = useState<Experiment>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [ready, setReady] = useState(false)
  const selection = preview ?? (scenario === 'shipping' ? info : undefined)
  const live = running(current)
  async function prepare(next: Scenario, prId?: number) {
    setError('')
    setScenario(next)
    setPreview(undefined)
    setCurrent(undefined)
    if (next === 'shipping' || (next === 'pr' && !prId)) return
    setLoading(true)
    try {
      setPreview(
        await api<Preview>(
          'experiments/preview',
          next === 'pr' ? { scenario: next, prId, project: projectId } : { scenario: next },
        ),
      )
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }
  const active = entries.find(running)
  const signing = info?.engines.find((e) => e.status === 'signing-in')?.id
  const selected = mode === 'both' ? engines : [mode]
  const connected = selected.every((id) =>
    info?.engines.some((e) => e.id === id && e.status === 'authenticated'),
  )
  const incompatible = info?.engines.find(
    (e) => selected.includes(e.id) && e.status === 'authenticated' && !e.models.includes(info.model),
  )
  async function refresh(only?: EngineId) {
    setError('')
    const checks = await Promise.all(
      (only ? [only] : engines).map(async (id) => {
        try {
          const next = await api<Info>('engines?id=' + id)
          setInfo((prev) => ({
            ...next,
            engines: [...(prev?.engines || []).filter((e) => e.id !== id), ...next.engines],
          }))
          return next.engines[0]
        } catch (e: any) {
          setError(e.message)
        }
      }),
    )
    if (!only) {
      const available = checks.filter((e) => e?.status === 'authenticated')
      const initial = available.length === 1 ? available[0]?.id : 'both'
      setMode((previous) => previous ?? initial)
    }
  }
  async function historyList() {
    const list = await api<Entry[]>('experiments')
    setEntries(list)
    return list
  }
  async function view(id: string) {
    try {
      const report = await api<Experiment>('experiments/' + id + '/report')
      setScenario(report.scope?.scenario ?? 'shipping')
      setPreview(report.scope?.scenario === 'pr' ? undefined : report)
      if (report.scope?.project) setRepo(report.scope.project)
      setCurrent(report)
      setShow(false)
      if (!running(report)) void historyList().catch((e) => setError(e.message))
      if (running(report)) setMode(report.runs.length > 1 ? 'both' : report.runs[0].engine)
    } catch (e: any) {
      setError(e.message)
    }
  }
  useEffect(() => {
    ;(async () => {
      const list = await historyList()
      if (list[0]) await view(list[0].id)
      setReady(true)
      await refresh()
    })().catch((e) => setError(e.message))
  }, [])
  useEffect(() => {
    if (!signing) return
    const timer = setTimeout(() => refresh(signing), 2200)
    return () => clearTimeout(timer)
  }, [info, signing])
  useEffect(() => {
    if (!current || !live) return
    const s = new EventSource('/api/experiments/' + current.id + '/events')
    s.onmessage = (m) => {
      const data = JSON.parse(m.data)
      setCurrent(data)
      setError('')
      if (!running(data)) {
        s.close()
        void historyList().catch((e) => setError(e.message))
      }
    }
    s.onerror = () =>
      setError(
        s.readyState === EventSource.CLOSED
          ? 'Session ended. Reopen Stackato from its launcher.'
          : 'Live updates interrupted. Reconnecting…',
      )
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      s.close()
      clearInterval(timer)
    }
  }, [current?.id, live])
  async function start() {
    if (!selection || busy || (scenario === 'pr' && selection.scope?.scenario !== 'pr')) return
    setError('')
    setBusy(true)
    try {
      const data = await api<Experiment>('experiments', {
        id: crypto.randomUUID(),
        mode,
        scenario,
        hash: selection.hash,
        ...(scenario === 'pr' ? { confirmPR: true } : {}),
      })
      setCurrent(data)
      await historyList()
    } catch (e: any) {
      setError(e.message)
      void historyList().catch((e) => setError(e.message))
    } finally {
      setBusy(false)
    }
  }
  async function stop() {
    try {
      await api('experiments/' + current!.id + '/stop', {})
    } catch (e: any) {
      setError(e.message)
    }
  }
  return (
    <div className="review-benchmark">
      <div className="rb-intro">
        <div className="rb-between">
          <div className="rb-row rb-eyebrow">
            <FlaskConical />
            BMAD Code Review
          </div>
          <button
            disabled={busy || loading}
            onClick={() => {
              setShow(true)
              void historyList().catch((e) => setError(e.message))
            }}
          >
            <History />
            Run history <span className="rb-count">{entries.length}</span>
          </button>
        </div>
        <h1>Review benchmark</h1>
        <p>Compare how two engines review the same change. Each run uses an isolated session.</p>
      </div>
      {error && <div className="rb-alert">{error}</div>}
      {active && active.id !== current?.id && (
        <button className="rb-alert" onClick={() => view(active.id)}>
          {'Return to active run'} <ArrowRight />
        </button>
      )}
      <div className="rb-grid">
        <div className="rb-controls">
          <section className="rb-card">
            <label className="rb-selector">
              Review scenario
              <select
                disabled={live || busy || loading || !ready}
                value={scenario}
                onChange={(e) => prepare(e.target.value as Scenario)}
              >
                {Object.entries(scenarios).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {scenario === 'pr' && (
              <div className="rb-pr">
                <select
                  aria-label="Benchmark project"
                  value={projectId}
                  disabled={live || loading || busy}
                  onChange={(e) => {
                    setRepo(e.target.value)
                    void prepare('pr')
                  }}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button disabled={!projectId || live || busy || loading} onClick={() => setPicker(true)}>
                  <GitPullRequest />
                  Choose pull request
                </button>
                {current && !preview && !live && (
                  <small>Saved report. Select a PR to prepare a new snapshot.</small>
                )}
              </div>
            )}
            <h2>Execution engine</h2>
            <div className="rb-choices">
              {(['both', 'codex', 'hermes'] as const).map((k) => (
                <button
                  className={'rb-choice ' + (k === mode ? 'rb-chosen' : '')}
                  aria-pressed={k === mode}
                  disabled={live || busy}
                  onClick={() => {
                    setMode(k)
                  }}
                  key={k}
                >
                  {icon(k)}
                  {label[k]}
                  <i>{mode === k && <Check />}</i>
                </button>
              ))}
            </div>
            <dl>
              <dt>Model</dt>
              <dd>{info?.model || 'gpt-6.3-astra'}</dd>
              <dt>Reasoning</dt>
              <dd>Extra high</dd>
              <dt>Review depth</dt>
              <dd>Low · Two passes</dd>
              <dt>BMAD</dt>
              <dd>{info?.version || '…'}</dd>
            </dl>
            {scenario === 'pr' && preview && !live && (
              <p id="pr-confirm" className="rb-disclosure">
                <strong>
                  {preview.fixture} · {preview.head.slice(0, 8)}
                </strong>
                Sends the diff, project brief, PR discussion and description to{' '}
                {mode === 'both' ? 'Codex Native and Hermes' : label[mode]}. Findings stay in local history.
              </p>
            )}
            <button
              aria-describedby={scenario === 'pr' && preview && !live ? 'pr-confirm' : undefined}
              className={'rb-primary ' + (live ? 'rb-stop' : '')}
              onClick={live ? stop : start}
              disabled={
                !live &&
                (!ready ||
                  !selection ||
                  loading ||
                  !!active ||
                  !connected ||
                  !!incompatible ||
                  busy ||
                  !!signing)
              }
            >
              {live ? (
                <>
                  <Square />
                  {'Stop experiment'}
                </>
              ) : busy ? (
                <LoaderCircle className="spin" />
              ) : (
                <>
                  <Play />
                  {scenario === 'pr' && preview
                    ? mode === 'both'
                      ? 'Send to both & compare'
                      : 'Send to ' + label[mode] + ' for review'
                    : mode === 'both'
                      ? 'Start comparison'
                      : 'Start review'}
                </>
              )}
            </button>
            {scenario === 'pr' && !selection && !live ? (
              <p className="rb-note">
                {loading ? 'Preparing the PR snapshot…' : 'Choose a pull request to continue.'}
              </p>
            ) : incompatible ? (
              <p className="rb-warn">{label[incompatible.id]} cannot offer the requested model or effort.</p>
            ) : !connected && info && selected.every((id) => info.engines.some((e) => e.id === id)) ? (
              <p className="rb-note">Check the selected connections below.</p>
            ) : null}
            <small className="rb-row rb-limit">
              <Clock3 />
              {mode === 'both' ? '2 sequential runs' : '1 run'} · 15 min limit per run
            </small>
          </section>
          <section className="rb-card">
            <div className="rb-between">
              <h2 className="rb-row">
                <KeyRound />
                Connections
              </h2>
              <button
                className="rb-plain"
                disabled={live || !!signing}
                onClick={() => refresh()}
                aria-label="Refresh connections"
              >
                <RefreshCw />
              </button>
            </div>
            {engines
              .filter((id) => selected.includes(id) || signing === id)
              .map((id) => (
                <Engine
                  openSettings={openSettings}
                  key={id}
                  id={id}
                  status={info?.engines.find((e) => e.id === id)}
                  disabled={busy || !!active || (!!signing && signing !== id)}
                  refresh={() => refresh(id)}
                />
              ))}
            <p className="rb-note">
              {mode !== 'codex' && 'Hermes uses your shared Stackato connection. '}
              {mode !== 'hermes' && 'Codex Native signs in separately. '}
              Live reviews use your model allowance.
            </p>
          </section>
        </div>
        <article>
          <section className="rb-card rb-hero">
            {loading ? (
              <span className="rb-row">
                <LoaderCircle className="spin" />
                Preparing read-only snapshot…
              </span>
            ) : current || selection ? (
              <Snapshot meta={(current || selection)!} />
            ) : (
              <p>
                {scenario === 'pr'
                  ? 'Choose a registered project and an open pull request.'
                  : 'Waiting for a review scenario.'}
              </p>
            )}
          </section>
          {current ? (
            <Report data={current} now={now} stop={stop} />
          ) : (
            <section className="rb-card rb-empty">
              <div className="rb-diagram" aria-hidden="true">
                <span>
                  <Code2 />
                </span>
                <i />
                <b>
                  <GitPullRequest />
                </b>
                <i />
                <span>
                  <Layers3 />
                </span>
              </div>
              <h2>No results yet</h2>
              <p>
                {scenario === 'pr'
                  ? 'Findings, token usage and timing will appear here after you start the review.'
                  : 'Findings, accuracy, token usage and timing will appear here as each engine runs.'}
              </p>
              <div className="rb-row">
                <ShieldCheck />
                {scenario === 'pr'
                  ? 'No edits, posting or publishing'
                  : 'No project access, edits or publishing'}
              </div>
            </section>
          )}
        </article>
      </div>

      {picker && (
        <PullRequests
          project={projectId}
          name={projects.find((p) => p.id === projectId)?.name || projectId}
          close={() => setPicker(false)}
          select={(item) => {
            setPicker(false)
            void prepare('pr', item.id)
          }}
        />
      )}
      {show && (
        <div className="rb-overlay" onClick={() => setShow(false)}>
          <section
            role="dialog"
            aria-label="Run history"
            className="rb-drawer"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="rb-between">
              <h2>Run history</h2>
              <button onClick={() => setShow(false)} aria-label="Close">
                <X />
              </button>
            </div>
            {!entries.length && <p>No reviews yet.</p>}
            {entries.map((item) => (
              <button className="rb-history" key={item.id} onClick={() => view(item.id)}>
                <span>
                  {item.fixture} · {fmt(item.created)}
                  <small>{item.runs.map((r) => label[r.engine] + ' · ' + r.status).join(' / ')}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
          </section>
        </div>
      )}
    </div>
  )
}
