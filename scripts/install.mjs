import { defaults } from '../projects/defaults.mjs'
import { removedProjects } from './project-store.mjs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import {
  cpSync,
  copyFileSync,
  existsSync,
  rmSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
  lstatSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import {
  source,
  tasks,
  home,
  profiles,
  profileFor,
  roles,
  hermes,
  mkdir,
  register,
  readRegistry,
} from './core.mjs'

import { prepare, lockId } from './bmad.mjs'
import { hostConfig, manifestFor, agentReady, agentSkills, pluginDir, yaml, instructions } from './agents.mjs'
import { mergeManaged } from './models.mjs'
import { save } from './core.mjs'
import { isDeepStrictEqual } from 'node:util'
import { initPreferences } from './memory.mjs'
process.umask(0o077)
initPreferences()
if (!existsSync('/usr/bin/bwrap')) throw Error('Install Bubblewrap before setup.')
mkdir(tasks)
const bin = join(homedir(), '.local/bin')
mkdir(bin)
const launcher = join(bin, 'stackato')
const target = join(source, 'scripts/stackato.mjs')
if (lstatSync(launcher, { throwIfNoEntry: false }) && realpathSync(launcher) !== target)
  throw Error('An unrelated stackato executable already exists.')

const rg = execFileSync('sh', ['-c', 'command -v rg || true'], { encoding: 'utf8' }).trim()
const prepared = prepare()
try {
  for (const role of roles) {
    const name = profileFor(role)
    const dir = join(home, 'distributions', name)
    const installed = join(profiles, name)
    const existing = existsSync(installed)
    const manifest = manifestFor(role)
    if (
      existing &&
      (!existsSync(join(installed, 'distribution.yaml')) ||
        yaml(join(installed, 'distribution.yaml')).source !== dir)
    )
      throw Error('Unmanaged agent: ' + name)
    const plugin = join(installed, 'plugins/stackato-guard')
    if (existsSync(plugin) && !existsSync(join(plugin, 'runtime.json')))
      throw Error('Unmanaged plugin: ' + plugin)
    const before = existing ? yaml(join(installed, 'config.yaml')) : null
    const old = existing && existsSync(join(dir, 'config.yaml')) ? yaml(join(dir, 'config.yaml')) : null
    const config = hostConfig(role)
    if (process.env.STACKATO_PROVIDER) config.model.provider = process.env.STACKATO_PROVIDER
    if (process.env.STACKATO_MODEL) config.model.default = process.env.STACKATO_MODEL
    if (config.model.provider !== 'copilot')
      config.plugins.enabled = config.plugins.enabled.filter((n) => n !== 'github-copilot')
    if (config.model.provider === 'copilot' && !config.plugins.enabled.includes('github-copilot'))
      config.plugins.enabled.push('github-copilot')
    const desired = existing ? mergeManaged(before, old, config) : config
    mkdir(dir)
    save(join(dir, 'distribution.yaml'), manifest)
    writeFileSync(join(dir, 'SOUL.md'), instructions(role))
    writeFileSync(join(dir, 'config.yaml'), JSON.stringify(config, null, 2) + '\n')
    for (const skill of agentSkills(role)) {
      const contents = join(dir, 'skills', skill)
      if (existsSync(contents)) rmSync(contents, { recursive: true })
      cpSync(join(prepared, 'hosts', skill), contents, { recursive: true })
    }
    const bundled = join(dir, 'plugins/stackato-guard')
    mkdir(bundled)
    for (const file of ['__init__.py', 'plugin.yaml'])
      copyFileSync(join(pluginDir, file), join(bundled, file))
    writeFileSync(
      join(bundled, 'runtime.json'),
      JSON.stringify({
        node: process.execPath,
        worker: join(source, 'scripts/worker.mjs'),
        tasks,
        role,
        rg,
        profile: name,
        lockId,
        home: homedir(),
        boards: join(homedir(), '.hermes/kanban/boards'),
        path: [dirname(process.execPath), bin, '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
      }),
    )
    if (existing) hermes('profile', 'update', name, '--yes')
    else hermes('profile', 'install', dir, '--yes')
    if (existing && !isDeepStrictEqual(desired, yaml(join(installed, 'config.yaml'))))
      save(join(installed, 'config.yaml'), desired)
    const local = yaml(join(installed, 'config.yaml'))
    if (
      local.model.provider === 'copilot' &&
      !existsSync(join(installed, 'plugins/github-copilot/plugin.yaml'))
    )
      execFileSync('hermes', ['-p', name, 'plugins', 'install', 'github-copilot', '--enable', '--yes-deps'], {
        stdio: 'inherit',
        cwd: home,
      })
    if (!agentReady(role))
      throw Error('Check the installed Stackato plugin and any local config overrides for ' + name)
    console.log(
      existing ? 'Updated' : 'Installed',
      name,
      manifest.version,
      existing && !isDeepStrictEqual(local, config) ? '(kept local configuration)' : '',
    )
  }
} finally {
  rmSync(prepared, { recursive: true, force: true })
}
const projects = readRegistry()
const removed = new Set(removedProjects().map((p) => p.id))
for (const [id, entry] of Object.entries(defaults)) {
  if (removed.has(id)) continue
  const path = projects[id]?.repo ?? join(dirname(source), entry.directory)
  if (!projects[id] && Object.values(projects).some((p) => p.repo === path)) continue
  if (!existsSync(join(path, '.git'))) {
    console.log('No sibling checkout for', id)
    continue
  }
  register(projects, id, path, projects[id] ? undefined : entry.brief)
  console.log('Registered', id)
}
if (!existsSync(launcher)) symlinkSync(target, launcher)
