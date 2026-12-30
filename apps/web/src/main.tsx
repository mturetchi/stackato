import { ConversationHistory, ConversationRow, RemoveConversation } from './Conversations'
import { ReviewBenchmark } from './ReviewBenchmark'
import { Metrics } from './Metrics'
import { defaultScope } from '../../../packages/contracts/metrics'
import { StopTasks } from './Stop'
import { AgentTimeline } from './RunActivity'
import { Notifications } from './Notifications'
import { PullRequests } from './PullRequests'
import type { PullRequest } from '../../../packages/contracts/index'
import { chatTurns } from './timeline'
import { useTranscript } from './useTranscript'
import { ReviewCoverage, ReviewReport } from './Review'
import { Delivery } from './Delivery'
import { canOfferPush } from '../../../packages/contracts/delivery'
import { createRoot } from 'react-dom/client'
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import Markdown from 'react-markdown'
import {
  ChartNoAxesCombined,
  FlaskConical,
  ArrowUp,
  Square,
  ArrowUpRight,
  ArrowRight,
  Bug,
  ChevronDown,
  Check,
  CircleAlert,
  ArrowDown,
  Database,
  FolderGit2,
  GitBranch,
  GitMerge,
  GitPullRequest,
  History,
  LayoutGrid,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Moon,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Users,
  Workflow,
  X,
  Activity,
  Columns3,
} from 'lucide-react'
import {
  api,
  CheckSummary,
  Modal,
  Button,
  Tool,
  Glyph,
  Artwork,
  pretty,
  roleName,
  teamRoles,
  teamReady,
  Badge,
  Empty,
  Stamp,
  type Agent,
  type Card,
  type Project,
  type Conversation,
  type Detail,
  type Thread,
  type RequestRow,
} from './ui'
import { AgentList, Settings, Team, Memory, Board, TaskPage, Rework, type Action } from './Panels'
import '@fontsource-variable/inter'
import { Projects } from './Projects'
import './style.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
const conflictPrompt = 'Resolve merge conflicts for this pull request.'
const reviewPrompt = 'Review this pull request against the business rules, documentation and tests.'
const prompts = [
  [Bug, 'Investigate a bug', 'Trace unexpected behavior', 'Investigate why '],
  [
    GitPullRequest,
    'Review code',
    'Select a PR or local changes',
    'Review the latest changes in my local checkout against the business rules, documentation and tests.',
  ],
  [Lightbulb, 'Plan a feature', 'Map requirements and impact', 'Plan a feature to '],
  [
    ListChecks,
    'Run verification',
    'Validate the current build',
    'Verify the current build using the registered checks.',
  ],
  [GitMerge, 'Resolve merge conflicts', 'Choose a PR and reconcile both branches', conflictPrompt],
] as const
const nav = [
  ['chat', 'Chat', MessageSquare],
  ['tasks', 'Tasks', Columns3],
  ['changes', 'Changes', GitPullRequest],
  ['agents', 'Agents', Users],
  ['metrics', 'Metrics', ChartNoAxesCombined],
  ['benchmark', 'Review benchmark', FlaskConical],
  ['memory', 'Memory', Database],
] as const
type Page =
  'chat' | 'tasks' | 'changes' | 'agents' | 'memory' | 'metrics' | 'benchmark' | 'settings' | 'projects'

