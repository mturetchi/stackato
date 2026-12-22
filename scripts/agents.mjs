import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {source,read,profiles,json,tasks,roles} from './core.mjs'

export const agentDir=role=>join(source,'agents',role)
export const pluginDir=join(source,'plugins/stackato-guard')
export function yaml(path){
  const data=read(path)
  try { return JSON.parse(data) } catch {}
  return JSON.parse(execFileSync('python3',['-c','import sys,json,yaml;print(json.dumps(yaml.safe_load(sys.stdin)))'],
    {input:data,encoding:'utf8'}))
}
export function agentSkills(role){
  const names=read(join(agentDir(role),'skills.txt')).split(/\s+/).filter(Boolean)
  if(!names.includes('maintenance-intake')||new Set(names).size!==names.length||
     names.some(name=>!/^[a-z0-9-]+$/.test(name)||!existsSync(join(source,'skills',name,'SKILL.md'))))
    throw Error('Invalid skill selection for '+role)
  return names
}
export function agentReady(role){
  const dir=join(profiles,'stackato-'+role)
  const plugin=join(dir,'plugins/stackato-guard')
  try {
    const config=yaml(join(dir,'config.yaml'))
    const runtime=json(join(plugin,'runtime.json'))
    const installed=yaml(join(dir,'distribution.yaml'))
    const manifest=yaml(join(agentDir(role),'distribution.yaml'))
    return installed.name===manifest.name&&installed.version===manifest.version&&
      (config.model.provider!=='copilot'||(config.plugins.enabled.includes('github-copilot')&&
        existsSync(join(dir,'plugins/github-copilot/plugin.yaml'))))&&runtime.tasks===tasks&&runtime.role===role&&runtime.worker===join(source,'scripts/worker.mjs')&&
      ['__init__.py','plugin.yaml'].every(file=>read(join(plugin,file))===read(join(pluginDir,file)))&&
      config.plugins.enabled.includes('stackato-guard')&&config.platform_toolsets.cli.includes('stackato')&&
      config.memory.memory_enabled===false&&config.memory.user_profile_enabled===false&&
      read(join(dir,'SOUL.md'))===read(join(agentDir(role),'SOUL.md'))+'\n'+read(join(source,'policies/worker.md'))&&
      agentSkills(role).every(s=>read(join(dir,'skills',s,'SKILL.md'))===read(join(source,'skills',s,'SKILL.md')))
  }catch{return false}
}

// Check local credential sources only. Environment placeholders can remain
// in Hermes' pool after the shell that exported them has exited.
export function needsCopilotLogin(role){
  const dir=join(profiles,'stackato-'+role)
  if(yaml(join(dir,'config.yaml')).model.provider!=='copilot') return false
  const env=join(dir,'.env')
  if(existsSync(env)&&/^(?:export[ \t]+)?(?:COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN)[ \t]*=[ \t]*[^\s#]/m.test(read(env))) return false
  const auth=join(dir,'auth.json')
  const rows=existsSync(auth)?json(auth).credential_pool?.copilot:[]
  return !rows?.some(row=>row.source&&!row.source.startsWith('env:'))
}

export function login(role){
  if(role&&!roles.includes(role)) throw Error('Choose a Stackato role: '+roles.join(', '))
  if(!process.stdin.isTTY) throw Error('Copilot sign-in requires an interactive terminal.')
  for(const name of role?[role]:roles){
    if(!agentReady(name)) throw Error('Install the Stackato agent first: '+name)
    if(!role&&!needsCopilotLogin(name)) continue
    if(yaml(join(profiles,'stackato-'+name,'config.yaml')).model.provider!=='copilot')
      throw Error('Use the configured provider’s Hermes sign-in flow.')
    console.log('Signing in stackato-'+name)
    execFileSync('hermes',['-p','stackato-'+name,'auth','add','copilot'],{stdio:'inherit'})
  }
}
