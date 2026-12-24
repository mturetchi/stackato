import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { renameSync, readFileSync, mkdirSync, writeFileSync, realpathSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const source = dirname(dirname(fileURLToPath(import.meta.url)))
export const home = join(homedir(), '.local/share/stackato')
export const tasks = join(home, 'tasks')
export const registry = join(home, 'projects.json')
export const profiles = join(homedir(), '.hermes/profiles')
import hosts from '../bmad/hosts.json' with {type:'json'}
export const roles = Object.keys(hosts)
export function profileFor(role) {
  if (!Object.hasOwn(hosts,role)) throw Error('Unknown BMAD role: '+role)
  return hosts[role]
}
// Historical task runs keep the profile name used by Hermes at execution time.
export function roleFor(name) {
  return roles.find(role => hosts[role] === name) ?? name?.replace(/^stackato-/, '')
}
export const board = id => 'stackato-' + id
export const read = file => readFileSync(file,'utf8')
export const json = file => JSON.parse(read(file))
export const save = (file,value) => {
  const temp=file+'.'+randomUUID()
  writeFileSync(temp, JSON.stringify(value,null,2)+'\n', {mode:0o600})
  renameSync(temp,file)
}
export const mkdir = dir => mkdirSync(dir, {recursive:true, mode:0o700})
export const git = (cwd,...args) => execFileSync('git',['-c','core.hooksPath=/dev/null',...args], {cwd,encoding:'utf8',maxBuffer:64*1024*1024}).trim()
function runtimeEnv() {
  mkdir(home)
  const env = {...process.env, COLUMNS:'220'}
  for (const key of Object.keys(env)) {
    if (/^HERMES_(KANBAN_|HOME$|PROFILE)/.test(key)) delete env[key]
  }
  return env
}
export function ensureGateway(){
  // A full gateway ensure can replace a session owner and start the user's
  // messaging adapters. The embedded Kanban dispatcher also runs in session mode.
  const options={env:runtimeEnv(),cwd:home,encoding:'utf8'}
  const runtime=JSON.parse(execFileSync('hermes',['--print-runtime-command'],options))
  const bootstrap=runtime.pop()
  if(!bootstrap.includes('runpy.run_module(')) throw Error('Unrecognized Hermes runtime bootstrap.')
  const command=bootstrap.split('runpy.run_module(')[0]+[
    'from hermes_cli.gateway_runtime import ensure_gateway_runtime',
    'result=ensure_gateway_runtime(os.environ["HERMES_HOME"],idle_exit=True,sessions_only=True,replace_existing=False)',
    'sys.exit(0 if result.state=="ready" else "Gateway unavailable: "+str(result.state))'
  ].join('; ')
  execFileSync(runtime[0],[...runtime.slice(1),command],options)
}
export function hermes(...args) {
  return execFileSync('hermes',['-p','default',...args], {env:runtimeEnv(), cwd:home,encoding:'utf8',maxBuffer:16*1024*1024}).trim()
}
export const kanban = (id,...args) => hermes('kanban','--board',board(id),...args)
export function register(projects,id,path,brief) {
  if (!/^[a-z][a-z0-9-]{0,38}$/.test(id) || ['xyz','unknown','constructor'].includes(id)) throw Error('Choose an unambiguous lowercase project ID.')
  const repo = realpathSync(resolve(path))
  if (git(repo,'rev-parse','--show-toplevel') !== repo) throw Error('Supply the repository root.')
  if (Object.hasOwn(projects,id) && projects[id].repo !== repo) throw Error('Project ID already bound to another repository.')
  const boards = JSON.parse(hermes('kanban','boards','list','--json'))
  if (!boards.some(b=>b.slug===board(id))) {
    hermes('kanban','boards','create',board(id),'--name','Stackato · '+id)
  } else if (!Object.hasOwn(projects,id)) throw Error('Existing board has no local registration: '+board(id))
  projects[id] = {repo, brief: brief ?? projects[id]?.brief ?? 'Inspect repository instructions and documented build/test commands before acting.'}
  save(registry,projects)
}
export function readRegistry() { return existsSync(registry) ? json(registry) : {} }
