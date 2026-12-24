import {randomUUID,createHash} from 'node:crypto'
import {existsSync,realpathSync,mkdirSync,rmSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {git,mkdir,tasks,readRegistry} from './core.mjs'

export const checkout=info=>info.checkout||info.workspace
const commonDir=repo=>realpathSync(git(repo,'rev-parse','--path-format=absolute','--git-common-dir'))
const branchName=repo=>git(repo,'branch','--show-current')
// Use the same SSH endpoint as the read-only PR snapshot without rewriting the user's remote.
export const originTransport = ['-c','url.git@ssh.bitbucket.org:.insteadOf=git@bitbucket.org:',
  '-c','url.ssh://git@ssh.bitbucket.org/.insteadOf=ssh://git@bitbucket.org/',
  '-c','url.ssh://git@ssh.bitbucket.org:.insteadOf=ssh://git@bitbucket.org:']
export function remoteIdentity(repo){
  const urls=git(repo,'remote','get-url','--push','--all','origin').split('\n')
  const mirror=git(repo,'config','--type=bool','--default=false','--get','remote.origin.mirror')
  if(urls.length!==1||!urls[0]||mirror==='true')
    throw Error('Expected a single, non-mirror origin push destination.')
  return createHash('sha256').update(urls[0]).digest('hex')
}

export function repository(id,repo,head,options,storage=tasks){
  const inPlace=options['in-place']
  const token=randomUUID()
  const branch=inPlace?branchName(repo):options.branch||'codex/stackato-'+id+'-'+token.slice(0,8)
  if(!branch||branch.startsWith('-')||branch==='HEAD'||branch.includes('@{')) throw Error('Choose an attached Git branch.')
  git(repo,'check-ref-format','refs/heads/'+branch)
  const origin=options.push?remoteIdentity(repo):undefined
  const dir=join(storage,id,'run-'+token)
  mkdir(dirname(dir))
  mkdirSync(dir,{mode:0o700})
  const workspace=join(dir,'repo')
  // Keep the Kanban assignment and journal private even for an in-place checkout.
  if(inPlace) mkdir(workspace)
  else {
    try {git(repo,'worktree','add','--quiet','-b',branch,workspace,head)}
    catch(err){rmSync(dir,{recursive:true,force:true});throw err}
  }
  const info={id,workspace,repo,branch,head,baseline:head,write:true,mode:inPlace?'in-place':'worktree',
    checkout:inPlace?repo:workspace,push:!!options.push,origin}
  const cache=join(homedir(),'.nuget/packages')
  if(existsSync(cache)) info.nuget=cache
  return info
}

export function validateCheckout(info){
  if(!info.checkout) return
  const repo=readRegistry()[info.id]?.repo
  const path=checkout(info)
  if(!info.write||repo!==info.repo||path!==(info.mode==='in-place'?repo:info.workspace)||
     realpathSync(path)!==path||git(path,'rev-parse','--show-toplevel')!==path||commonDir(path)!==commonDir(repo))
    throw Error('The assigned Git checkout no longer matches the registered repository.')
  if(branchName(path)!==info.branch) throw Error('Branch changed. Restore the assigned branch before continuing.')
}

export function hostCommand(info,command,rg){
  validateCheckout(info)
  const env={...process.env,HOME:homedir(),GIT_TERMINAL_PROMPT:'0',PATH:(rg?dirname(rg)+':':'')+process.env.PATH}
  const out=spawnSync('/bin/bash',['--noprofile','--norc','-c',command],{
    cwd:checkout(info),env,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024,killSignal:'SIGKILL'})
  return {status:out.status,error:out.error?.message,output:((out.stdout||'')+(out.stderr||'')).slice(-18000)}
}

// Push only the reviewed commit, even if another process moves the local branch.
export function pushApproved(info,state,card,destination=info.branch){
  if(!info.checkout||info.cards[card]!=='developer'||state.approval?.card!==card||
     state.approval.role!=='reviewer'||state.approval.fingerprint!==state.fingerprint)
    throw Error('An independent approval of this Git candidate is required.')
  validateCheckout(info)
  const repo=checkout(info)
  const sha=git(repo,'rev-parse','HEAD')
  if(sha!==state.approval.commit||sha===info.head||git(repo,'status','--porcelain','--untracked-files=all'))
    throw Error('Push requires a clean, committed and unchanged reviewed candidate.')
  git(repo,'merge-base','--is-ancestor',info.head,sha)
  const origin=remoteIdentity(repo)
  if(info.origin&&info.origin!==origin) throw Error('The origin push destination changed after task creation.')
  if(destination!==info.branch && (!info.remediation || destination!==info.remediation.source))
    throw Error('Unrecognized push destination.')
  git(repo,'check-ref-format','refs/heads/'+destination)
  const result=spawnSync('git',[...originTransport,'-c','push.followTags=false','push','--porcelain','--no-force',
    '--recurse-submodules=no','origin',sha+':refs/heads/'+destination],{cwd:repo,encoding:'utf8',
    env:{...process.env,GIT_TERMINAL_PROMPT:'0'},timeout:60000})
  if(result.status!==0) throw Error('Git push failed. Check SSH authentication, hooks, branch protection and remote history.')
  return {remote:'origin',branch:destination,commit:sha,at:new Date().toISOString()}
}
