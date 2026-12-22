import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { copyFileSync, existsSync, writeFileSync, realpathSync, symlinkSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { source, tasks, home, profiles, roles, hermes, read, json, mkdir, register, readRegistry } from './core.mjs'

import { skills } from './workflows.mjs'
import { initPreferences } from './memory.mjs'
process.umask(0o077)
initPreferences()
if (!existsSync('/usr/bin/bwrap')) throw Error('Install Bubblewrap before setup.')
mkdir(tasks)
const bin = join(homedir(), '.local/bin')
mkdir(bin)
const launcher = join(bin,'stackato')
const target = join(source,'scripts/stackato.mjs')
if (lstatSync(launcher,{throwIfNoEntry:false}) && realpathSync(launcher) !== target) throw Error('An unrelated stackato executable already exists.')
const model = {provider:process.env.STACKATO_PROVIDER || 'copilot', default:process.env.STACKATO_MODEL || 'gpt-6.1-sol'}
const rg = execFileSync('sh',['-c','command -v rg || true'],{encoding:'utf8'}).trim()
for (const role of roles) {
  const name = 'stackato-'+role
  const dir = join(home,'distributions',name)
  const installed = join(profiles,name)
  const existing = existsSync(installed)
  const unchanged = existing && existsSync(join(dir,'config.yaml')) &&
    read(join(installed,'config.yaml'))===read(join(dir,'config.yaml'))
  if (existing && (!existsSync(join(installed,'distribution.yaml')) ||
      read(join(installed,'distribution.yaml')).match(/^source:\s*(\S+)/m)?.[1] !== dir)) throw Error('Not owned by this installer: '+installed)
  mkdir(dir)
  const prompt = read(join(source,'profiles',role+'.md'))
  writeFileSync(join(dir,'SOUL.md'), prompt+'\n'+read(join(source,'profiles/common.md')))
  writeFileSync(join(dir,'distribution.yaml'), [
    'name: '+name,'version: 2.0.0','description: '+prompt.split('\n')[0].slice(2),
    'hermes_requires: ">=0.22.5"', 'distribution_owned: [SOUL.md, config.yaml, skills]', ''
  ].join('\n'))
  const config = {
    model,
    tools:{tool_search:{enabled:'off'}},
    platform_toolsets:{cli:['kanban','todo','skills','stackato','no_mcp']},
    agent:{disabled_toolsets:['file','terminal','code_execution','web','browser','memory','session_search','delegation','cronjob','send_message','skills_hub','connections']},
    memory:{memory_enabled:false,user_profile_enabled:false},
    skills:{write_approval:true},
    plugins:{enabled:['stackato-guard']},
    mcp_servers:{}
  }
  const plugin=join(installed,'plugins/stackato-guard')
  if (existsSync(plugin)&&!existsSync(join(plugin,'runtime.json'))) throw Error('Unmanaged plugin directory: '+plugin)
  if(existing&&!unchanged) throw Error('Preserve custom config and reconcile Stackato tool permissions before updating '+name)
  // JSON is a YAML subset. Keep the generated machine paths out of the checkout.
  writeFileSync(join(dir,'config.yaml'),JSON.stringify(config,null,2)+'\n')
  for (const skill of skills) {
    mkdir(join(dir,'skills',skill))
    copyFileSync(join(source,'skills',skill,'SKILL.md'),join(dir,'skills',skill,'SKILL.md'))
  }
  if (role==='reviewer') {
    const lifecycle=join(homedir(),'.hermes/hermes-agent/skills/devops/sdlc-review/SKILL.md')
    if (existsSync(lifecycle)) {
      mkdir(join(dir,'skills/sdlc-review'))
      copyFileSync(lifecycle,join(dir,'skills/sdlc-review/SKILL.md'))
    }
  }
  if (existing) hermes('profile','update',name,'--yes',...(unchanged?['--force-config']:[]))
  else hermes('profile','install',dir,'--yes')
  if (read(join(installed,'SOUL.md')) !== read(join(dir,'SOUL.md'))) throw Error('Prompt mismatch: '+name)
  mkdir(plugin)
  copyFileSync(join(source,'scripts/hermes_plugin.py'),join(plugin,'__init__.py'))
  writeFileSync(join(plugin,'plugin.yaml'),'name: stackato-guard\nversion: "2.0.0"\ndescription: Stackato task authorization and evidence checks\nprovides_hooks: [pre_tool_call, post_tool_call]\n')
  writeFileSync(join(plugin,'runtime.json'),JSON.stringify({
    node:process.execPath,worker:join(source,'scripts/worker.mjs'),tasks,role,rg,
    home:homedir(),boards:join(homedir(),'.hermes/kanban/boards'),
    path:[dirname(process.execPath),bin,'/usr/local/bin','/usr/bin','/bin'].join(':')
  }))
  console.log(existing?'Updated':'Installed',name)
}
const projects=readRegistry()
for (const [id,entry] of Object.entries(json(join(source,'projects/catalog.json')))) {
  const path=join(dirname(source),entry.directory)
  if (!existsSync(join(path,'.git'))) {console.log('No sibling checkout for',id);continue}
  register(projects,id,path,entry.brief)
  console.log('Registered',id)
}
if (!existsSync(launcher)) symlinkSync(target,launcher)
