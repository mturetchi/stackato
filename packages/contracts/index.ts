import { z } from 'zod'
export const id = z.uuid()
export const atlassianLogin = z.object({ project: z.string().min(1).optional() }).strict()
export const pullRequestQuery = z
  .object({ page: z.coerce.number().int().min(1).max(10000).default(1) })
  .strict()
export type PullRequest = {
  id: number
  title: string
  author: string
  source: string
  destination: string
  created?: number
  updated?: number
  url: string
}
export type PullRequestPage = { items: PullRequest[]; nextPage: number | null }
export const chat = z.object({ id, project: z.string().regex(/^[a-z][a-z0-9-]{0,38}$/) }).strict()
export const message = z
  .object({
    id,
    text: z
      .string()
      .trim()
      .min(1)
      .max(10000)
      .regex(/^[^\0]+$/),
    mode: z.enum(['auto', 'chat', 'task']).default('auto'),
  })
  .strict()
export const preview = message
  .pick({ text: true })
  .extend({ conversation: id.optional(), mode: message.shape.mode })
export const comment = z
  .object({ finding: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true) })
  .strict()
export const decision = z.object({ allow: z.boolean(), push: z.boolean().default(false) }).strict()
export const notificationRead = z.union([
  z.object({ id: z.number().int().positive() }).strict(),
  z.object({ through: z.number().int().positive() }).strict(),
])
export type TaskNotification = {
  id: number
  project: string
  kind: 'completed' | 'input' | 'blocked' | 'stopped' | 'error' | 'confirm'
  title: string
  message: string
  at: number
  read: boolean
  card?: string
  conversation?: string
  request?: string
}
export type NotificationFeed = {
  items: TaskNotification[]
  unread: number
  desktop: boolean
  warning?: string
}
export const preferences = z
  .object({
    desktopNotifications: z.boolean().optional(),
    theme: z.enum(['dark', 'light']).optional(),
    project: z.string().optional(),
    conversation: id.nullable().optional(),
  })
  .strict()
export const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
export const model = z.union([
  z.object({ restore: z.literal(true) }).strict(),
  z
    .object({
      model: z.string().regex(/^gpt-[a-z0-9.-]{1,70}$/),
      effort,
      adaptive: z.boolean(),
    })
    .strict(),
])
export type BenchmarkStatus = { state: string; count: number; report: string | null }
export type ProviderStatus =
  'authenticated' | 'unauthenticated' | 'unverified' | 'unavailable' | 'rate-limited'
export type Provider = {
  provider: string
  status: ProviderStatus
  models: string[]
  inherited?: boolean
  checked: number
  plan?: string
  windows: { label: string; used: number | null; reset?: string; scope: string }[]
}
export type ModelSettings = { model: string; effort: string; provider: string }
export type RunEvent = {
  at: number
  kind: 'tool' | 'progress' | 'checkpoint' | 'check' | 'compaction' | 'blocked'
  text: string
  count?: number
}
export type ModelRun = ModelSettings & {
  role: string
  card: string
  reason: string
  at: string
  run?: number
  outcome?: string
  summary?: string
  reviewNotes?: { id: number; at: number; text: string }[]
  duration?: number
  ended?: number
  status?: string
  heartbeat?: number
  events?: RunEvent[]
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheRead?: number
  cacheWrite?: number
  calls?: number
  tools?: number
  compactions?: number
  tokens?: number
  error?: string
  actual?: string
}
export const answer = z
  .object({
    allowWrite: z.boolean().default(false),
    push: z.boolean().default(false),
    text: z.string().trim().max(1200).default(''),
  })
  .strict()
export type Project = {
  id: string
  name: string
  branch: string
  brief: string
  head: string
  available: boolean
  board: boolean
}
export type Agent = {
  shared?: boolean
  effort: string
  recommended: ModelSettings
  adaptive: boolean
  override: boolean
  status: ProviderStatus
  verified?: number
  role: string
  model: string
  provider: string
  skills: string[]
  ready: boolean
  auth: boolean
  identity: string
}
export type Card = {
  model?: string
  provider?: string
  effort?: string
  id: string
  project: string
  card: string
  title: string
  role: string
  status: string
  created: number
  started?: number
  ended?: number
  commentAt?: number
  result?: string
  failure?: string
  comment?: string
  root: string
}
export type Fact = {
  created?: string
  id: string
  project: string
  note: string
  source: string
  revision: string
  status: string
  validated?: string
}
export type Receipt = {
  at?: string
  name: string
  command: string
  selected: number | null
  outcome: string
  role: string
  fingerprint: string
}
export type Atlassian = { comments?: boolean; state: string; site?: string; error?: string }
export type AtlassianLoginResult = Atlassian & { authorize?: string }
export type Finding = {
  id: string
  title: string
  location: string
  severity: string
  problem: string
  fix: string
  related: string[]
  anchor?: { path: string; line?: number }
  overview?: boolean
  locationUnverified?: boolean
  body: string
  eligible: boolean
  posted?: number
  postedAt?: number
  pending?: boolean
}
export type Review = {
  at?: number
  reported?: number
  verdict: string
  current: boolean
  findings: Finding[]
  reassessment?: { title: string; status: string; evidence: string }[]
  checks: string[]
  limits: string[]
  evidence: { key: string; text: string }[]
}
export type Detail = {
  previousReview?: { revision: string; titles: string[]; files: number }
  review?: Review
  comparison?: {
    prId: number
    url: string
    source: string
    destination: string
    destinationHead: string
    verification?: 'mcp-revisions' | 'mcp-diff'
    bytes?: number
    sha256: string
    files: number
  }
  needsComparison?: boolean
  models?: ModelRun[]
  cards: Card[]
  workflow: string
  branch?: string
  head: string
  mode: string
  write: boolean
  push: boolean
  stale: boolean
  results: Record<string, Receipt>
  required: string[]
  approval?: Record<string, string>
  delivery?: Record<string, string>
  checkpoints: { role: string; note: string; at?: string }[]
  corrections: number
  files: string[]
  commits: string[]
}
export type RequestRow = {
  id: string
  text: string
  stage: string
  mode: string
  at: number
  card?: string
  error?: string
  active: number
  requested: number
  plan: {
    chatModel?: ModelSettings & { reason: string }
    fix?: { head: string; source: string; count: number; target: { prId: number } }
    target?: { prId: number }
    suggested: string
    write: boolean
    push: boolean
    head: string
    roles: string[]
  }
}
export type Conversation = {
  id: string
  inProgress: boolean
  project: string
  title: string
  updated: number
  requestCount: number
  removedAt: number | null
  prId: number | null
  preview: string | null
}
export type Line = { role: string; text: string; at?: number }
export type Thread = { messages: Line[]; requests: RequestRow[]; stream: string; tool?: string }
export type Login = { state: string; code?: string; url?: string; error?: string; expires?: number }