function Welcome({
  name,
  choose,
  review,
}: {
  name: string
  review: (action: 'review' | 'conflict') => void
  choose: (text: string) => void
}) {
  return (
    <div className="welcome">
      <Artwork />
      <h1>What can I help with?</h1>
      <p>
        Describe a task for <strong>{name}</strong>. I’ll coordinate the agents.
      </p>
      <div className="suggestions">
        {prompts.map(([Icon, title, subtitle, text]) => (
          <button
            key={title}
            onClick={() =>
              Icon === GitPullRequest
                ? review('review')
                : Icon === GitMerge
                  ? review('conflict')
                  : choose(text)
            }
          >
            <span className="mini">
              <Icon size={18} strokeWidth={1.8} />
            </span>
            <span>
              {title}
              <small>{subtitle}</small>
            </span>
            <ArrowUpRight size={15} />
          </button>
        ))}
      </div>
    </div>
  )
}
function Preview({
  row,
  linked,
  cards,
  reload,
  detail,
  action,
  inspect,
  settings,
}: {
  row: RequestRow
  linked: boolean
  cards: Card[]
  reload: () => void
  detail?: Detail
  action: Action
  inspect: (key: string) => void
  settings: () => void
}) {
  const { plan, stage } = row
  const source = plan.fix?.sameBranch ? plan.fix.source : undefined
  const comparison = detail?.comparison
  const prFailure = stage === 'review-error' || !!row.retryPr
  const legacyMcpFailure =
    prFailure &&
    row.error === 'Atlassian MCP · Connect Atlassian in Settings, complete browser consent and retry.'
  const retry = prFailure || stage === 'setup'
  const blocked = cards.find((c) => c.status === 'blocked' || c.status === 'triage')
  const [confirmMerge, setConfirmMerge] = useState(false)
  const resumeMerge =
    plan.fix?.merge &&
    source &&
    plan.write &&
    detail?.write &&
    detail.workflow === 'task' &&
    detail.head === plan.fix.head &&
    detail.branch === source &&
    !detail.stale &&
    blocked?.role === 'orchestrator' &&
    blocked.status === 'blocked' &&
    !blocked.stopped &&
    blocked.id === row.card
  const resumeReview =
    blocked?.role === 'reviewer' &&
    blocked.status === 'blocked' &&
    !blocked.stopped &&
    !plan.write &&
    detail?.comparison &&
    !detail.write &&
    !detail.push &&
    !detail.stale &&
    !detail.needsComparison &&
    (detail.preliminary?.length ||
      detail.required.some((name) => {
        const check = detail.results[name]
        return check?.role === 'reviewer' && check.outcome !== 'passed'
      }))
  const status = blocked
    ? blocked.stopped
      ? 'stopped'
      : blocked.status
    : cards.length && cards.every((c) => c.status === 'done')
      ? 'done'
      : cards.find((c) => c.status === 'running')
        ? 'running'
        : stage
  const [push, setPush] = useState(false)
  const [busy, setBusy] = useState(false)
  const prior =
    blocked?.status === 'blocked' && !blocked.stopped && detail?.needsComparison && !plan.write
      ? row.priorReview
      : undefined
  function startFreshReview() {
    if (busy || !prior) return
    setBusy(true)
    action(async () => {
      try {
        const next = await api('tasks/' + prior.card + '/review-again', { confirm: true })
        await Promise.all(
          [['thread', next.conversation], ['conversations'], ['cards']].map((queryKey) =>
            client.invalidateQueries({ queryKey }),
          ),
        )
      } finally {
        setBusy(false)
      }
    })
  }
  function continueTask() {
    if (busy || !blocked || (!resumeReview && !(resumeMerge && confirmMerge))) return
    setBusy(true)
    action(async () => {
      try {
        await api('tasks/' + blocked.id + '/resume', {
          allowWrite: !!resumeMerge,
          push: !!(resumeMerge && detail?.push),
        })
        setConfirmMerge(false)
        await Promise.all(
          ['detail', 'cards', 'conversations'].map((key) => client.invalidateQueries({ queryKey: [key] })),
        )
      } finally {
        setBusy(false)
      }
    })
  }
  function prepareFix() {
    if (busy) return
    setBusy(true)
    action(async () => {
      try {
        await api('tasks/' + row.id + '/prepare-fix', {})
        await client.invalidateQueries({ queryKey: ['thread'] })
        await client.invalidateQueries({ queryKey: ['conversations'] })
      } finally {
        setBusy(false)
      }
    })
  }
  function submit(allow: boolean) {
    setBusy(true)
    action(async () => {
      try {
        await api('tasks/' + row.id + (retry ? '/retry' : '/confirm'), {
          ...(retry
            ? { retryPr: row.retryPr }
            : {
                allow,
                prSource: allow ? source : undefined,
                push: plan.push && push,
                ...(!plan.push && allow && push ? { autoPush: true } : {}),
              }),
        })
        await client.invalidateQueries({ queryKey: ['thread'] })
      } finally {
        setBusy(false)
      }
    })
  }
  if (stage === 'stopped')
    return (
      <div>
        {!linked && <p className="whitespace-pre-wrap break-words">{row.text}</p>}
        <p className="text-sm">Stopped by you. No task was started.</p>
      </div>
    )
  if (stage === 'stopping') return row.error ? <p className="warning">{row.error}</p> : null
  if (stage === 'chat' && !row.error) return null
  return (
    <div className="box preview">
      <div className="row">
        <h3>
          {plan.resolveConflicts
            ? 'Resolve merge conflicts'
            : plan.fix?.reported
              ? 'Fix reported defect'
              : plan.fix
                ? 'Fix findings'
                : pretty(plan.suggested)}
        </h3>
        <Badge
          status={
            stage === 'confirm' ? 'confirmation required' : prFailure ? 'PR preparation failed' : status
          }
        />
      </div>
      <Stamp at={row.at} label="Requested" />
      {!linked && <p className="mt-2 whitespace-pre-wrap break-words">{row.text}</p>}
      {prFailure && !row.card && <p className="mt-2">Review did not start. No Kanban card was created.</p>}
      {!plan.chatModel && plan.engine === 'codex' && <p className="text-xs">Codex Native</p>}
      {plan.chatModel && (
        <p className="text-xs">
          {plan.engine === 'codex' ? 'Codex Native' : 'Hermes'} · {roleName('orchestrator')} ·{' '}
          {plan.chatModel.model} · {plan.chatModel.effort} · {plan.chatModel.reason}
        </p>
      )}
      <p className="my-2">
        {row.card ? 'Workflow' : 'Proposed team'} · {plan.roles.map(roleName).join(' → ')}
      </p>
      <p>
        {source
          ? 'Isolated checkout · Edits and commits'
          : plan.write
            ? 'New Git worktree · Edits and commits'
            : 'Read-only investigation'}{' '}
        ·{' '}
        {comparison
          ? 'Atlassian MCP · PR #' +
            comparison.prId +
            ' · ' +
            comparison.source +
            ' → ' +
            comparison.destination +
            ' · ' +
            comparison.files +
            ' files'
          : plan.target || row.retryPr
            ? 'Atlassian MCP · PR #' + (plan.target?.prId ?? row.retryPr)
            : plan.fix
              ? 'PR #' +
                plan.fix.target.prId +
                ' · ' +
                (plan.fix.merged ? 'Merged · ' + plan.fix.destination : plan.fix.source) +
                ' at ' +
                plan.fix.head.slice(0, 9)
              : plan.head.slice(0, 9)}
      </p>
      {plan.fix?.merge ? (
        <div className="mt-2 break-words">
          <p>
            Merge <strong>{plan.fix.destination}</strong> at {plan.fix.destinationHead?.slice(0, 9)} into{' '}
            <strong>{source}</strong> at {plan.fix.head.slice(0, 9)}. The PR stays open. The destination
            branch will not change.
          </p>
          <details className="mt-2" open={stage === 'confirm'}>
            <summary>Conflicted files · {plan.fix.conflicts?.length}</summary>
            <ul className="max-h-40 overflow-auto py-1 font-mono text-xs">
              {plan.fix.conflicts?.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          </details>
        </div>
      ) : (
        plan.fix && (
          <p className="break-all">
            {plan.fix.reported
              ? 'One user-reported defect. '
              : plan.fix.count + ' review findings attached. '}
            {plan.fix.merged ? (
              <>
                Developer will work on a new local branch from <strong>{plan.fix.destination}</strong>. No
                push authorized.
              </>
            ) : source ? (
              <>
                Developer commits on <strong>{source}</strong>. Pushing updates PR #{plan.fix.target.prId}.
              </>
            ) : (
              'The original PR branch stays unchanged.'
            )}
          </p>
        )
      )}
      {detail?.delivery?.status === 'pushed' ? null : detail?.mergeComparison || detail?.mergeReview ? (
        <p>Automatic push paused. Publishing requires independent approval and a separate confirmation.</p>
      ) : (
        (plan.autoPush || plan.push) &&
        ['ready', 'launching', 'assigned', 'setup'].includes(stage) && (
          <p>
            Automatic push authorized for {source ? 'origin/' + source : 'the task branch'} after independent
            approval.
          </p>
        )
      )}
      <ReviewCoverage pr={comparison} />
      {comparison?.verification === 'mcp-revisions' && (
        <p>
          Large PR · Revisions verified through Atlassian MCP · Git diff{' '}
          {Math.ceil((comparison.bytes || 0) / 1048576)} MiB
        </p>
      )}
      {stage === 'launching' && plan.target && (
        <p>Verifying the PR revisions and preparing the Git comparison…</p>
      )}
      {stage === 'confirm' && (
        <>
          {plan.fix && (
            <p className="mt-2">Ready for confirmation. No need to change settings or resend your request.</p>
          )}
          <p className="warning mt-3">
            Developer will have full host access, including files outside the repository, the network and Git
            credentials.
          </p>
          {!plan.fix?.merged && (plan.push || (plan.write && canOfferPush(row.text))) && (
            <label className="flex items-center gap-2 mt-3">
              <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
              {source ? (
                <span className="break-all">
                  Automatically update PR #{plan.fix?.target.prId} on <strong>origin/{source}</strong> after
                  independent approval
                </span>
              ) : (
                'Allow push to origin automatically after independent approval (separate task branch)'
              )}
            </label>
          )}
          <div className="flex gap-2 mt-4">
            <Button disabled={busy || (plan.push && !push)} onClick={() => submit(true)}>
              Confirm implementation
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => submit(false)}>
              Decline
            </Button>
          </div>
        </>
      )}
      {detail?.rework && <Rework key={detail.rework.run} detail={detail} action={action} />}
      {blocked && !detail?.rework && !detail?.mergeReview && (
        <div className="inset">
          <h3>
            {roleName(blocked.role)} {blocked.stopped ? 'stopped' : 'blocked'}
          </h3>
          {prior ? (
            <>
              <p className="my-2">
                This task used the local checkout. PR #{prior.prId} was reviewed earlier in this chat. Start a
                read-only review of its latest revision with the previous findings.
              </p>
              <Button disabled={busy} onClick={startFreshReview}>
                {busy ? 'Preparing review…' : 'Re-review PR #' + prior.prId}
              </Button>
            </>
          ) : (
            <p className="warning whitespace-pre-wrap">
              {blocked.result || blocked.failure || blocked.comment || 'Open the assignment for details.'}
            </p>
          )}
          {row.canPrepareFix && blocked.role === 'orchestrator' && blocked.status === 'blocked' && (
            <Button disabled={busy} onClick={prepareFix}>
              {busy ? 'Checking PR revision…' : 'Prepare implementation'}
            </Button>
          )}
          {!!detail?.preliminary?.length && (
            <details className="my-3">
              <summary>Preliminary findings · {detail.preliminary.length}</summary>
              <p>Verification is incomplete. These notes cannot be posted to Bitbucket.</p>
              {detail.preliminary.map((f, i) => (
                <details key={i} className="my-2 break-words">
                  <summary>
                    {i + 1}. {f.severity && pretty(f.severity) + ' · '}
                    {f.title}
                  </summary>
                  <code>{f.location}</code>
                  <p>{f.problem}</p>
                  {f.fix && (
                    <p>
                      <strong>Suggested change</strong> {f.fix}
                    </p>
                  )}
                </details>
              ))}
            </details>
          )}
          {plan.write &&
            detail?.required?.map((name) => {
              const check = detail.results[name]
              return check && check.outcome !== 'passed' ? (
                <div key={name} className="mt-3">
                  <div className="row">
                    <b>
                      {name} ·{' '}
                      {check.selected != null ? check.selected.toLocaleString() + ' tests' : 'Verification'}
                    </b>
                    <Badge status={check.outcome} />
                  </div>
                  <CheckSummary receipt={check} />
                </div>
              ) : null
            })}
          {resumeMerge && (
            <>
              <p className="my-2">Recheck both branch tips and continue the pending merge on this card.</p>
              <Button disabled={busy} onClick={() => setConfirmMerge(true)}>
                Resume conflict resolution
              </Button>
              {confirmMerge && (
                <Modal
                  title="Resume conflict resolution?"
                  close={() => {
                    if (!busy) setConfirmMerge(false)
                  }}
                >
                  <p>
                    PR #{plan.fix?.target.prId} · Merge {plan.fix?.destination} into {source} in the existing
                    isolated checkout. Developer has full host access.
                  </p>
                  <p className="my-3">
                    {detail.push
                      ? 'After independent approval, Stackato will push to origin/' + source + '.'
                      : 'No push authorized.'}
                  </p>
                  <Button disabled={busy} onClick={continueTask}>
                    {busy ? 'Checking branches…' : 'Confirm resume'}
                  </Button>
                </Modal>
              )}
            </>
          )}
          {resumeReview ? (
            <>
              <p className="my-2">
                Continue on the same card at {detail.head.slice(0, 8)}. The reviewer will rerun checks and use
                model tokens.
              </p>
              <Button disabled={busy} onClick={continueTask}>
                {busy ? 'Resuming…' : 'Resume review on this snapshot'}
              </Button>
            </>
          ) : (
            !blocked.stopped &&
            !prior &&
            !row.canPrepareFix &&
            !plan.write &&
            (plan.target || /\b(?:PR|pull[ -]requests?)\b/i.test(row.text)) && (
              <Button variant="secondary" onClick={reload}>
                Load request for a fresh review
              </Button>
            )
          )}
        </div>
      )}
      {row.retryPr ? (
        <p className="mt-2">
          PR #{row.retryPr} identified. Retry with the original instructions and the latest revision.
        </p>
      ) : (
        row.error && (
          <p className="warning mt-2">
            {legacyMcpFailure
              ? 'Atlassian MCP could not load the PR. Retry first. If the problem persists, check the connection in Settings.'
              : row.error ===
                  'The PR includes changes missing from the filtered workspace. A complete review is unavailable.'
                ? 'The previous snapshot was incomplete. Retry to rebuild it with the current project rules for tracked configuration and ignored files.'
                : row.error}
          </p>
        )
      )}
      {retry && (
        <div className="flex gap-2 mt-3">
          {!prFailure && <Button onClick={settings}>Open setup</Button>}
          <Button variant="secondary" disabled={busy} onClick={() => submit(true)}>
            {row.retryPr ? 'Retry review of PR #' + row.retryPr : 'Retry'}
          </Button>
        </div>
      )}
      <StopTasks cards={cards} />
      {row.card && (
        <Button size="sm" variant="secondary" className="mt-3" onClick={() => inspect(row.card!)}>
          View assignment <ArrowRight />
        </Button>
      )}
    </div>
  )
}
function App({ prefs }: { prefs: any }) {
  const [project, setProject] = useState<string>(prefs.project || '')
  const [conversation, setConversation] = useState<string>(prefs.conversation || '')
  const [page, setPage] = useState<Page>(() => (location.pathname === '/benchmark' ? 'benchmark' : 'chat'))
  useEffect(() => {
    const route = page === 'benchmark' ? '/benchmark' : '/'
    if (location.pathname !== route) window.history.replaceState(null, '', route)
  }, [page])
  const [metricScope, setMetricScope] = useState(defaultScope)
  const [role, setRole] = useState('orchestrator')
  const [light, setLight] = useState(prefs.theme === 'light')
  const [left, setLeft] = useState(window.innerWidth >= 850)
  const [right, setRight] = useState(window.innerWidth >= 1120)
  const globalPage = page === 'metrics' || page === 'benchmark'
  const showActivity = right && !globalPage
  const [history, setHistory] = useState(false)
  const [picker, setPicker] = useState(false)
  const [removing, setRemoving] = useState<Conversation | null>(null)
  const [error, setError] = useState('')
  const [chosen, setChosen] = useState('')
  const [jump, setJump] = useState('')
  const [mode, setMode] = useState('auto')
  const [draft, setDraft] = useState('')
  const [prOpen, setPrOpen] = useState<false | 'review' | 'conflict'>(false)
  const [pr, setPr] = useState<(PullRequest & { resolve?: boolean }) | null>(null)
  const [engine, setEngine] = useState<'hermes' | 'codex'>(() =>
    localStorage.getItem('stackato.engine') === 'codex' ? 'codex' : 'hermes',
  )
  const request = pr
    ? (draft.trim() || (pr.resolve ? conflictPrompt : reviewPrompt)) + '\n' + pr.url
    : draft.trim()
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(request), 350)
    return () => clearTimeout(timer)
  }, [request])
  const showPreview = !!debounced && debounced === request && mode !== 'chat' && page === 'chat'
  const proposal = useQuery({
    queryKey: ['preview', project, conversation, mode, debounced],
    enabled: showPreview,
    gcTime: 0,
    queryFn: () =>
      api<RequestRow['plan']>('projects/' + project + '/preview', {
        text: debounced,
        conversation: conversation || undefined,
        mode,
      }),
  })
  const preview = showPreview ? proposal.data : null
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<{ id: string; conv: string; text: string; mode: string; engine: string } | null>(
    null,
  )
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => api<Project[]>('projects'),
    refetchOnWindowFocus: true,
    refetchInterval: 30000,
  })
  const list = [...(projects.data || [])].sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { numeric: true }),
  )
  const selected = list.find((p) => p.id === project)
  useEffect(() => {
    if (!projects.data) return
    if (metricScope.project && !list.some((p) => p.id === metricScope.project))
      setMetricScope((scope) => ({ ...scope, project: '' }))
    if (selected) return
    if (!project && !conversation && !list.length) {
      if (page === 'chat') setPage('projects')
      return
    }
    const next = list[0]?.id || ''
    setProject(next)
    setConversation('')
    setChosen('')
    setDraft('')
    setPr(null)
    setPrOpen(false)
    setHistory(false)
    pending.current = null
    save({ project: next, conversation: null })
    if (!globalPage && (!next || (project && !['projects', 'settings', 'agents'].includes(page))))
      setPage('projects')
  }, [projects.data, project, metricScope.project])
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: () => api<Agent[]>('agents'),
    refetchInterval: 35000,
  })
  const health = useQuery({ queryKey: ['health'], queryFn: () => api('health'), refetchInterval: 45000 })
  const conversations = useQuery({
    queryKey: ['conversations'],
    queryFn: () => api<Conversation[]>('conversations'),
    refetchOnWindowFocus: true,
    refetchInterval: 4000,
  })
  const projectChats = (conversations.data || []).filter((c) => c.project === project)
  const cards = useQuery({
    queryKey: ['cards', project],
    enabled: !!selected,
    queryFn: () => api<Card[]>('projects/' + project + '/tasks'),
    refetchInterval: conversation ? 20000 : 6000,
  })
  const board = cards.data || []
  const thread = useQuery({
    queryKey: ['thread', conversation],
    queryFn: () => api<Thread>('conversations/' + conversation),
    enabled: !!selected && !!conversation,
  })
  const data = thread.data
  const chat = useTranscript(conversation, page === 'chat', !!data)
  const turn = data?.requests.find((r) => r.active) ?? data?.requests.findLast((r) => r.stage === 'ready')
  const active = !!turn?.active
  const [stopping, setStopping] = useState('')
  const stoppingTurn = !!turn && (stopping === turn.id || (turn.stage === 'stopping' && !turn.error))
  function stopReply() {
    if (!turn || stoppingTurn) return
    setStopping(turn.id)
    action(async () => {
      try {
        await api('conversations/' + conversation + '/stop', { request: turn.id })
      } finally {
        setStopping('')
        await client.invalidateQueries({ queryKey: ['thread', conversation] })
        await client.invalidateQueries({ queryKey: ['conversations'] })
      }
    })
  }
  const latest = data?.requests.findLast(
    (r) => !['stopping', 'stopped'].includes(r.stage) && (r.stage !== 'chat' || r.error),
  )
  const current = latest?.card
  const key = page === 'changes' ? chosen || current || board[0]?.id || '' : current || ''
  const details = useQuery({
    queryKey: ['detail', key],
    queryFn: () => api<Detail>('tasks/' + key),
    enabled: !!key && (page === 'chat' || page === 'changes'),
    refetchOnWindowFocus: true,
    refetchInterval: (q) => {
      const task = q.state.data
      if (task?.mergeComparison?.status === 'running') return 5000
      if (task?.cards.some((c) => ['ready', 'review', 'running'].includes(c.status))) return 5000
      // Hermes can write the final token counters after the card completes.
      return task?.models?.some((m) => m.ended && Date.now() - m.ended < 60000) ? 15000 : false
    },
  })
  const detail = details.data
  const staff = agents.data || []
  const setup = teamRoles.filter((role) => teamReady(staff, role)).length
  const attention = staff.find((a) => !a.ready) || staff.find((a) => !a.auth)
  const issue =
    error ||
    projects.error?.message ||
    conversations.error?.message ||
    agents.error?.message ||
    cards.error?.message ||
    (page === 'chat' ? thread.error?.message : '') ||
    ((page === 'changes' || page === 'chat') && key ? details.error?.message : '')
  const action: Action = async (fn) => {
    setError('')
    try {
      await fn()
    } catch (e: any) {
      setError(e.message)
    }
  }
  function save(p: any) {
    void api('preferences', p).catch((e) => setError(e.message))
  }
  function toggle() {
    save({ theme: light ? 'dark' : 'light' })
    setLight(!light)
  }
  function go(to: Page) {
    if (to === 'chat') chat.position(true)
    setPage(to)
    setError('')
    setPicker(false)
    setPrOpen(false)
    if (window.innerWidth < 850) setLeft(false)
    if (window.innerWidth < 1120) setRight(false)
  }
  function select(p: string, c = '') {
    setJump('')
    setProject(p)
    setConversation(c)
    setChosen('')
    setHistory(false)
    go('chat')
    setDraft('')
    setPr(null)
    pending.current = null
    save({ project: p, conversation: c || null })
  }
  function removed(id: string) {
    if (id !== conversation) return
    pending.current = null
    setConversation('')
    setChosen('')
    setDraft('')
    setPr(null)
    client.removeQueries({ queryKey: ['thread', id] })
  }
  function configure(name = 'orchestrator') {
    setRole(name)
    go('settings')
  }
  function inspect(id: string) {
    setChosen(id)
    go('changes')
  }
  function openReview(id: string) {
    if (conversation !== id) select(project, id)
    else go('chat')
    for (const key of [['conversations'], ['thread', id], ['cards', project]])
      void client.invalidateQueries({ queryKey: key })
  }
  function choose(text: string) {
    setPr(null)
    setPrOpen(false)
    setDraft(text)
    requestAnimationFrame(() => input.current?.focus())
  }
  function send() {
    if (sending || active || !request) return
    if (request.length > 10000) {
      setError('Shorten the request to fit the pull request link.')
      return
    }
    if (pr?.resolve && mode !== 'chat' && !preview?.resolveConflicts && !proposal.error) {
      setError('Start your request with “Resolve merge conflicts” and wait for the preview.')
      return
    }
    if (showPreview && proposal.error) {
      setError(proposal.error.message)
      return
    }
    const text = request
    const req =
      pending.current?.text === text && pending.current.mode === mode && pending.current.engine === engine
        ? pending.current
        : { id: crypto.randomUUID(), conv: conversation || crypto.randomUUID(), text, mode, engine }
    chat.position(true)
    pending.current = req
    setSending(true)
    action(async () => {
      try {
        if (!conversation) await api('conversations', { id: req.conv, project })
        await api('conversations/' + req.conv + '/messages', { id: req.id, mode, text, engine })
        if (pending.current === req) {
          setConversation(req.conv)
          save({ conversation: req.conv, project })
          pending.current = null
          setDraft('')
          setPr(null)
        }
        void client.invalidateQueries({ queryKey: ['conversations'] })
        void client.invalidateQueries({ queryKey: ['thread', req.conv] })
      } finally {
        if (!setup || attention) {
          void client.invalidateQueries({ queryKey: ['agents'] })
          void client.invalidateQueries({ queryKey: ['health'] })
        }
        setSending(false)
      }
    })
  }
  useEffect(() => {
    if (!conversation || !selected) return
    const events = new EventSource('/api/conversations/' + conversation + '/events')
    events.onmessage = (e) => {
      const event = JSON.parse(e.data)
      if (event.kind === 'removed') {
        events.close()
        removed(conversation)
        void client.invalidateQueries({ queryKey: ['conversations'] })
        return
      }
      if (event.kind === 'stream')
        client.setQueryData<Thread>(['thread', conversation], (d) =>
          d ? { ...d, stream: event.stream, tool: event.tool } : d,
        )
      if (event.kind === 'refresh') {
        void client.invalidateQueries({ queryKey: ['thread', conversation] })
        void client.invalidateQueries({ queryKey: ['conversations'] })
      }
      if (['refresh', 'board'].includes(event.kind)) {
        void client.invalidateQueries({ queryKey: ['cards', project] })
        void client.invalidateQueries({ queryKey: ['detail'] })
      }
    }
    return () => events.close()
  }, [conversation, project, selected?.id])
  useLayoutEffect(() => {
    if (jump && chat.focusRequest(jump)) setJump('')
  }, [jump, page, data])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (!removing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setHistory(true)
      }
      if (e.key === 'Escape') {
        setPicker(false)
        if (window.innerWidth < 1120) setRight(false)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  const projectItems = list.map((p) => (
    <button
      title={p.name}
      key={p.id}
      className={'nav ' + (project === p.id ? 'project-on' : '')}
      onClick={() => select(p.id)}
    >
      <Glyph name={p.id} small />
      <span className="truncate">{p.name}</span>
      {p.id === project && <i className="point" />}
    </button>
  ))
  const openHistory = () => setHistory(true)
  const activeCount = board.filter((x) => x.status === 'running').length

  function body(): ReactNode {
    if (!projects.data && page === 'chat') return <div className="page">Loading projects…</div>
    if (page === 'benchmark')
      return <ReviewBenchmark projects={list} project={project} openSettings={() => configure()} />
    if (page === 'metrics')
      return (
        <Metrics
          projects={list}
          scope={metricScope}
          setScope={setMetricScope}
          open={(key) => {
            const target = key.split('~')[0]
            if (target !== project) {
              if (request && !window.confirm('Discard your current draft and open this assignment?')) return
              select(target)
            }
            inspect(key)
          }}
        />
      )
    if (page === 'projects' || (projects.data && !selected && !['settings', 'agents'].includes(page)))
      return <Projects list={list} select={select} />
    if (page === 'tasks') return <Board cards={board} select={inspect} />
    if (page === 'agents')
      return (
        <Team
          project={project}
          qualityName={selected?.quality ? selected.name : undefined}
          agents={staff}
          cards={board}
          open={configure}
        />
      )
    if (page === 'settings')
      return (
        <Settings
          agents={staff}
          role={role}
          setRole={setRole}
          light={light}
          toggle={toggle}
          action={action}
          health={health.data}
        />
      )
    if (page === 'memory') return <Memory key={project} id={project} action={action} />
    if (page === 'changes')
      return (
        <TaskPage
          key={key}
          cards={board}
          task={key}
          detail={detail}
          select={inspect}
          openReview={openReview}
          light={light}
          action={action}
          back={() => go('tasks')}
        />
      )
    return (
      <>
        <div className="transcript" ref={chat.viewport}>
          {!conversation ? (
            <Welcome name={selected?.name || project} choose={choose} review={setPrOpen} />
          ) : !data ? (
            <Empty>{thread.isPending ? 'Opening conversation…' : 'Conversation unavailable'}</Empty>
          ) : (
            <div className="messages" ref={chat.messages}>
              {chatTurns(data).map(({ messages, request: r }, index) => {
                const result = r?.card && r.card === key ? detail : undefined
                if (r && data.requests.some((next) => next.plan.replaces === r.id))
                  return (
                    <details key={r.id} className="chat-turn" id={'request-' + r.id}>
                      <summary>Previous read-only request · Replaced by an implementation proposal</summary>
                      <p className="whitespace-pre-wrap">{r.text}</p>
                      {r.card && (
                        <Button variant="secondary" onClick={() => inspect(r.card!)}>
                          View original assignment
                        </Button>
                      )}
                    </details>
                  )
                return (
                  <section
                    className="chat-turn"
                    id={r && 'request-' + r.id}
                    key={r?.id ?? 'transcript-' + index}
                  >
                    {messages.map((m, i) => {
                      const body = (
                        <Markdown
                          skipHtml
                          components={{
                            img: () => null,
                            a: ({ href, children }) =>
                              /^https?:/.test(href || '') ? (
                                <a target="_blank" rel="noreferrer" href={href}>
                                  {children}
                                </a>
                              ) : (
                                <>{children}</>
                              ),
                          }}
                        >
                          {m.text}
                        </Markdown>
                      )
                      return (
                        <div key={i} className={'message ' + m.role}>
                          {m.role === 'assistant' && (
                            <h3>
                              <Glyph name="orchestrator" small /> {roleName('orchestrator')}
                              {r?.plan.engine === 'codex' && (
                                <span className="text-xs font-normal text-muted">Codex Native</span>
                              )}
                            </h3>
                          )}
                          {m.role === 'assistant' &&
                          (r?.stage === 'review-error' ||
                            r?.retryPr ||
                            r?.priorReview ||
                            r?.plan.fix ||
                            (r?.plan.target && r.card)) ? (
                            <details>
                              <summary>
                                {r?.plan.fix
                                  ? 'Original reply before confirmation'
                                  : 'Original reply before scheduling'}
                              </summary>
                              {body}
                            </details>
                          ) : (
                            body
                          )}
                          <Stamp at={m.at} />
                        </div>
                      )
                    })}
                    {r?.active === 1 && (
                      <div className="message assistant">
                        <h3>
                          <LoaderCircle className="spin" />{' '}
                          {data.tool ? 'Coordinating agents' : roleName('orchestrator')}
                        </h3>
                        {r.plan.fix ? 'Preparing confirmation…' : data.stream}
                      </div>
                    )}
                    {r && !result?.review && (
                      <Preview
                        row={r}
                        linked={!!messages.length}
                        cards={result?.cards ?? (r.card ? board.filter((c) => c.root === r.card) : [])}
                        detail={result}
                        reload={() => {
                          setMode('task')
                          choose(r.text)
                        }}
                        action={action}
                        inspect={inspect}
                        settings={() => configure(attention?.role)}
                      />
                    )}
                    {result?.review && (
                      <>
                        <ReviewReport task={key} detail={result} key={key} openReview={openReview} />
                        <Button variant="secondary" size="sm" onClick={() => inspect(key)}>
                          View assignment <ArrowRight />
                        </Button>
                        {result.comparison &&
                          result.review.current &&
                          !result.stale &&
                          !result.write &&
                          result.cards.every((card) => card.status === 'done') &&
                          result.review.findings.length > 0 && (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="ml-2"
                              disabled={!!active || sending || !!draft}
                              onClick={() => {
                                setMode('auto')
                                chat.position(true)
                                choose('Please fix these review findings.')
                              }}
                            >
                              Fix findings
                            </Button>
                          )}
                      </>
                    )}
                    {result && (
                      <Delivery task={key} detail={result} key={key + result.deliveryPlan?.digest} />
                    )}
                    {!result?.review &&
                      result?.cards.at(-1)?.result &&
                      result.cards.every((c) => c.status === 'done') && (
                        <div className="box">
                          <h3>Assignment report</h3>
                          <Stamp at={result.cards.at(-1)?.ended} />
                          <p className="whitespace-pre-wrap mt-3">{result.cards.at(-1)?.result}</p>
                        </div>
                      )}
                  </section>
                )
              })}
            </div>
          )}
        </div>
        <div className="composer-wrap">
          <div className="composer">
            {showPreview && proposal.error && (
              <div className="warning px-4 pt-3 text-xs">
                {proposal.error.message}
                {proposal.error.message.startsWith('Choose a pull request') && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="ml-2"
                    onClick={() =>
                      setPrOpen(proposal.error.message.includes('merge conflicts') ? 'conflict' : 'review')
                    }
                  >
                    <GitPullRequest /> Choose PR
                  </Button>
                )}
              </div>
            )}
            {preview && (preview.write || preview.target || mode === 'task') && (
              <div className="px-4 pt-3 text-xs leading-5 opacity-80">
                {preview.resolveConflicts
                  ? 'Resolve merge conflicts · PR #' + preview.conflictTarget?.prId
                  : preview.reportedTarget
                    ? 'Fix reported defect · PR #' + preview.reportedTarget.prId
                    : preview.reviewFix
                      ? 'Fix findings'
                      : pretty(preview.suggested)}{' '}
                · {preview.write ? 'Edits and commits' : 'Read only'}
                {preview.target && ' · Atlassian MCP · PR #' + preview.target.prId + ' · Latest revision'}
                {preview.push ? ' · Reviewed push' : ''}
                {preview.write ? ' · Confirmation required' : ''}
              </div>
            )}
            {pr?.resolve && mode === 'chat' && (
              <div className="px-4 pt-3 text-xs">
                Chat only will discuss the PR without starting work.{' '}
                <button type="button" className="underline" onClick={() => setMode('auto')}>
                  Switch to Auto route
                </button>
              </div>
            )}
            {pr?.resolve && mode !== 'chat' && showPreview && preview && !preview.resolveConflicts && (
              <p className="warning px-4 text-xs">
                Start your request with “Resolve merge conflicts” or remove the attached PR.
              </p>
            )}
            {sending && pr?.resolve && (
              <p role="status" className="px-4 text-xs">
                Checking both branch tips and identifying conflicting files…
              </p>
            )}
            {pr && (
              <div className="pr-selected">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setPrOpen(pr.resolve ? 'conflict' : 'review')}
                  title="Change pull request"
                >
                  <GitPullRequest size={16} />
                  <b>
                    {pr.resolve ? 'Resolve conflicts · ' : ''}#{pr.id}
                  </b>
                  <span className="truncate">{pr.title}</span>
                  <ChevronDown size={14} />
                </button>
                <button
                  aria-label="Remove pull request"
                  disabled={sending}
                  onClick={() => choose(draft === reviewPrompt || draft === conflictPrompt ? '' : draft)}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <textarea
              ref={input}
              maxLength={pr ? 9999 - pr.url.length : 10000}
              placeholder="Ask Stackato to investigate, build, or review…"
              aria-label="Request"
              value={draft}
              disabled={sending}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <div className="row">
              <div className="flex flex-wrap items-center gap-2">
                <label className="mode">
                  <Workflow size={15} />
                  {mode === 'auto' ? 'Auto route' : mode === 'chat' ? 'Chat only' : 'Create task'}
                  <ChevronDown size={13} />
                  <select aria-label="Routing mode" value={mode} onChange={(e) => setMode(e.target.value)}>
                    <option value="auto">Auto route</option>
                    <option value="chat">Chat only</option>
                    <option value="task">Create task</option>
                  </select>
                </label>
                <label
                  className="mode"
                  title="Use this engine for the message and every agent assigned to it"
                >
                  {engine === 'codex' ? 'Codex Native' : 'Hermes'}
                  <ChevronDown size={13} />
                  <select
                    aria-label="Execution engine"
                    value={engine}
                    disabled={sending || active}
                    onChange={(e) => {
                      const next = e.target.value === 'codex' ? 'codex' : 'hermes'
                      setEngine(next)
                      localStorage.setItem('stackato.engine', next)
                    }}
                  >
                    <option value="hermes">Hermes</option>
                    <option value="codex">Codex Native</option>
                  </select>
                </label>
                <span className="permissions">
                  <ShieldCheck size={14} />
                  {mode === 'chat'
                    ? 'No assignments'
                    : pr?.resolve || preview?.resolveConflicts
                      ? 'Confirm before edits'
                      : pr || preview?.target
                        ? 'Read-only review'
                        : 'Ask before edits'}
                </span>
              </div>
              {turn ? (
                <Button variant="secondary" size="sm" disabled={stoppingTurn} onClick={stopReply}>
                  {stoppingTurn ? (
                    <LoaderCircle className="spin" />
                  ) : (
                    <Square size={13} fill="currentColor" />
                  )}
                  {stoppingTurn ? 'Stopping…' : 'Stop'}
                </Button>
              ) : (
                <Button
                  size="icon"
                  className="send"
                  aria-label="Send request"
                  title="Send request"
                  onClick={send}
                  disabled={
                    !request ||
                    sending ||
                    active ||
                    (!!pr?.resolve && mode !== 'chat' && !preview?.resolveConflicts)
                  }
                >
                  {sending ? <LoaderCircle className="spin" /> : <ArrowUp size={19} strokeWidth={2.4} />}
                </Button>
              )}
            </div>
          </div>
          <div className="hint">
            <span>
              <kbd>Enter</kbd> to send
            </span>
            <span>
              <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line
            </span>
          </div>
        </div>
      </>
    )
  }
  return (
    <div className={'shell ' + (light ? 'light' : '')}>
      {(left || showActivity) && (
        <div
          className={'scrim ' + (showActivity ? 'for-right' : '')}
          onClick={() => {
            if (window.innerWidth < 850) setLeft(false)
            setRight(false)
          }}
        />
      )}
      {left && (
        <aside className="sidebar">
          <div className="brand">
            <img src="/stackato.svg" width="26" alt="" />
            <strong>Stackato</strong>
            <span className="ml-auto">
              <Tool icon={PanelLeft} title="Hide sidebar" click={() => setLeft(false)} />
            </span>
          </div>
          <div className="navscroll">
            <Button className="new" disabled={!selected} onClick={() => select(project)}>
              <Plus size={17} /> New request
            </Button>
            {nav.map(([id, title, Icon]) => (
              <button className={'nav ' + (id === page ? 'on' : '')} key={id} onClick={() => go(id)}>
                <Icon />
                {title}
                {id === 'tasks' && !!board.length && <span className="counter">{board.length}</span>}
              </button>
            ))}
            <div className="group">
              <button onClick={() => go('projects')}>Projects</button>
              <Tool icon={LayoutGrid} title="Explore projects" click={() => go('projects')} />
            </div>
            {projectItems}
            <div className="group">
              <button onClick={openHistory}>Project chats · {projectChats.length}</button>
              <Tool icon={Search} title="Search conversations (Ctrl K)" click={openHistory} />
            </div>
            <button className="all-conversations" onClick={openHistory}>
              <History size={14} />
              All conversations
            </button>
            {projectChats.map((c) => (
              <ConversationRow
                key={c.id}
                item={c}
                current={conversation}
                select={select}
                remove={setRemoving}
              />
            ))}
            {!projectChats.length && (
              <p className="no-recent">{conversations.isPending ? 'Loading…' : 'No conversations yet'}</p>
            )}
          </div>
          <div className="sidebar-foot">
            <div className="row">
              <button className={'nav ' + (page === 'settings' ? 'on' : '')} onClick={() => configure()}>
                <Settings2 />
                Settings
              </button>
              <Tool icon={light ? Moon : Sun} title="Toggle theme" click={toggle} />
            </div>
            <div className="status">
              <i className={health.data?.online ? 'connected' : ''} />
              {health.data?.online
                ? 'Hermes connected'
                : health.isPending
                  ? 'Connecting…'
                  : 'Gateway offline'}
              <span>{health.data?.version && 'v' + health.data.version}</span>
            </div>
          </div>
        </aside>
      )}
      <main>
        <header>
          {!left && <Tool icon={PanelLeft} title="Show sidebar" click={() => setLeft(true)} />}
          {page === 'benchmark' ? (
            <span className="flex items-center gap-2">
              <FlaskConical size={17} className="text-accent" />
              Review benchmark <span className="divider">/</span> Experimental
            </span>
          ) : page === 'metrics' ? (
            <span className="flex items-center gap-2">
              <ChartNoAxesCombined size={17} className="text-accent" />
              Metrics <span className="divider">/</span>{' '}
              {list.find((p) => p.id === metricScope.project)?.name || 'All projects'}
            </span>
          ) : (
            <>
              <div className="relative">
                <button
                  className="project-title"
                  onClick={() => (list.length ? setPicker(!picker) : go('projects'))}
                >
                  <FolderGit2 size={17} />
                  <span className="truncate max-w-[min(30vw,240px)]">
                    {selected?.name || project || 'Projects'}
                  </span>
                  <ChevronDown size={14} />
                </button>
                {picker && <div className="picker">{projectItems}</div>}
              </div>
              <span className="divider">/</span>
              <span className="branch">
                <GitBranch size={14} />
                {detail?.comparison && (page === 'chat' || page === 'changes')
                  ? 'PR #' +
                    detail.comparison.prId +
                    ' · ' +
                    detail.comparison.source +
                    ' → ' +
                    detail.comparison.destination
                  : selected?.branch}
              </span>
            </>
          )}
          <div className="ml-auto flex gap-1">
            {page === 'chat' && !!data?.messages.length && (
              <Button
                variant="ghost"
                size="sm"
                className="chat-jump"
                aria-label={chat.readingEarlier ? 'Latest' : 'Messages'}
                title={
                  chat.readingEarlier
                    ? 'Go to latest reply and results'
                    : 'Read conversation from the beginning'
                }
                onClick={() => chat.position(chat.readingEarlier)}
              >
                {chat.readingEarlier ? (
                  <>
                    <ArrowDown />
                    Latest
                  </>
                ) : (
                  <>
                    <MessageSquare />
                    Messages · {data.messages.length}
                  </>
                )}
              </Button>
            )}
            <Notifications
              projects={list}
              visit={(n) => {
                const change = n.project !== project || (!!n.conversation && n.conversation !== conversation)
                if (
                  change &&
                  request &&
                  !window.confirm('Discard your current draft and open this notification?')
                )
                  return false
                if (change) select(n.project, n.conversation)
                if (n.card) {
                  inspect(n.card)
                  void client.invalidateQueries({ queryKey: ['detail', n.card] })
                } else if (n.conversation) {
                  go('chat')
                  setJump(n.request || '')
                  void client.invalidateQueries({ queryKey: ['thread', n.conversation] })
                }
                void client.invalidateQueries({ queryKey: ['cards', n.project] })
                return true
              }}
            />
            <Tool icon={History} title="Conversation history" click={openHistory} />
            {!globalPage && (
              <Tool icon={PanelRight} title="Toggle agent activity" click={() => setRight(!right)} />
            )}
          </div>
        </header>
        {issue && page !== 'benchmark' && (
          <div className="notice">
            <CircleAlert size={16} />
            {issue}
            <Tool
              icon={X}
              title="Dismiss"
              click={() => {
                setError('')
                void client.invalidateQueries()
              }}
            />
          </div>
        )}
        <div className={'surface ' + (page === 'chat' ? 'is-chat' : '')}>{body()}</div>
      </main>
      {showActivity && (
        <aside className="activity">
          <div className="activityhead">
            <Activity size={17} />
            Agent activity<span className="count">{activeCount} active</span>
            <span className="close-rail">
              <Tool icon={X} title="Close activity" click={() => setRight(false)} />
            </span>
          </div>
          <div className="railbody">
            {detail && page === 'chat' ? (
              <>
                <div className="group">Current workflow</div>
                <h3>{pretty(detail.workflow)}</h3>
                <StopTasks cards={detail.cards} />
                <AgentTimeline detail={detail} inspect={inspect} />
                <div className="group">Workspace</div>
                <p className="branch break-all">
                  <GitBranch size={14} />
                  {detail.branch || 'Snapshot'}
                </p>
                <p className="my-3 text-sm">{detail.files.length} changed files</p>
                {detail.required.map((k) => (
                  <div className="row my-3 text-sm" key={k}>
                    {k}
                    <Badge status={detail.results[k]?.outcome || 'pending'} />
                  </div>
                ))}
                <Button variant="secondary" className="w-full" onClick={() => inspect(key)}>
                  Inspect changes
                </Button>
              </>
            ) : (
              <>
                <div className="group">
                  BMAD team <span>{teamRoles.length}</span>
                </div>
                <StopTasks cards={board} />
                <AgentList agents={staff} cards={board} open={configure} />
              </>
            )}
            <div className="railbottom">
              {!agents.data ? (
                <div className="setup">
                  {agents.isPending ? 'Checking agents…' : 'Agent status unavailable'}
                </div>
              ) : setup < teamRoles.length ? (
                <div className="setup">
                  <div className="flex items-center gap-2">
                    <Network size={16} />
                    <strong>Agents ready</strong>
                    <span className="ml-auto">
                      {setup}/{teamRoles.length}
                    </span>
                  </div>
                  <div className="meter">
                    {teamRoles.map((_, i) => (
                      <i className={i < setup ? 'filled' : ''} key={i} />
                    ))}
                  </div>
                  <p>
                    {attention?.installationIssue ||
                      (attention?.status === 'unauthenticated'
                        ? 'Sign in to OpenAI Codex in Settings.'
                        : attention?.status === 'rate-limited'
                          ? 'OpenAI quota exhausted. Retry after the limit resets.'
                          : 'Check model access for the remaining agents.')}
                  </p>
                  <Button variant="secondary" className="w-full" onClick={() => configure(attention?.role)}>
                    Agent settings <ArrowRight size={14} />
                  </Button>
                </div>
              ) : (
                <div className="setup">
                  <Check className="text-accent" />
                  All agents connected
                </div>
              )}
            </div>
          </div>
        </aside>
      )}
      {prOpen && (
        <PullRequests
          key={project}
          project={project}
          name={selected?.name || project || 'Projects'}
          current={pr?.id}
          close={() => setPrOpen(false)}
          resolve={prOpen === 'conflict'}
          local={prOpen === 'conflict' ? undefined : () => choose(prompts[1][3])}
          select={(item) => {
            const resolve = prOpen === 'conflict'
            setPr({ ...item, resolve })
            setPrOpen(false)
            if (resolve) {
              if (
                !pr?.resolve &&
                !draft.trim().startsWith(conflictPrompt) &&
                !proposal.error?.message.includes('resolve merge conflicts')
              ) {
                setDraft(
                  conflictPrompt +
                    (draft.trim() && draft !== reviewPrompt && draft !== prompts[1][3]
                      ? '\n' + draft.trim()
                      : ''),
                )
              }
            } else if (pr?.resolve || !draft.trim() || draft === conflictPrompt || draft === prompts[1][3])
              setDraft(reviewPrompt)
            requestAnimationFrame(() => input.current?.focus())
          }}
        />
      )}
      {history && (
        <ConversationHistory
          projects={list}
          items={conversations.data || []}
          current={conversation}
          select={select}
          remove={setRemoving}
          close={() => setHistory(false)}
        />
      )}
      {removing && (
        <RemoveConversation
          item={removing}
          projectName={list.find((p) => p.id === removing.project)?.name || removing.project}
          close={() => setRemoving(null)}
          removed={removed}
        />
      )}
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
async function start() {
  const ticket = location.hash.slice(1)
  history.replaceState(null, '', location.pathname)
  if (ticket) await api('session', { ticket })
  const prefs = await api('preferences')
  root.render(
    <QueryClientProvider client={client}>
      <App prefs={prefs} />
    </QueryClientProvider>,
  )
}
start().catch((e) =>
  root.render(
    <div className="locked">
      <img src="/stackato.svg" width={48} />
      <h1>Stackato</h1>
      <p>{e.message}</p>
    </div>,
  ),
)
