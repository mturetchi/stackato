import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { source, read, profiles, json, tasks, roles, home, profileFor } from './core.mjs'

import { lockId, skillVersion } from './bmad.mjs'
import models from '../bmad/models.json' with { type: 'json' }
import transport from '../bmad/transport.json' with { type: 'json' }
export function hostConfig(role) {
  const [model, effort] = models[role]
  const config = yaml(join(source, 'bmad/host.yaml'))
  config.model = { provider: 'openai-codex', default: model }
  config.agent.reasoning_effort = effort
  return config
}
export const manifestFor = (role) => ({
  name: profileFor(role),
  version: skillVersion(profileFor(role)),
  description: 'BMAD · ' + profileFor(role),
  hermes_requires: '>=1.0.8',
  distribution_owned: ['SOUL.md', 'config.yaml', 'skills', 'plugins/stackato-guard'],
})
export const pluginDir = join(source, 'plugins/stackato-guard')
export function yaml(path) {
  const data = read(path)
  try {
    return JSON.parse(data)
  } catch {}
  return JSON.parse(
    execFileSync('python3', ['-c', 'import sys,json,yaml;print(json.dumps(yaml.safe_load(sys.stdin)))'], {
      input: data,
      encoding: 'utf8',
    }),
  )
}
// The first skill is the entry point. Amelia can invoke REVIEW on demand
// without inheriting the independent review profile's approval authority.
export const agentSkills = (role) =>
  role === 'developer' ? [profileFor(role), profileFor('reviewer')] : [profileFor(role)]
export function instructions(role) {
  const name = profileFor(role)
  const host =
    transport[role] ||
    'Use the activated specialist in headless advisory mode. Return the requested artifact or assessment in the handoff.'
  return [
    '# BMAD · ' + name,
    'Use the official ' + name + ' skill from BMAD. ' + host,
    'Follow ' +
      name +
      ' from the launch prompt or context.bmad. Load it with skill_view if missing. Use skill_view with file_path for linked resources. Setup and activation are provided by the host. For specialists, use activation.json for resolved agent and workflow settings. Developer and review workflows are already rendered.',
    'The signed-in host provides the workspace, acceptance criteria, ticket context and approval gates. Use the card and its checkpoints for records, specs and handoffs. Do not create BMAD runtime files in a project. Never run installer commands or scripts from the target repository as BMAD helpers. Report unavailable external data explicitly. Follow the host permissions and completion contract even when a skill assumes a different environment.',
    read(join(source, 'policies/worker.md')),
  ].join('\n\n')
}

function replaceInstructions(path, previous, next) {
  const temp = path + '.' + randomUUID()
  try {
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600 })
    if (!lstatSync(path).isFile() || read(path) !== previous)
      throw Error('Instructions changed during update.')
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

// The distribution is the last managed copy. Preserve local edits, and never
// update prompts when the plugin, permissions or installed skills fail checks.
export function profileStatus(role, { sync = false, config } = {}) {
  const name = profileFor(role)
  const dir = join(profiles, name)
  const plugin = join(dir, 'plugins/stackato-guard')
  const installed = existsSync(join(dir, 'distribution.yaml'))
  const problem = (installationIssue) => ({ installed, ready: false, installationIssue })
  if (!installed) return problem('Hermes profile is missing. Install the BMAD hosts.')
  try {
    config ??= yaml(join(dir, 'config.yaml'))
    const runtime = json(join(plugin, 'runtime.json'))
    const local = yaml(join(dir, 'distribution.yaml'))
    const manifest = manifestFor(role)
    if (local.name !== manifest.name || local.version !== manifest.version)
      return problem('Profile version mismatch. Update BMAD.')
    if (
      config.model.provider === 'openai-codex' &&
      (config.auth?.adopt_external_logins !== false ||
        config.fallback_model?.length ||
        config.fallback_model?.model)
    )
      return problem('Check the Codex credential and fallback settings in the Hermes profile.')
    if (
      config.model.provider === 'copilot' &&
      (!config.plugins.enabled.includes('github-copilot') ||
        !existsSync(join(dir, 'plugins/github-copilot/plugin.yaml')))
    )
      return problem('The Copilot plugin is missing or disabled.')
    if (
      runtime.profile !== name ||
      runtime.lockId !== lockId ||
      runtime.tasks !== tasks ||
      runtime.role !== role ||
      runtime.worker !== join(source, 'scripts/worker.mjs') ||
      !['__init__.py', 'plugin.yaml'].every(
        (file) => read(join(plugin, file)) === read(join(pluginDir, file)),
      ) ||
      !config.plugins.enabled.includes('stackato-guard') ||
      !config.platform_toolsets.cli.includes('stackato') ||
      config.memory.memory_enabled !== false ||
      config.memory.user_profile_enabled !== false
    )
      return problem('Check the Stackato guard, tools and memory settings in the Hermes profile.')
    if (
      !agentSkills(role).every(
        (s) =>
          read(join(dir, 'skills', s, 'SKILL.md')) ===
          read(join(home, 'distributions', name, 'skills', s, 'SKILL.md')),
      )
    )
      return problem('Installed skills differ from BMAD. Update the agent distribution.')
    const path = join(dir, 'SOUL.md')
    const current = read(path),
      expected = instructions(role)
    if (current !== expected) {
      const distribution = join(home, 'distributions', name)
      const baseline = join(distribution, 'SOUL.md')
      if (
        local.source !== distribution ||
        !lstatSync(path).isFile() ||
        !lstatSync(baseline).isFile() ||
        read(baseline) !== current
      )
        return problem(
          'Local SOUL.md differs from the managed copy. Review the local changes before updating.',
        )
      if (!sync) return problem('Agent instructions will update on the next request.')
      replaceInstructions(path, current, expected)
      try {
        replaceInstructions(baseline, current, expected)
      } catch (error) {
        replaceInstructions(path, expected, current)
        throw error
      }
    }
    return { installed, ready: true }
  } catch {
    return problem('Cannot validate the Hermes profile. Check its configuration and managed files.')
  }
}

