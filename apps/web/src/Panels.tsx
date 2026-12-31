import { Knowledge } from './Knowledge'
import { StopTasks } from './Stop'
import { AgentTimeline } from './RunActivity'
import { QualityPanel, QualityDashboard } from './Quality'
import { ReviewCoverage, ReviewReport } from './Review'
import { Delivery } from './Delivery'
import type { Atlassian, Provider, BenchmarkStatus } from '../../../packages/contracts/index'
import { useState, lazy, Suspense, useEffect, useLayoutEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  ScanSearch,
  ShieldAlert,
  Sun,
  Moon,
  Trash2,
  RefreshCw,
  ArrowLeft,
} from 'lucide-react'
import {
  Stamp,
  CheckSummary,
  Glyph,
  Tool,
  Modal,
  Button,
  Badge,
  Empty,
  roleName,
  teamRole,
  teamRoles,
  teamReady,
  pretty,
  api,
  signInAtlassian,
  profiles,
  type Agent,
  type Card,
  type Detail,
  type Login,
  type Fact,
} from './ui'
const Diff = lazy(() => import('./Diff'))
export type Action = (fn: () => Promise<void>) => void

function assignments(cards: Card[], role: string) {
  return cards
    .filter((card) => teamRole(card.role) === role && ['running', 'review', 'ready'].includes(card.status))
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
}

