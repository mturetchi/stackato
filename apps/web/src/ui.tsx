import * as Dialog from '@radix-ui/react-dialog'
import {
  Activity,
  ChartNoAxesCombined,
  ClipboardList,
  CodeXml,
  FileSearch,
  GitFork,
  Layers,
  MessagesSquare,
  Network,
  PenTool,
  ScanFace,
  ShieldCheck,
  SquareTerminal,
  Workflow,
  X,
  AudioLines,
  type LucideIcon,
} from 'lucide-react'
import { Button } from './components/ui/button'
import type { Agent, Atlassian, AtlassianLoginResult, Receipt } from '../../../packages/contracts/index'
import type { ReactNode, CSSProperties } from 'react'
export { Button }
export type {
  Agent,
  Card,
  Project,
  Conversation,
  Thread,
  Fact,
  Detail,
  Login,
  Line,
  RequestRow,
} from '../../../packages/contracts/index'
const bmadNames: Record<string, string> = {
  orchestrator: 'The BMad Agent',
  developer: 'Amelia',
  reviewer: 'Code Review',
  qa: 'Murat',
  architect: 'Winston',
  analyst: 'Mary',
  designer: 'Sally',
  pm: 'John',
}
export const roleName = (role: string) =>
  bmadNames[role] ||
  (role === 'qa' ? 'QA' : role === 'devops' ? 'DevOps' : role[0].toUpperCase() + role.slice(1))
export const profiles: Record<string, [LucideIcon, string, string]> = {
  orchestrator: [Workflow, '#56d9bd', 'Coordination'],
  architect: [Layers, '#a890fa', 'Architecture'],
  analyst: [ClipboardList, '#7bb7ff', 'Business rules'],
  developer: [CodeXml, '#73dda5', 'Developer'],
  reviewer: [FileSearch, '#ffba66', 'Independent skill'],
  qa: [ShieldCheck, '#69caf5', 'Test architect'],
  designer: [PenTool, '#f68ebe', 'UX and interfaces'],
  pm: [ClipboardList, '#94a6ff', 'Product management'],
}
// A skill can have its own Hermes profile without being a separate team member.
// Keep raw roles on cards and API calls so that approval and model settings stay isolated.
export const teamRole = (role: string) => (role === 'reviewer' ? 'developer' : role)
export const teamRoles = Object.keys(profiles).filter((role) => teamRole(role) === role)
export function teamReady(agents: Agent[], role: string) {
  return Object.keys(profiles)
    .filter((profile) => teamRole(profile) === role)
    .every((profile) => agents.some((a) => a.role === profile && a.ready && a.auth))
}
const icons: [LucideIcon, string][] = [
  [Activity, '#56d9bd'],
  [ChartNoAxesCombined, '#ae93ff'],
  [ScanFace, '#79acfc'],
  [MessagesSquare, '#f4b265'],
  [AudioLines, '#e881ae'],
  [GitFork, '#90b8c9'],
  [SquareTerminal, '#8196ee'],
]
export function Glyph({ name, small = false }: { name: string; small?: boolean }) {
  const [Icon, color] =
    profiles[name] || icons[Array.from(name).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % icons.length, 0)]
  return (
    <span style={{ '--tint': color } as CSSProperties} className={'glyph ' + (small ? 'small' : '')}>
      <Icon size={small ? 15 : 17} strokeWidth={1.85} />
    </span>
  )
}
export function CheckSummary({ receipt }: { receipt: Receipt }) {
  const counts = [
    receipt.passed != null && receipt.passed.toLocaleString() + ' passed',
    receipt.failed != null && receipt.failed.toLocaleString() + ' failed',
    receipt.notRun != null && receipt.notRun.toLocaleString() + ' not run',
  ].filter(Boolean)
  return (
    <>
      {!!counts.length && <p className="text-xs">{counts.join(' · ')}</p>}
      {!!receipt.failureNames?.length && (
        <details className="text-xs">
          <summary>
            Failed tests · {receipt.failureNames.length} of {receipt.failed}
          </summary>
          <ol className="break-all">
            {receipt.failureNames.map((label, i) => (
              <li key={i}>{label}</li>
            ))}
          </ol>
        </details>
      )}
      {receipt.diagnostic && <p className="warning">{receipt.diagnostic}</p>}
    </>
  )
}
export function Tool({ icon: Icon, title, click }: { icon: LucideIcon; title: string; click: () => void }) {
  return (
    <Button variant="ghost" size="icon" aria-label={title} title={title} onClick={click}>
      <Icon size={17} />
    </Button>
  )
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(v) => !v && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X size={17} />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Badge({ status }: { status: string }) {
  if (status === 'triage')
    return (
      <span className="badge blocked" title="Hermes triage">
        Decision needed
      </span>
    )
  return <span className={'badge ' + status}>{status.replaceAll('_', ' ')}</span>
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <Network size={25} />
      <p>{children}</p>
    </div>
  )
}
export const pretty = (s: string) => s.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase())
const shortTime = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
export function Stamp({ at, label }: { at?: string | number; label?: string }) {
  if (!at) return null
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return null
  return (
    <time className="stamp" dateTime={date.toISOString()} title={date.toString()}>
      {label && label + ' · '}
      {shortTime.format(date)}
    </time>
  )
}
export async function api<T = any>(
  path: string,
  data?: unknown,
  method: 'POST' | 'PUT' | 'DELETE' = 'POST',
): Promise<T> {
  const r = await fetch(
    '/api/' + path,
    data === undefined
      ? {}
      : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
  )
  const result = await r.json()
  if (!r.ok) throw Error(result.error || 'Request failed.')
  return result
}
export async function signInAtlassian(project?: string): Promise<Atlassian> {
  // Reserve a tab during the click, before awaiting the Hermes OAuth challenge.
  const tab = window.open('about:blank', '_blank')
  if (!tab) throw Error('Allow Stackato to open a new tab, then try signing in again.')
  tab.opener = null
  tab.document.title = 'Sign in to Atlassian'
  tab.document.body.textContent = 'Connecting to Atlassian…'
  try {
    const { authorize, ...status } = await api<AtlassianLoginResult>('integrations/atlassian/login', {
      project,
    })
    if (authorize) {
      if (tab.closed) {
        await api('integrations/atlassian/cancel', {})
        return { state: 'cancelled' }
      }
      tab.location.replace(authorize)
    } else tab.close()
    return status
  } catch (error) {
    tab.close()
    throw error
  }
}

