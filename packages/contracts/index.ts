import { z } from 'zod'
export const id = z.uuid()
export const stopReply = z.object({ request: id }).strict()
export const stopTask = z.object({ token: z.string().regex(/^(running|review|ready):[1-9]\d*$/) }).strict()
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
    engine: z.enum(['hermes', 'codex']).optional(),
    mode: z.enum(['auto', 'chat', 'task']).default('auto'),
  })
  .strict()
export const preview = message
  .pick({ text: true })
  .extend({ conversation: id.optional(), mode: message.shape.mode })
export const comment = z
  .object({ finding: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true) })
  .strict()
export const decision = z
  .object({
    allow: z.boolean(),
    push: z.boolean().default(false),
    autoPush: z.literal(true).optional(),
    prSource: z.string().max(255).optional(),
  })
  .strict()
export const publication = z
  .object({
    confirm: z.literal(true),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    destination: z.enum(['branch', 'pr']),
    acceptComparison: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
export const retry = z.object({ retryPr: z.number().int().positive().optional() }).strict()
export const mergeReview = z
  .object({
    next: z.literal('qa').optional(),
    confirm: z.literal(true),
    run: z.number().int().positive(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    comparison: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
export const rework = z
  .object({
    confirm: z.literal(true),
    push: z.boolean(),
    run: z.number().int().positive(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    reviewCommit: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
    recoveryDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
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
  authorizedAt?: number
  handoffTo?: string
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
export const projectInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\x00-\x1f]+$/),
    repo: z
      .string()
      .trim()
      .max(4096)
      .regex(/^\/[^\x00-\x1f]+$/),
    brief: z.string().trim().max(8000),
  })
  .strict()
export const projectRevision = z.object({ revision: z.number().int().positive() }).strict()
export const projectCreate = projectInput.extend({ id: chat.shape.project })
export const projectEdit = projectInput.extend(projectRevision.shape)
export type DeletedProject = {
  id: string
  name: string
  repo: string
  revision: number
  removedAt: number
}
export type Project = Omit<DeletedProject, 'removedAt'> & {
  quality?: boolean
  checks: string[]
  branch: string
  brief: string
  head: string
  available: boolean
  board: boolean
}
export type Agent = {
  installed?: boolean
  installationIssue?: string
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
  stopToken?: string
  stopped?: boolean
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
  passed?: number | null
  failed?: number | null
  notRun?: number | null
  failureNames?: string[]
  diagnostic?: string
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
  threadId?: number
  duplicate?: boolean
  anchor?: { path: string; line?: number } | { parentCommentId: number }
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
  discussion?: {
    threadId: number
    status: string
    evidence: string
    resolved: boolean
    deleted: boolean
    count: number
    decisionCommentId?: number
    duplicateOf?: number
  }[]
  reassessment?: { title: string; status: string; evidence: string }[]
  checks: string[]
  limits: string[]
  evidence: { key: string; text: string }[]
}
export type Quality = {
  deep: boolean
  fromReview?: boolean
  locked: boolean
  approved?: { at: string; rationale: string }
  risks: string[]
  criteria: { id: string; rule: string; source: string; probe: string }[]
  comparison: { before: string; current: string; files: string[]; incremental: boolean }
  findings: {
    role?: string
    id: string
    title: string
    location: string
    origin: string
    severity: string
    proof: string
    criterion: string
    status: string
    returns: number
    reopened?: number
  }[]
  history: {
    run: number
    role: string
    phase: string
    at: string
    commit: string
    fingerprint: string
    next: string
    impact?: string
    adversarial?: string
    recommendation?: string
    question?: string
    blockers?: string[]
    checks?: { name: string; selected: number }[]
    evidence?: { id: string; proof: string }[]
    reassessment?: { id: string; status: string; proof: string }[]
  }[]
}
export type QualityStats = {
  pilots: number
  approved: number
  firstPass: number
  meanSeconds: number | null
  corrections: number
  rounds: number
  fixed: number
  reworkFixes: number
  regressions: number
  missed: number
  reopened: number
  disputed: number
  total: number
  tokens: number
  missing: number
  perFix: number | null
  unavailable: number
  legacyTokens: number
  legacyRuns: number
  roles: {
    role: string
    runs: number
    seconds: number
    tokens: number
    missing: number
    raised: number
    rejected: number
  }[]
}
export type MemoryActivity = {
  runs: {card:string;run:number;role:string;ms:number;tokens:number;matched:number;selected:number;stale:number;titles:string[]}[]
  learning?:{state:string;active?:number;pending?:number;duplicate?:number;skipped?:number;usage?:{input?:number;output?:number}}
}
export type Detail = {
  memory?:MemoryActivity
  deliveryIssue?: string
  mergeReview?: { key: string; run: number; fingerprint: string; next?: 'qa' }
  initialVerification?: Record<string, Receipt>
  mergeComparison?: {
    kind?: 'fix' | 'merge'
    status: 'clean' | 'known' | 'blocked' | 'error' | 'stale' | 'running'
    digest?: string
    commit?: string
    check?: string
    completed?: number
    total?: number
    suites?: {
      name: string
      counts: {
        revision: string
        total: number
        passed: number
        failed: number
        notRun: number
        at: string
      }[]
    }[]
    replayed?: { check: string; case: string; file: string; test: string; at: string }[]
    known?: { check: string; test: string; case: string; status: string }[]
    blockers?: { check: string; test?: string; case: string; reason: string }[]
  }
  deliveryPlan?: {
    comparison?: string
    commit: string
    branch: string
    base: string
    digest: string
    count: number
    pr?: { id: number; source: string; url: string }
  }
  quality?: Quality
  previousReview?: { revision: string; titles: string[]; files: number }
  preliminary?: Pick<Finding, 'title' | 'severity' | 'location' | 'problem' | 'fix'>[]
  review?: Review
  comparison?: {
    discussion?: {
      available: boolean
      count: number
      threads: { id: number; resolved: boolean; deleted: boolean }[]
    }
    prId: number
    url: string
    source: string
    destination: string
    destinationHead: string
    verification?: 'mcp-revisions' | 'mcp-diff'
    bytes?: number
    sha256: string
    files: number
    excluded?: string[]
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
  rework?: {
    key: string
    run: number
    fingerprint: string
    recovery?: { digest: string; commit: string; scope: string[]; expected: number }
    localReview?: { commit: string; base: string; summary: string }
  }
  files: string[]
  commits: string[]
}
export type RequestRow = {
  retryPr?: number
  priorReview?: { card: string; prId: number }
  canPrepareFix?: boolean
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
    engine?: 'hermes' | 'codex'
    chatModel?: ModelSettings & { reason: string }
    resolveConflicts?: boolean
    conflictTarget?: { prId: number }
    reportedTarget?: { prId: number }
    replaces?: string
    fix?: {
      merged?: boolean
      merge?: boolean
      destinationHead?: string
      conflicts?: string[]
      reported?: boolean
      destination?: string
      head: string
      source: string
      sameBranch?: true
      count: number
      target: { prId: number }
    }
    target?: { prId: number }
    suggested: string
    write: boolean
    push: boolean
    reviewFix?: boolean
    autoPush?: true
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
