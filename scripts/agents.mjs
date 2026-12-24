import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {existsSync,lstatSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {source,read,profiles,json,tasks,roles,home} from './core.mjs'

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
export const instructions=role=>read(join(agentDir(role),'SOUL.md'))+'\n'+read(join(source,'policies/worker.md'))

function replaceInstructions(path,previous,next){
  const temp=path+'.'+randomUUID()
  try {
    writeFileSync(temp,next,{flag:'wx',mode:0o600})
    if(!lstatSync(path).isFile()||read(path)!==previous) throw Error('Instructions changed during update.')
    renameSync(temp,path)
  } finally {rmSync(temp,{force:true})}
}

// The distribution is the last managed copy. Preserve local edits, and never
// update prompts when the plugin, permissions or installed skills fail checks.
export function profileStatus(role,{sync=false,config}={}){
  const name='stackato-'+role
  const dir=join(profiles,name)
  const plugin=join(dir,'plugins/stackato-guard')
  const installed=existsSync(join(dir,'distribution.yaml'))
  const problem=installationIssue=>({installed,ready:false,installationIssue})
  if(!installed) return problem('Hermes profile is missing. Install the Stackato agents.')
  try {
    config??=yaml(join(dir,'config.yaml'))
    const runtime=json(join(plugin,'runtime.json'))
    const local=yaml(join(dir,'distribution.yaml'))
    const manifest=yaml(join(agentDir(role),'distribution.yaml'))
    if(local.name!==manifest.name||local.version!==manifest.version)
      return problem('Profile version mismatch. Update the Stackato agents.')
    if(config.model.provider==='openai-codex'&&
       (config.auth?.adopt_external_logins!==false||config.fallback_model?.length||config.fallback_model?.model))
      return problem('Check the Codex credential and fallback settings in the Hermes profile.')
    if(config.model.provider==='copilot'&&(!config.plugins.enabled.includes('github-copilot')||
       !existsSync(join(dir,'plugins/github-copilot/plugin.yaml'))))
      return problem('The Copilot plugin is missing or disabled.')
    if(runtime.tasks!==tasks||runtime.role!==role||runtime.worker!==join(source,'scripts/worker.mjs')||
       !['__init__.py','plugin.yaml'].every(file=>read(join(plugin,file))===read(join(pluginDir,file)))||
       !config.plugins.enabled.includes('stackato-guard')||!config.platform_toolsets.cli.includes('stackato')||
       config.memory.memory_enabled!==false||config.memory.user_profile_enabled!==false)
      return problem('Check the Stackato guard, tools and memory settings in the Hermes profile.')
    if(!agentSkills(role).every(s=>read(join(dir,'skills',s,'SKILL.md'))===read(join(source,'skills',s,'SKILL.md'))))
      return problem('Installed skills differ from Stackato. Update the agent distribution.')
    const path=join(dir,'SOUL.md')
    const current=read(path), expected=instructions(role)
    if(current!==expected){
      const distribution=join(home,'distributions',name)
      const baseline=join(distribution,'SOUL.md')
      if(local.source!==distribution||!lstatSync(path).isFile()||!lstatSync(baseline).isFile()||read(baseline)!==current)
        return problem('Local SOUL.md differs from the managed copy. Review the local changes before updating.')
      if(!sync) return problem('Agent instructions will update on the next request.')
      replaceInstructions(path,current,expected)
      try { replaceInstructions(baseline,current,expected) }
      catch(error){replaceInstructions(path,expected,current);throw error}
    }
    return {installed,ready:true}
  }catch{return problem('Cannot validate the Hermes profile. Check its configuration and managed files.')}
}

export const agentReady=role=>profileStatus(role).ready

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

export function credentialStatus(role) {
  const dir=join(profiles,'stackato-'+role)
  const cfg=yaml(join(dir,'config.yaml'))
  const provider=cfg.model.provider
  if(provider!=='openai-codex')return provider==='copilot'&&needsCopilotLogin(role)?'unauthenticated':'unverified'
  if(cfg.auth?.adopt_external_logins!==false)return 'unverified'
  for (const path of [join(dir,'auth.json'),join(profiles,'..','auth.json')]){
    if(!existsSync(path))continue
    const rows=json(path).credential_pool?.[provider]||[]
    if(!rows.length)continue
    if(rows.every(row=>row.last_error_code===429&&row.last_error_reset_at>Date.now()/1000))return 'rate-limited'
    return rows.some(r=>r.access_token&&r.refresh_token)?'unverified':'unauthenticated'
  }
  return 'unauthenticated'
}
export function login(role){
  if(role&&!roles.includes(role))throw Error('Choose a Stackato role: '+roles.join(', '))
  if(!process.stdin.isTTY)throw Error('Use Settings in the Stackato desktop app or an interactive terminal.')
  const seen=new Set()
  for(const name of role?[role]:roles){
    if(!agentReady(name))throw Error('Install the Stackato agent first: '+name)
    const provider=yaml(join(profiles,'stackato-'+name,'config.yaml')).model.provider
    const shared=provider==='openai-codex'
    const target=shared?'default':'stackato-'+name
    if(seen.has(target)||(!role&&credentialStatus(name)!=='unauthenticated'))continue
    seen.add(target)
    if(!/^[a-z][a-z0-9-]+$/.test(provider))throw Error('Invalid provider.')
    console.log('Signing in',provider,shared?'for the shared Hermes credential pool':target)
    const env={...process.env}
    if(shared)Object.assign(env,{HERMES_HOME:join(profiles,'..'),HERMES_PROFILE:'default',CODEX_HOME:join(profiles,'..','no-external-login')})
    execFileSync('hermes',['-p',target,'auth','add',provider],{stdio:'inherit',env})
  }
}