export function AgentList({
  agents,
  cards,
  open,
}: {
  agents: Agent[]
  cards: Card[]
  open: (role: string) => void
}) {
  return (
    <div className="agentlist">
      {teamRoles.map((role) => {
        const active = assignments(cards, role)
        const first = active[0]
        return (
          <button
            key={role}
            onClick={() => open(first?.role ?? role)}
            title={teamReady(agents, role) ? 'Inspect agent' : 'Configure agent'}
          >
            <Glyph name={role} />
            <span className="grow text-left">
              <span className="row">
                {roleName(role)}
                <span className={'agent-status ' + (first ? 'busy' : '')}>
                  <i />
                  {first ? pretty(first.status) : 'Idle'}
                </span>
              </span>
              {!first && <small>{profiles[role][2]}</small>}
              {active.map((card) => (
                <span className="block" key={card.id}>
                  {(role === 'developer' || active.length > 1) && (
                    <small className="block text-accent">
                      {card.role === 'reviewer' ? 'Code Review · Read-only' : profiles[role][2]}
                      {active.length > 1 && ' · ' + pretty(card.status)}
                    </small>
                  )}
                  {card.model && (
                    <small className="block">{[card.model, card.effort].filter(Boolean).join(' · ')}</small>
                  )}
                </span>
              ))}
            </span>
          </button>
        )
      })}
    </div>
  )
}
function NativeConnection({ action }: { action: Action }) {
  const connection = useQuery({
    queryKey: ['codex-native'],
    queryFn: () => api<import('../../lab/contracts').Availability>('engines/codex'),
    refetchInterval: (q) => (q.state.data?.status === 'signing-in' ? 2000 : false),
    refetchOnWindowFocus: false,
  })
  const info = connection.data
  const pending = info?.status === 'signing-in'
  return (
    <>
      <h2>Codex Native</h2>
      <div className="box">
        <div className="row">
          <h3>Codex App Server</h3>
          <Badge status={info?.status || (connection.isError ? 'unavailable' : 'Checking')} />
        </div>
        <p className="my-3">
          Select Codex Native beside Auto route in Chat to use it for the entire assignment. This login is
          shared with Review benchmark. Hermes still coordinates the team.
        </p>
        {info?.error && <p className="warning">{info.error}</p>}
        {info?.device && (
          <p>
            Enter <strong>{info.device.code}</strong> at{' '}
            <a className="underline" href={info.device.url} target="_blank" rel="noreferrer">
              OpenAI sign-in
            </a>
            .
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {info && info.status !== 'authenticated' && (
            <Button
              disabled={connection.isFetching}
              onClick={() =>
                action(async () => {
                  await api('engines/codex/' + (pending ? 'cancel' : 'login'), {})
                  await connection.refetch()
                })
              }
            >
              {pending ? 'Cancel sign-in' : 'Sign in to Codex Native'}
            </Button>
          )}
          <Button variant="secondary" disabled={connection.isFetching} onClick={() => connection.refetch()}>
            <RefreshCw size={14} />
            Check Codex Native
          </Button>
        </div>
      </div>
    </>
  )
}
export function Settings({
  agents,
  role,
  setRole,
  light,
  toggle,
  action,
  health,
}: {
  agents: Agent[]
  role: string
  setRole: (r: string) => void
  light: boolean
  toggle: () => void
  action: Action
  health?: any
}) {
  const [test, setTest] = useState(''),
    [model, setModel] = useState('')
  const client = useQueryClient()
  const agent = agents.find((a) => a.role === role)
  const [effort, setEffort] = useState('high')
  const [adaptive, setAdaptive] = useState(true)
  const mcp = useQuery({
    queryKey: ['atlassian'],
    queryFn: () => api<Atlassian>('integrations/atlassian'),
    refetchInterval: (q) => (q.state.data?.state === 'waiting' ? 2000 : false),
    refetchOnWindowFocus: false,
  })
  const waiting = mcp.data?.state === 'waiting'
  const base = 'providers/openai-codex'
  const provider = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<Provider[]>('providers'),
    refetchInterval: 60000,
  })
  const account = provider.data?.[0]
  const comparison = useQuery({
    queryKey: ['benchmarks'],
    queryFn: () => api<BenchmarkStatus>('benchmarks'),
    refetchInterval: (q) => (q.state.data?.state === 'Running' ? 3000 : false),
  })
  const [reportOpen, showReport] = useState(false)
  const login = useQuery({
    queryKey: ['login'],
    queryFn: () => api<Login>(base + '/login'),
    refetchInterval: (q) => (['pending', 'starting'].includes(q.state.data?.state || '') ? 1800 : false),
  })
  const flow = login.data
  useLayoutEffect(() => {
    setModel(agent?.model || '')
    setEffort(agent?.effort || 'high')
    setAdaptive(!!agent?.adaptive)
    setTest('')
  }, [agent?.model, agent?.effort, agent?.adaptive, role])
  useEffect(() => {
    if (flow?.state === 'complete') {
      client.invalidateQueries({ queryKey: ['agents'] })
      client.invalidateQueries({ queryKey: ['providers'] })
    }
  }, [flow?.state])
  function start(cancel = false) {
    action(async () => {
      await api(base + (cancel ? '/cancel' : '/login'), {})
      await login.refetch()
    })
  }
  return (
    <div className="page">
      <h1>Settings</h1>
      <p>Connect Hermes and configure the agents on this computer.</p>
      <div className="box row">
        <div>
          <h3>Hermes {health?.version}</h3>
          <p>
            {health ? (health.online ? 'Gateway connected' : 'Gateway unavailable') : 'Checking gateway…'}
            {health && <> · {health.installed} of 8 Hermes profiles installed</>}
          </p>
        </div>
        <Button variant="secondary" onClick={toggle}>
          {light ? <Moon /> : <Sun />}
          {light ? 'Dark' : 'Light'} mode
        </Button>
      </div>
      <h2>Atlassian MCP</h2>
      <div className="box row">
        <div>
          <h3>Bitbucket pull requests · {mcp.data?.site || pretty(mcp.data?.state || 'checking')}</h3>
          <p>
            Stackato reads PR details and diffs through Hermes.{' '}
            {mcp.data?.comments === false
              ? 'Comment posting unavailable.'
              : 'Comments require your confirmation.'}{' '}
            Approval and merging are disabled.
          </p>
          {waiting && <p>Complete Atlassian sign-in in the browser tab that just opened.</p>}
          {mcp.data?.error && <p className="warning">{mcp.data.error}</p>}
        </div>
        <Button
          disabled={mcp.isFetching}
          onClick={() =>
            action(async () => {
              if (mcp.data?.state === 'connected') await mcp.refetch()
              else
                client.setQueryData(
                  ['atlassian'],
                  waiting ? await api('integrations/atlassian/cancel', {}) : await signInAtlassian(),
                )
            })
          }
        >
          {waiting
            ? 'Cancel sign-in'
            : mcp.data?.state === 'connected'
              ? 'Check access'
              : 'Connect Atlassian'}
        </Button>
      </div>
      <NativeConnection action={action} />
      <h2>Shared connection</h2>
      <div className="box">
        <div className="row">
          <h3>OpenAI Codex</h3>
          <Badge status={account?.status || 'Checking'} />
        </div>
        <p className="my-3">
          One Hermes sign-in for all BMAD agents. Other local Hermes profiles can inherit this login. Your
          Codex app keeps its own session.
        </p>
        <div className="flex flex-wrap gap-2">
          {flow?.state === 'pending' || flow?.state === 'starting' ? (
            <Button variant="secondary" onClick={() => start(true)}>
              Cancel sign-in
            </Button>
          ) : (
            <Button disabled={account?.status === 'rate-limited'} onClick={() => start()}>
              {account?.status === 'authenticated' ? 'Reconnect' : 'Sign in with OpenAI'}
              <ExternalLink />
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() =>
              action(async () => {
                await api(base + '/refresh', {})
                await provider.refetch()
                await client.invalidateQueries({ queryKey: ['agents'] })
              })
            }
          >
            <RefreshCw />
            Refresh access
          </Button>
        </div>
        {flow?.state === 'starting' && <p>Requesting a device code…</p>}
        {flow?.state === 'pending' && (
          <div className="inset">
            <p>Enter this private code on OpenAI’s device page. Return here after approval.</p>
            <strong className="block font-mono text-xl my-3">{flow.code}</strong>
            <Button asChild>
              <a href={flow.url} target="_blank" rel="noreferrer">
                Open OpenAI <ExternalLink />
              </a>
            </Button>
            <p className="mt-3">Waiting for approval…</p>
          </div>
        )}
        {(flow?.error || provider.error) && (
          <p className="warning">{flow?.error || provider.error?.message}</p>
        )}
        {account?.status === 'rate-limited' && (
          <p className="warning mt-3">
            Quota exhausted. Refresh access after reset, then retry your request.
          </p>
        )}
        {account?.status === 'unverified' && (
          <p className="warning mt-3">
            Live model access could not be verified. Check your connection and refresh access.
          </p>
        )}
        {account?.plan && <p className="mt-3">{account.plan} subscription</p>}
        {account?.windows?.map((w) => (
          <p key={w.label}>
            {w.label} {w.used != null ? Math.max(0, 100 - w.used) + '% remaining' : ''}
            {w.reset ? ' · Resets ' + new Date(w.reset).toLocaleString() : ''}
          </p>
        ))}
      </div>
      <details className="box">
        <summary>Compare Sol and Astra</summary>
        <p className="my-3">
          Checks all eight profiles and runs 16 synthetic cases. These 24 requests use your ChatGPT
          subscription. Routing will stay unchanged.
        </p>
        <div className="flex gap-2 items-center flex-wrap">
          <Button
            variant="secondary"
            disabled={comparison.data?.state === 'Running' || account?.status !== 'authenticated'}
            onClick={() =>
              action(async () => {
                await api('benchmarks', {})
                await comparison.refetch()
              })
            }
          >
            Run comparison
          </Button>
          {comparison.data?.report && (
            <Button variant="ghost" onClick={() => showReport(true)}>
              View report
            </Button>
          )}
          <small>
            {comparison.data?.state} {comparison.data?.count || 0}/24
          </small>
        </div>
      </details>
      {reportOpen && (
        <Modal title="Benchmark results" close={() => showReport(false)}>
          <div className="overflow-auto max-h-[65vh]">
            <pre className="text-xs">{comparison.data?.report}</pre>
          </div>
        </Modal>
      )}
      <h2>Agent models</h2>
      <div className="rolegrid">
        {agents
          .filter((a) => teamRole(a.role) === a.role)
          .map((a) => (
            <button
              key={a.role}
              className={teamRole(role) === a.role ? 'selected' : ''}
              onClick={() => setRole(a.role)}
            >
              <Glyph name={a.role} small />
              {roleName(a.role)}
              {teamReady(agents, a.role) && <Check className="ml-auto text-accent" size={14} />}
            </button>
          ))}
      </div>
      {agent && (
        <div className="box">
          {teamRole(role) === 'developer' && (
            <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label="Amelia mode">
              {['developer', 'reviewer'].map((mode) => (
                <Button
                  key={mode}
                  variant={role === mode ? 'default' : 'secondary'}
                  aria-pressed={role === mode}
                  onClick={() => setRole(mode)}
                >
                  {mode === 'developer' ? 'Development' : 'Code Review'}
                </Button>
              ))}
            </div>
          )}
          <div className="row">
            <h3 className="flex items-center gap-2">
              <Glyph name={role} />
              {role === 'reviewer' ? 'Amelia · Code Review' : roleName(role)}
            </h3>
            <Badge status={agent.status || 'unverified'} />
          </div>
          {agent.installationIssue && <p className="warning mt-2">{agent.installationIssue}</p>}
          <p className="my-3">
            {role === 'reviewer'
              ? 'The bmad-code-review skill runs in a separate read-only session. Its model and reasoning settings apply only to independent reviews.'
              : agent.identity}
          </p>
          <p>
            {agent.provider} · {agent.model} · {agent.effort} ·{' '}
            {agent.override ? 'Local override' : 'Recommended'}
          </p>
          <div className="grid sm:grid-cols-2 gap-3 my-4">
            <label className="text-xs">
              Model
              <select
                id="model"
                value={model}
                onChange={(e) => {
                  setModel(e.target.value)
                  setAdaptive(false)
                }}
              >
                {Array.from(new Set([agent.model, ...(account?.models || [])])).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs">
              Reasoning
              <select
                value={effort}
                onChange={(e) => {
                  setEffort(e.target.value)
                  setAdaptive(false)
                }}
              >
                {['low', 'medium', 'high', 'xhigh', 'max'].map((e) => (
                  <option key={e} value={e}>
                    {e === 'xhigh' ? 'Extra high' : pretty(e)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={adaptive} onChange={(e) => setAdaptive(e.target.checked)} />
            Adaptive routing
          </label>
          <p className="mt-2">
            Turn off adaptive routing to pin the model and effort. Changes apply to new work.
          </p>
          <div className="flex flex-wrap gap-2 mt-4">
            {[false, true].map((restore) => (
              <Button
                variant={restore ? 'secondary' : 'default'}
                key={String(restore)}
                disabled={
                  restore
                    ? !agent.override
                    : !agent.ready ||
                      !agent.auth ||
                      !account?.models.includes(model) ||
                      (agent.model === model && agent.effort === effort && agent.adaptive === adaptive)
                }
                onClick={() =>
                  action(async () => {
                    await api(
                      'agents/' + role + '/model',
                      restore ? { restore: true } : { model, effort, adaptive },
                    )
                    await client.invalidateQueries({ queryKey: ['agents'] })
                  })
                }
              >
                {restore ? 'Restore recommended' : 'Save settings'}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 items-center mt-5">
            <Button
              variant="secondary"
              disabled={!agent.ready || !agent.auth || test === 'Testing…'}
              onClick={() =>
                action(async () => {
                  setTest('Testing…')
                  try {
                    await api('agents/' + role + '/test', {})
                    await client.invalidateQueries({ queryKey: ['agents'] })
                    setTest('Model and tool verified')
                  } catch (e) {
                    setTest('Test failed')
                    throw e
                  }
                })
              }
            >
              <RefreshCw />
              Test connection
            </Button>
            <p>
              {test ||
                (agent.verified
                  ? 'Verified ' + new Date(agent.verified).toLocaleString()
                  : 'Sends a synthetic tool test without project data.')}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
export function Team({
  agents,
  cards,
  open,
  project,
  qualityName,
}: {
  qualityName?: string
  agents: Agent[]
  cards: Card[]
  open: (r: string) => void
  project: string
}) {
  return (
    <div className="page">
      <h1>Agents</h1>
      <p>Amelia can run Code Review. A separate read-only session handles independent approval.</p>
      {qualityName && <QualityDashboard project={project} name={qualityName} />}
      {agents
        .filter((a) => teamRole(a.role) === a.role)
        .map((a) => (
          <div className="box" key={a.role}>
            <button className="row w-full" onClick={() => open(a.role)}>
              <h3 className="flex items-center gap-3">
                <Glyph name={a.role} />
                {roleName(a.role)}
              </h3>
              <span className="flex items-center gap-2 text-xs">
                {a.model} · {a.effort}
                <ChevronRight size={16} />
              </span>
            </button>
            <p className="my-3">
              {a.role === 'developer'
                ? 'Implements changes, fixes findings and runs Code Review on request.'
                : a.identity}
            </p>
            <div className="flex flex-wrap gap-1">
              {a.skills.map((s) => (
                <span className="tag" key={s}>
                  {s}
                </span>
              ))}
            </div>
            {assignments(cards, a.role).map((c) => (
              <div key={c.id} className="mt-3">
                <Badge status={c.status} /> {c.role === 'reviewer' && 'Code Review · Read-only · '}
                {c.title}
              </div>
            ))}
          </div>
        ))}
    </div>
  )
}
export function Memory({ id, action }: { id: string; action: Action }) {
  const base = 'projects/' + id
  const facts = useQuery({ queryKey: ['memory', id], queryFn: () => api<Fact[]>(base + '/memory') })
  const [forget, setForget] = useState<Fact>()
  const apply = (kind: string, f?: Fact) =>
    action(async () => {
      await api(base + (f ? '/memory/' + f.id + '/' + kind : '/onboard'), {})
      setForget(undefined)
      await facts.refetch()
    })
  return (
    <div className="page">
      <div className="row">
        <h1>Project memory</h1>
      </div>
      <Knowledge key={id} id={id} action={action}/>
      <details className="mt-5"><summary>Source index and earlier sessions</summary>
      <p>These source proposals belong to the original memory system.</p>
      <Button variant="secondary" onClick={() => apply('onboard')}>
        <ScanSearch />
        Scan sources
      </Button>
      {facts.isPending ? (
        <LoaderCircle className="spin" />
      ) : facts.error ? (
        <Empty>{facts.error.message}</Empty>
      ) : !facts.data?.length ? (
        <Empty>Scan committed sources to discover project knowledge.</Empty>
      ) : (
        facts.data.map((f) => (
          <div className="box" key={f.id}>
            <div className="row">
              <Badge status={f.status} />
              <span className="tag">{f.revision.slice(0, 9)}</span>
            </div>
            <p className="my-3">{f.note}</p>
            <div className="row">
              <div>
                <code className="text-xs break-all">{f.source}</code>
                <div>
                  <Stamp label="Created" at={f.created} />
                </div>
                <Stamp label="Approved" at={f.validated} />
              </div>
              <div className="flex gap-2">
                {f.status === 'pending' && (
                  <Button size="sm" onClick={() => apply('approve', f)}>
                    Approve
                  </Button>
                )}
                <Tool icon={Trash2} title="Forget fact" click={() => setForget(f)} />
              </div>
            </div>
          </div>
        ))
      )}
      </details>
      {forget && (
        <Modal title="Forget this fact?" close={() => setForget(undefined)}>
          <p>{forget.note}</p>
          <Button className="mt-5" variant="danger" onClick={() => apply('forget', forget)}>
            Forget permanently
          </Button>
        </Modal>
      )}
    </div>
  )
}
const columns = ['Queued', 'Running', 'Review', 'Blocked', 'Completed']
function bucket(c: Card) {
  return ['done', 'archived'].includes(c.status)
    ? 4
    : c.status === 'blocked' || c.status === 'triage'
      ? 3
      : c.status === 'review' || (c.status === 'running' && c.role === 'reviewer')
        ? 2
        : c.status === 'running'
          ? 1
          : 0
}
export function Board({ cards, select }: { cards: Card[]; select: (card: string) => void }) {
  return (
    <div className="page boardpage">
      <h1>Tasks</h1>
      <p>Live assignments on the project’s Hermes board.</p>
      <div className="board">
        {columns.map((name, i) => {
          const items = cards.filter((c) => bucket(c) === i)
          return (
            <section key={name}>
              <div className="row">
                <h3>{name}</h3>
                <span>{items.length}</span>
              </div>
              {items.map((c) => (
                <button key={c.id} onClick={() => select(c.id)} className="tasktile">
                  <span className="flex gap-2 items-center mb-3">
                    <Glyph name={c.role} small />
                    {roleName(c.role)}
                    {c.stopped && <Badge status="stopped" />}
                    {c.status === 'triage' && <Badge status={c.status} />}
                  </span>
                  {c.title}
                  <small>
                    <Stamp at={c.created} label="Created" />
                  </small>
                </button>
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}
export function Rework({ detail, action }: { detail: Detail; action: Action }) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [queued, setQueued] = useState('')
  const offer = detail.rework
  const reviewer = detail.cards.find((c) => c.id === offer?.key && ['blocked', 'triage'].includes(c.status))
  if (!offer || !reviewer) return null
  const local = offer.localReview
  const authorize = () =>
    action(async () => {
      if (busy || queued) return
      setBusy(true)
      try {
        const result = await api('tasks/' + offer.key + '/rework', {
          confirm: true,
          run: offer.run,
          fingerprint: offer.fingerprint,
          recoveryDigest: offer.recovery?.digest,
          reviewCommit: local?.commit,
          push: detail.push,
        })
        setQueued(
          result.warning || (local ? 'Independent review queued.' : 'Developer queued for one more round.'),
        )
      } finally {
        setBusy(false)
        await Promise.all(
          ['detail', 'cards', 'conversations', 'notifications'].map((key) =>
            client.invalidateQueries({ queryKey: [key] }),
          ),
        )
      }
    })
  if (local)
    return (
      <div className="inset space-y-2">
        <h3>Local fix ready for review · {local.commit.slice(0, 8)}</h3>
        <p>{local.summary}</p>
        <p>
          Only Reviewer will resume on this card. Hermes will use your model allowance. No push authorized.
        </p>
        <details>
          <summary>Previous blocker · {local.base.slice(0, 8)}</summary>
          <p className="whitespace-pre-wrap mt-2">
            {reviewer.result || reviewer.comment || reviewer.failure}
          </p>
        </details>
        {queued ? (
          <p role="status">{queued}</p>
        ) : (
          <Button disabled={busy} onClick={authorize}>
            {busy ? 'Queuing review…' : 'Review local fix'}
          </Button>
        )}
      </div>
    )
  return (
    <div className="inset space-y-2">
      <h3>
        {offer.recovery ? 'Focused recovery' : 'More fixes needed'} after {detail.corrections} rounds
      </h3>
      {reviewer.status === 'triage' && (
        <p className="warning">
          Hermes paused this review because {roleName(reviewer.role)} needs another decision.
        </p>
      )}
      {offer.recovery ? (
        <>
          <p>
            One Developer pass and one independent review. Both must pass all {offer.recovery.expected}{' '}
            recovery tests and the existing checks.
          </p>
          <ul className="list-disc space-y-2 pl-5">
            {offer.recovery.scope.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          Developer will address the remaining findings on this branch, rerun checks and request a fresh
          independent review.
        </p>
      )}
      <details>
        <summary>{roleName(reviewer.role)}’s reason</summary>
        <p className="whitespace-pre-wrap mt-2">{reviewer.result || reviewer.comment || reviewer.failure}</p>
      </details>
      <p className="text-xs">
        Developer has full host access.{' '}
        {detail.push ? 'Automatic push to origin remains enabled after approval.' : 'No push authorized.'}
      </p>
      {queued ? (
        <p role="status">{queued}</p>
      ) : (
        <Button disabled={busy} onClick={authorize}>
          {busy
            ? 'Returning to Developer…'
            : offer.recovery
              ? 'Authorize focused recovery'
              : 'Authorize one more round'}
        </Button>
      )}
    </div>
  )
}
export function TaskPage({
  task,
  openReview,
  detail,
  cards,
  select,
  light,
  action,
  back,
}: {
  task: string
  openReview: (conversation: string) => void
  detail?: Detail
  cards: Card[]
  select: (id: string) => void
  light: boolean
  action: Action
  back: () => void
}) {
  const [file, setFile] = useState('')
  const [answer, setAnswer] = useState('')
  const client = useQueryClient()
  const diff = useQuery({
    queryKey: ['diff', task, file],
    queryFn: () => api('tasks/' + task + '/diff?file=' + encodeURIComponent(file)),
    enabled: !!task && !!file,
  })
  const blocked = detail?.cards.find((c) => c.status === 'blocked')
  const [confirm, setConfirm] = useState(false)
  const resume = () =>
    action(async () => {
      if (!blocked) return
      await api('tasks/' + blocked.id + '/resume', {
        text: answer,
        allowWrite: !!detail?.write,
        push: !!detail?.push,
      })
      setAnswer('')
      setConfirm(false)
      await client.invalidateQueries({ queryKey: ['detail'] })
      await client.invalidateQueries({ queryKey: ['cards'] })
    })
  return (
    <div className="page">
      <div className="row">
        <h1>Changes & review</h1>
        <Button variant="ghost" onClick={back}>
          <ArrowLeft />
          All tasks
        </Button>
      </div>
      {cards.length ? (
        <select aria-label="Assignment" value={task} onChange={(e) => select(e.target.value)}>
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      ) : (
        <Empty>Changes and review evidence will appear here when your first task starts.</Empty>
      )}
      {detail && (
        <>
          <StopTasks cards={detail.cards} />
          {!detail.review && <ReviewCoverage pr={detail.comparison} />}
          {detail.review && <ReviewReport task={task} detail={detail} openReview={openReview} />}
          <Delivery task={task} detail={detail} key={task + detail.deliveryPlan?.digest} />
          {detail.quality && <QualityPanel quality={detail.quality} stale={detail.stale} />}
          <div className="box">
            {detail.rework && <Rework key={detail.rework.run} detail={detail} action={action} />}
            <details open={!detail.review || detail.cards.some((c) => c.status === 'running')}>
              <summary>
                Agent activity · {detail.cards.length}{' '}
                {detail.cards.length === 1 ? 'assignment' : 'assignments'}
              </summary>
              <div className="row mt-3">
                <h3>{pretty(detail.workflow)}</h3>
                <span className="tag">
                  {detail.branch || 'Read-only snapshot'} · {detail.head.slice(0, 9)}
                </span>
              </div>
              {detail.comparison?.verification === 'mcp-revisions' && (
                <p className="mt-2">
                  PR #{detail.comparison.prId} · {detail.comparison.files} files · Revisions verified via
                  Atlassian MCP · Git comparison
                </p>
              )}
              {detail.previousReview && (
                <p className="mt-2">
                  PR #{detail.comparison?.prId} · {detail.previousReview.titles.length} prior findings ·{' '}
                  {detail.previousReview.files} files changed since{' '}
                  {detail.previousReview.revision.slice(0, 8)}
                </p>
              )}
              <AgentTimeline detail={detail} />
            </details>
            {!!detail.models?.length && (
              <details className="mt-4">
                <summary>Model history · {detail.models.length}</summary>
                {detail.models.map((item, i) => (
                  <div className="hand" key={i}>
                    <strong>
                      {roleName(item.role)} · {item.actual || item.model} · {item.effort}
                    </strong>
                    <div>
                      <Stamp at={item.at} />
                    </div>
                    <p>
                      {item.reason}
                      {item.duration != null ? ' · ' + item.duration + 's' : ''}
                      {item.tokens != null ? ' · ' + item.tokens.toLocaleString() + ' tokens' : ''}
                    </p>
                    {item.actual && item.actual !== item.model && (
                      <p className="warning">
                        Requested {item.model}. Runtime reported {item.actual}.
                      </p>
                    )}
                    {item.error && <p className="warning">{item.error}</p>}
                  </div>
                ))}
              </details>
            )}
            {!!detail.checkpoints.length && (
              <details className="mt-4">
                <summary>Work notes · {detail.checkpoints.length}</summary>
                {detail.checkpoints.map((p, i) => (
                  <div className="hand" key={i}>
                    <strong>{roleName(p.role)}</strong> <Stamp at={p.at} />
                    <p>{p.note}</p>
                  </div>
                ))}
              </details>
            )}
            {blocked && detail.needsComparison && (
              <p className="warning">
                This snapshot has no verified comparison. Reopen the review in chat and request a fresh PR
                snapshot.
              </p>
            )}
            {blocked && !detail.needsComparison && (
              <div className="inset">
                <h3>
                  {detail.rework
                    ? 'Clarify for ' + roleName(blocked.role) + ' instead'
                    : 'Resume ' + roleName(blocked.role)}
                </h3>
                {blocked.stopped && <p>Stopped by you. Your files and checkpoints are preserved.</p>}
                <textarea
                  value={answer}
                  placeholder="Add clarification or describe what changed…"
                  onChange={(e) => setAnswer(e.target.value)}
                  maxLength={1200}
                />
                <Button onClick={() => (detail.write ? setConfirm(true) : resume())}>
                  {detail.rework ? 'Resume ' + roleName(blocked.role) + ' only' : 'Resume assignment'}
                </Button>
              </div>
            )}
            {confirm && (
              <Modal
                title={
                  blocked?.role === 'reviewer' && detail.mergeComparison
                    ? 'Resume independent review?'
                    : 'Resume implementation?'
                }
                close={() => setConfirm(false)}
              >
                {blocked?.role === 'reviewer' && detail.mergeComparison ? (
                  <p>Resume Code Review on this commit. Publishing requires separate confirmation.</p>
                ) : (
                  <p>
                    Developer has full host access, including the network, files and Git credentials.
                    {detail.push ? ' Reviewed delivery to origin is enabled.' : ''}
                  </p>
                )}
                <Button className="mt-4" onClick={resume}>
                  Confirm resume
                </Button>
              </Modal>
            )}
          </div>
          <h2>Verification</h2>
          <div className="box">
            {detail.stale && (
              <p className="warning flex gap-2">
                <ShieldAlert size={18} />
                Candidate changed. Previous evidence is stale.
              </p>
            )}
            {!detail.required.length && <p>No registered checks. Approval is blocked.</p>}
            {detail.required.map((name) => {
              const r = detail.results[name]
              return (
                <div key={name} className="py-2">
                  <div className="row">
                    <span>
                      {name} {r?.selected != null && '· ' + r.selected + ' tests'}
                    </span>
                    <Badge status={r?.outcome || 'missing'} />
                  </div>
                  <Stamp at={r?.at} label="Checked" />
                  {r && <CheckSummary receipt={r} />}
                  {r && (
                    <details>
                      <summary>
                        {roleName(r.role)} · {r.fingerprint.slice(0, 12)}
                      </summary>
                      <pre>{r.command}</pre>
                    </details>
                  )}
                </div>
              )
            })}
            {!detail.review && (
              <p className="mt-3">
                Independent review · {detail.approval ? 'Approved' : 'No current approval'} ·{' '}
                {detail.corrections} corrections
              </p>
            )}
            {!detail.review &&
              detail.approval &&
              ['business', 'documentation', 'implementation', 'consumers'].map((k) => (
                <p key={k}>
                  {pretty(k)} · {detail.approval?.[k]}
                </p>
              ))}
            <p>
              Delivery ·{' '}
              {detail.delivery?.status ||
                (detail.mergeComparison
                  ? 'Manual confirmation required after review'
                  : detail.push
                    ? 'Pending review'
                    : 'Local only')}{' '}
              {detail.delivery?.commit?.slice(0, 10)} {detail.delivery?.error}
            </p>
            <Stamp at={detail.delivery?.at} label="Delivery" />
            {detail.commits.map((s) => (
              <pre key={s}>{s}</pre>
            ))}
          </div>
          <h2>Changed files · {detail.files.length}</h2>
          {!!detail.files.length && (
            <>
              <select aria-label="Changed file" value={file} onChange={(e) => setFile(e.target.value)}>
                <option value="">Select a file to inspect</option>
                {detail.files.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
              {file &&
                (diff.error ? (
                  <Empty>{diff.error.message}</Empty>
                ) : diff.data ? (
                  <Suspense fallback={<LoaderCircle className="spin" />}>
                    <Diff light={light} file={diff.data} />
                  </Suspense>
                ) : (
                  <LoaderCircle className="spin" />
                ))}
            </>
          )}
        </>
      )}
    </div>
  )
}
