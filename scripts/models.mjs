import { projectPolicy } from './project-policy.mjs'
import { profileFor } from './core.mjs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { profiles, home, save, roles, source, board } from './core.mjs'
import { execFileSync } from 'node:child_process'
import { hostConfig, yaml } from './agents.mjs'

export const codex = 'openai-codex'
export const sol = 'gpt-6.2-sol'
export const astra = 'gpt-6.3-astra'
export const levels = ['low', 'medium', 'high', 'xhigh', 'max']
const fields = (c) => ({
  provider: c.model.provider,
  model: c.model.default,
  effort: c.agent?.reasoning_effort || 'medium',
})
export function definition(role) {
  if (!roles.includes(role)) throw Error('Unknown agent.')
  return fields(hostConfig(role))
}
export const settingsFile = (role) => join(profiles, profileFor(role), 'config.yaml')
export function effective(role, config = yaml(settingsFile(role))) {
  const recommended = definition(role)
  const current = fields(config)
  const override = !isDeepStrictEqual(current, recommended)
  const adaptive = current.provider === codex && (config.stackato?.adaptive ?? !override)
  return { ...current, recommended, adaptive, override: override || !adaptive }
}
export function configure(role, input) {
  const path = settingsFile(role)
  const cfg = yaml(path)
  const target = input.restore ? definition(role) : input
  if (cfg.model.provider !== codex || !target.model || !levels.includes(target.effort))
    throw Error('Invalid Codex settings.')
  cfg.model.default = target.model
  cfg.agent.reasoning_effort = target.effort
  cfg.stackato = { ...cfg.stackato, adaptive: input.restore || !!input.adaptive }
  save(path, cfg)
  return effective(role, cfg)
}
// Update only fields still owned by the previous distribution. A custom
// provider/model pair must stay together even when one value matches.
export function mergeManaged(local, previous, next) {
  const merged = structuredClone(local)
  if (!previous) return merged
  if (local.model.provider === previous.model.provider && local.model.default === previous.model.default) {
    merged.model.provider = next.model.provider
    merged.model.default = next.model.default
  }
  if (local.agent?.reasoning_effort === previous.agent?.reasoning_effort)
    merged.agent.reasoning_effort = next.agent.reasoning_effort
  if (merged.model.provider === codex) {
    merged.auth = { ...merged.auth, adopt_external_logins: false }
    merged.plugins.enabled = merged.plugins.enabled.filter((n) => n !== 'github-copilot')
  }
  return merged
}

// All dispatch decisions are made from the original request and trusted project metadata.
export function selectModel(info, role, settings = effective(role), escalation = '') {
  const { provider, model, effort, adaptive } = settings
  const pick = (model, effort, reason) => ({ role, provider, model, effort, reason })
  if (!adaptive || provider !== codex) return pick(model, effort, 'Pinned agent configuration')
  const workflow = info.workflow || info.action
  const text = [info.request, ...(info.components || [])]
    .join(' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
  const concurrency =
    /concurr|concuren|race condition|locking|deadlock|thread.safe|retry|idempoten|out.of.order|paralel|simultan/.test(
      text,
    )
  const sensitive =
    /auth|identity|payment|price|quote|trading|financial|permission|credential|acces|plata|preturi|securit|token|factur/.test(
      text,
    ) ||
    (projectPolicy(info.id).sensitive &&
      /business|alert|regul|policy|threshold|confirm|login|user|session|conturi|roluri/.test(text))
  const complex =
    concurrency ||
    sensitive ||
    /cross.service|distributed|migration|intermittent|flaky|regress|regres|timing|across services|boundary|microservic/.test(
      text,
    )
  const why =
    escalation ||
    (concurrency
      ? 'Concurrency risk'
      : sensitive
        ? 'Financial or identity rules'
        : 'Complex regression or cross-service work')
  if (role === 'reviewer' && (complex || escalation)) return pick(astra, 'max', 'Critical review · ' + why)
  if (escalation)
    return pick(astra, model === astra && ['xhigh', 'max'].includes(effort) ? 'max' : 'xhigh', why)
  if (settings.override) return pick(model, effort, 'Custom reasoning baseline')
  if (role === 'qa' && (complex || workflow === 'fix-bug'))
    return pick(astra, 'high', complex ? why : 'Bug reproduction')
  if (complex) return pick(astra, 'xhigh', why)
  if (role === 'orchestrator' && ['chat', 'ask', 'task'].includes(workflow))
    return pick(sol, 'medium', 'Question or workflow classification')
  if (role === 'qa' && ['test', 'verify-change'].includes(workflow))
    return pick(sol, 'medium', 'Routine verification')
  if (
    workflow === 'investigate' &&
    role === 'architect' &&
    !/architect|design|storage|schema|impact|dependency|messaging|structur/.test(text)
  )
    return pick(sol, 'high', 'Routine investigation')
  return pick(model, effort, 'Recommended ' + role + ' settings')
}

// The local provider URL pins reasoning even when a compatible client drops reasoning_effort.
export function nativeProvider(effort) {
  if (!levels.includes(effort)) throw Error('Unsupported reasoning effort.')
  return 'custom:stackato-native-' + effort
}
export function modelFor(info, role, escalation = '') {
  const settings = existsSync(settingsFile(role)) ? effective(role) : { ...definition(role), adaptive: true }
  const choice = selectModel(info, role, settings, escalation)
  if (info.engine === 'codex') {
    if (choice.provider !== codex) throw Error('Cannot replace a custom agent provider.')
    choice.provider = nativeProvider(choice.effort)
  }
  return choice
}

export function runKanbanAdapter(script, payload) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^HERMES_(KANBAN_|PROFILE|HOME)/.test(k)) delete env[k]
  const opts = { env, cwd: home, encoding: 'utf8', timeout: script === 'kanban-stop.py' ? 180000 : 30000 }
  const [python, ...args] = JSON.parse(execFileSync('hermes', ['--print-runtime-command'], opts))
  const bootstrap = args.pop()
  if (!bootstrap.includes('runpy.run_module(')) throw Error('Unsupported Hermes runtime.')
  const cmd = bootstrap.split('runpy.run_module(')[0] + "runpy.run_path(sys.argv[1],run_name='__main__')"
  execFileSync(python, [...args, cmd, join(source, 'scripts', script)], {
    ...opts,
    input: JSON.stringify(payload),
    stdio: 'pipe',
  })
}

export function pinModel(info, card, selection, run) {
  try {
    runKanbanAdapter('kanban-model.py', {
      ...selection,
      card,
      run,
      previous: info.models?.[card],
      nextSkill: run && info.cards[card] === 'developer' ? profileFor(selection.role) : undefined,
      board: board(info.id),
      workspace: info.workspace,
    })
  } catch {
    throw Error('Hermes refused the model change. Inspect card overrides and the current claim.')
  }
  info.models ??= {}
  info.models[card] = selection
  info.modelHistory ??= []
  info.modelHistory.push({ ...selection, card, at: new Date().toISOString() })
  save(join(info.workspace, '..', 'task.json'), info)
}