export function Artwork() {
  return (
    <svg className="art" aria-hidden="true" viewBox="0 0 410 142">
      <defs>
        <radialGradient id="glow">
          <stop stopColor="#39e3c6" stopOpacity=".22" />
          <stop offset="1" stopColor="#29b9aa" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="tile" x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#123f3a" />
          <stop offset=".52" stopColor="#308c78" />
          <stop offset="1" stopColor="#57e6c1" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="#209485" />
          <stop offset=".49" stopColor="#67efd2" />
          <stop offset=".51" stopColor="#20af94" />
          <stop offset="1" stopColor="#116759" />
        </linearGradient>
        <pattern id="dots" width="13" height="13" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r=".8" fill="#55cbb7" opacity=".55" />
        </pattern>
        <radialGradient id="mask">
          <stop offset=".2" stopColor="white" />
          <stop offset="1" stopColor="black" />
        </radialGradient>
        <mask id="fade">
          <ellipse cx="205" cy="74" rx="200" ry="70" fill="url(#mask)" />
        </mask>
      </defs>
      <ellipse cx="205" cy="79" rx="135" ry="63" fill="url(#glow)" />
      <g mask="url(#fade)">
        <rect width="410" height="150" fill="url(#dots)" opacity=".74" />
        {[82, 115, 149].map((r) => (
          <ellipse key={r} cx="205" cy="83" rx={r} ry={r * 0.36} stroke="#4eaca0" opacity=".38" fill="none" />
        ))}
      </g>
      {[
        [101, 68],
        [140, 107],
        [300, 53],
        [332, 89],
        [163, 36],
        [261, 103],
      ].map(([x, y], i) => (
        <g key={x}>
          <circle cx={x} cy={y} r="5" fill="#5ee7cb" opacity=".09" />
          <circle cx={x} cy={y} r={i % 2 ? 1.5 : 2} fill="#7decd6" />
        </g>
      ))}
      {[2, 1, 0].map((i) => (
        <g transform={'translate(205 ' + (49 + 17 * i) + ')'} key={i}>
          <path
            d="M-42 0 L-42 5 Q-42 8 -37 11 L-6 27 Q0 30 6 27 L37 11 Q42 8 42 5 L42 0Z"
            fill="url(#edge)"
            stroke="#7affea"
            strokeWidth=".7"
            opacity={1 - i * 0.23}
          />
          <path
            d="M-38 -4 L-6 -21 Q0 -24 6 -21 L38 -4 Q46 0 38 4 L6 21 Q0 24 -6 21 L-38 4 Q-46 0 -38 -4Z"
            fill={i ? '#153b38' : 'url(#tile)'}
            stroke="#8afce0"
            strokeWidth="1.1"
            opacity={1 - i * 0.12}
          />
        </g>
      ))}
      <path d="M205 36 210 45 226 49 210 53 205 62 200 53 184 49 200 45Z" fill="#c5fff2" />
    </svg>
  )
}
