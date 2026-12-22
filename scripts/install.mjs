import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { copyFileSync, existsSync, rmSync, readdirSync, writeFileSync, realpathSync, symlinkSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { source, tasks, home, profiles, roles, hermes, read, json, mkdir, register, readRegistry } from './core.mjs'

import {agentDir,agentSkills,agentReady,pluginDir,yaml} from './agents.mjs'
import {mergeManaged} from './models.mjs'
import {save} from './core.mjs'
import {isDeepStrictEqual} from 'node:util'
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

const rg = execFileSync('sh',['-c','command -v rg || true'],{encoding:'utf8'}).trim()
for (const role of roles) {
  const name = 'stackato-'+role
  const dir = join(home,'distributions',name)
  const installed = join(profiles,name)
  const existing = existsSync(installed)
  const input=agentDir(role)
  const manifest=yaml(join(input,'distribution.yaml'))
  const selected=agentSkills(role)
  if(manifest.name!==name||manifest.version!=='3.0.0') throw Error('Invalid distribution: '+name)
  if(existing&&(!existsSync(join(installed,'distribution.yaml'))||
      yaml(join(installed,'distribution.yaml')).source!==dir)) throw Error('Unmanaged agent: '+name)
  const plugin=join(installed,'plugins/stackato-guard')
  if(existsSync(plugin)&&!existsSync(join(plugin,'runtime.json'))) throw Error('Unmanaged plugin: '+plugin)
  const before=existing?yaml(join(installed,'config.yaml')):null
  const old=existing&&existsSync(join(dir,'config.yaml'))?yaml(join(dir,'config.yaml')):null
  const config=yaml(join(input,'config.yaml'))
  if(process.env.STACKATO_PROVIDER) config.model.provider=process.env.STACKATO_PROVIDER
  if(process.env.STACKATO_MODEL) config.model.default=process.env.STACKATO_MODEL
  if(config.model.provider!=='copilot') config.plugins.enabled=config.plugins.enabled.filter(n=>n!=='github-copilot')
  if(config.model.provider=== 'copilot'&&!config.plugins.enabled.includes('github-copilot'))config.plugins.enabled.push('github-copilot')
  const desired=existing?mergeManaged(before,old,config):config
  mkdir(dir)
  copyFileSync(join(input,'distribution.yaml'),join(dir,'distribution.yaml'))
  writeFileSync(join(dir,'SOUL.md'),read(join(input,'SOUL.md'))+'\n'+read(join(source,'policies/worker.md')))
  writeFileSync(join(dir,'config.yaml'),JSON.stringify(config,null,2)+'\n')
  const obsolete=[]
  const oldSkills=join(dir,'skills')
  if(existsSync(oldSkills)) for(const skill of readdirSync(oldSkills)){
    if(selected.includes(skill)||skill==='sdlc-review') continue
    const old=join(oldSkills,skill,'SKILL.md')
    const active=join(installed,'skills',skill,'SKILL.md')
    if(existsSync(old)&&existsSync(active)&&read(old)===read(active)) obsolete.push([active,read(old)])
    rmSync(join(oldSkills,skill),{recursive:true,force:true})
  }
  for(const skill of selected){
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
  const bundled=join(dir,'plugins/stackato-guard')
  mkdir(bundled)
  for(const file of ['__init__.py','plugin.yaml']) copyFileSync(join(pluginDir,file),join(bundled,file))
  writeFileSync(join(bundled,'runtime.json'),JSON.stringify({
    node:process.execPath,worker:join(source,'scripts/worker.mjs'),tasks,role,rg,
    home:homedir(),boards:join(homedir(),'.hermes/kanban/boards'),
    path:[dirname(process.execPath),bin,'/usr/local/bin','/usr/bin','/bin'].join(':')
  }))
  if(existing) hermes('profile','update',name,'--yes')
  else hermes('profile','install',dir,'--yes')
  if(existing&&!isDeepStrictEqual(desired,yaml(join(installed,'config.yaml'))))save(join(installed,'config.yaml'),desired)
  const local=yaml(join(installed,'config.yaml'))
  if(local.model.provider==='copilot'&&!existsSync(join(installed,'plugins/github-copilot/plugin.yaml')))
    execFileSync('hermes',['-p',name,'plugins','install','github-copilot','--enable','--yes-deps'],{stdio:'inherit',cwd:home})
  if(!agentReady(role))
    throw Error('Check the installed Stackato plugin and any local config overrides for '+name)
  for(const [path,prior] of obsolete) if(existsSync(path)&&read(path)===prior) rmSync(path)
  console.log(existing?'Updated':'Installed',name,manifest.version,existing&&!isDeepStrictEqual(local,config)?'(kept local configuration)':'')
}
const projects=readRegistry()
for (const [id,entry] of Object.entries(json(join(source,'projects/catalog.json')))) {
  const path=join(dirname(source),entry.directory)
  if (!existsSync(join(path,'.git'))) {console.log('No sibling checkout for',id);continue}
  register(projects,id,path,entry.brief)
  console.log('Registered',id)
}
if (!existsSync(launcher)) symlinkSync(target,launcher)
