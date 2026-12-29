export const engines = ['codex', 'hermes'] as const
export type EngineId = (typeof engines)[number]
export type Availability = {
  id: EngineId
  status: 'authenticated' | 'unauthenticated' | 'unavailable' | 'rate-limited' | 'unverified' | 'signing-in'
  models: string[]
  error?: string
  device?: { code: string; url: string }
}
export type Usage = Partial<
  Record<'input' | 'output' | 'cached' | 'cacheWrite' | 'reasoning' | 'tools' | 'compactions', number>
>
export type Finding = {
  scenario: string
  file: string
  line: number
  expected: number
  actual: number
  explanation: string
  suggestion: string
}
export type Result = {
  findings: Finding[]
  confirmed: string[]
  missed: string[]
  falsePositives: number
  precision: number | null
  recall: number
}
export type State = 'queued' | 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted' | 'timed-out'
export type Run = {
  engine: EngineId
  status: State
  started?: number
  submitted?: number
  totalTokens?: number
  ended?: number
  usage: Usage
  permissions?: boolean
  error?: string
  calls?: number
  result?: Result
  observations?: { file: string; line: number; explanation: string; suggestion: string }[]
}
export type Experiment = {
  id: string
  created: number
  model: string
  effort: string
  fixture: string
  scope?: Scope
  hash: string
  version: string
  base: string
  head: string
  runs: Run[]
  events: { at: number; engine: EngineId; message: string }[]
}
export type Packet = { text: string; schema: object; model: string; effort: string }
export type Progress = (message: string, usage?: Usage) => void
export interface ExecutionEngine {
  id: EngineId
  inspect(signal: AbortSignal): Promise<Availability>
  login?(device: (value: NonNullable<Availability['device']>) => void, signal: AbortSignal): Promise<void>
  review(packet: Packet, progress: Progress, signal: AbortSignal): Promise<string>
}

export const scenarios = {
  shipping: 'Shipping fees',
  small: 'Small · 5 files',
  medium: 'Medium · 30 files',
  large: 'Large · 104 files',
  business: 'Business logic',
  agentic: 'Agentic review',
  pr: 'Bitbucket PR',
} as const
export type Scenario = keyof typeof scenarios
export type Scope = {
  scenario: Scenario
  description: string
  files: number
  branch: string
  destination: string
  project?: string
  prId?: number
}