export const agentReady = (role) => profileStatus(role).ready

// Check local credential sources only. Environment placeholders can remain
// in Hermes' pool after the shell that exported them has exited.
export function needsCopilotLogin(role) {
  const dir = join(profiles, profileFor(role))
  if (yaml(join(dir, 'config.yaml')).model.provider !== 'copilot') return false
  const env = join(dir, '.env')
  if (
    existsSync(env) &&
    /^(?:export[ \t]+)?(?:COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN)[ \t]*=[ \t]*[^\s#]/m.test(read(env))
  )
    return false
  const auth = join(dir, 'auth.json')
  const rows = existsSync(auth) ? json(auth).credential_pool?.copilot : []
  return !rows?.some((row) => row.source && !row.source.startsWith('env:'))
}

export function credentialStatus(role) {
  const dir = join(profiles, profileFor(role))
  const cfg = yaml(join(dir, 'config.yaml'))
  const provider = cfg.model.provider
  if (provider !== 'openai-codex')
    return provider === 'copilot' && needsCopilotLogin(role) ? 'unauthenticated' : 'unverified'
  if (cfg.auth?.adopt_external_logins !== false) return 'unverified'
  for (const path of [join(dir, 'auth.json'), join(profiles, '..', 'auth.json')]) {
    if (!existsSync(path)) continue
    const rows = json(path).credential_pool?.[provider] || []
    if (!rows.length) continue
    if (rows.every((row) => row.last_error_code === 429 && row.last_error_reset_at > Date.now() / 1000))
      return 'rate-limited'
    return rows.some((r) => r.access_token && r.refresh_token) ? 'unverified' : 'unauthenticated'
  }
  return 'unauthenticated'
}
export function login(role) {
  if (role && !roles.includes(role)) throw Error('Choose a Stackato role: ' + roles.join(', '))
  if (!process.stdin.isTTY)
    throw Error('Use Settings in the Stackato desktop app or an interactive terminal.')
  const seen = new Set()
  for (const name of role ? [role] : roles) {
    if (!agentReady(name)) throw Error('Install the Stackato agent first: ' + name)
    const provider = yaml(join(profiles, profileFor(name), 'config.yaml')).model.provider
    const shared = provider === 'openai-codex'
    const target = shared ? 'default' : profileFor(name)
    if (seen.has(target) || (!role && credentialStatus(name) !== 'unauthenticated')) continue
    seen.add(target)
    if (!/^[a-z][a-z0-9-]+$/.test(provider)) throw Error('Invalid provider.')
    console.log('Signing in', provider, shared ? 'for the shared Hermes credential pool' : target)
    const env = { ...process.env }
    if (shared)
      Object.assign(env, {
        HERMES_HOME: join(profiles, '..'),
        HERMES_PROFILE: 'default',
        CODEX_HOME: join(profiles, '..', 'no-external-login'),
      })
    execFileSync('hermes', ['-p', target, 'auth', 'add', provider], { stdio: 'inherit', env })
  }
}
