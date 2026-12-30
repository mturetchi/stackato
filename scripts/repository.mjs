import {randomUUID,createHash} from 'node:crypto'
import {existsSync,realpathSync,mkdirSync,rmSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {git,mkdir,tasks,readRegistry} from './core.mjs'
import {reviewUrl,matchesRevisions} from './review.mjs'
import {fetchMergeTips,verifyMerge} from './conflicts.mjs'
import {readPullRequest} from '../packages/hermes-client/atlassian.mjs'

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

// The project origin was matched to the Bitbucket URL at review intake.
// Pin its push location as well, including for tasks without automatic push.
export function sourceOrigin(repo,source,destination){
  if(!source||!destination||source===destination||source.startsWith('-')||
     /^(HEAD|main|master|production|develop|development|release)$/i.test(source))
    throw Error('Choose a PR with a dedicated source branch for fixes.')
  git(repo,'check-ref-format','refs/heads/'+source)
  if(git(repo,'remote','get-url','--push','origin')!==git(repo,'remote','get-url','origin'))
    throw Error('The PR requires matching fetch and push destinations.')
  return remoteIdentity(repo)
}

export function sourcePR(info){
  const fix=info.remediation
  if(!fix?.sameBranch||fix.head!==info.head||fix.source!==info.branch||!fix.origin||
     fix.origin!==info.origin||fix.origin!==sourceOrigin(checkout(info),fix.source,fix.destination))
    throw Error('The assigned PR branch, revision or origin changed.')
  return {id:fix.target.prId,source:fix.source,url:reviewUrl(fix.target)}
}

// Linked worktrees share branch refs. Use a private local clone so the user
// can keep the same branch open, including unpublished commits and edits.
function cloneSource(repo,workspace,head,branch,fix){
  git(repo,'clone','--local','--quiet','--no-checkout','--no-tags','--template=','--',repo,workspace)
  git(workspace,'remote','remove','origin')
  git(workspace,'remote','add','origin',git(repo,'remote','get-url','origin'))
  for(const key of ['user.name','user.email']){
    const value=spawnSync('git',['config','--local','--get',key],{cwd:repo,encoding:'utf8'})
    if(value.status===0) git(workspace,'config',key,value.stdout.trim())
  }
  if(fix.merge) fetchMergeTips(workspace,repo,fix)
  git(workspace,'checkout','-q','--no-track','-B',branch,head,'--')
}

export function repository(id,repo,head,options,storage=tasks){
  const inPlace=options['in-place']
  const fix=options.prFix
  if(fix&&(!fix.sameBranch||inPlace||options.branch||fix.head!==head||
     sourceOrigin(repo,fix.source,fix.destination)!==fix.origin))
    throw Error('The PR fix requires its original source branch and reviewed revision.')
  const token=randomUUID()
  const branch=inPlace?branchName(repo):fix?.source||options.branch||'codex/stackato-'+id+'-'+token.slice(0,8)
  if(!branch||branch.startsWith('-')||branch==='HEAD'||branch.includes('@{')) throw Error('Choose an attached Git branch.')
  git(repo,'check-ref-format','refs/heads/'+branch)
  const origin=options.push||fix?remoteIdentity(repo):undefined
  const dir=join(storage,id,'run-'+token)
  mkdir(dirname(dir))
  mkdirSync(dir,{mode:0o700})
  const workspace=join(dir,'repo')
  // Keep the Kanban assignment and journal private even for an in-place checkout.
  if(inPlace) mkdir(workspace)
  else {
    try {
      if(fix) cloneSource(repo,workspace,head,branch,fix)
      else git(repo,'worktree','add','--quiet','-b',branch,workspace,head)
    }
    catch(err){rmSync(dir,{recursive:true,force:true});throw err}
  }
  const info={id,workspace,repo,branch,head,baseline:head,write:true,mode:inPlace?'in-place':'worktree',
    checkout:inPlace?repo:workspace,push:!!options.push,origin}
  if(fix) info.remediation=fix
  const cache=join(homedir(),'.nuget/packages')
  if(existsSync(cache)) info.nuget=cache
  return info
}

export function validateCheckout(info){
  if(!info.checkout) return
  const repo=readRegistry()[info.id]?.repo
  const path=checkout(info)
  const isolated=info.remediation?.sameBranch
  if(!info.write||repo!==info.repo||path!==(info.mode==='in-place'?repo:info.workspace)||
     realpathSync(path)!==path||git(path,'rev-parse','--show-toplevel')!==path||
     commonDir(path)!==(isolated?join(path,'.git'):commonDir(repo)))
    throw Error('The assigned Git checkout no longer matches the registered repository.')
  if(isolated){
    sourcePR(info)
    if(info.mode!=='worktree'||repo===path||remoteIdentity(repo)!==info.origin)
      throw Error('The registered PR origin or checkout changed.')
  }
  if(branchName(path)!==info.branch) throw Error('Branch changed. Restore the assigned branch before continuing.')
}

export function hostCommand(info,command,rg){
  validateCheckout(info)
  const env={...process.env,HOME:homedir(),GIT_TERMINAL_PROMPT:'0',PATH:(rg?dirname(rg)+':':'')+process.env.PATH}
  const out=spawnSync('/bin/bash',['--noprofile','--norc','-c',command],{
    cwd:checkout(info),env,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024,killSignal:'SIGKILL'})
  return {status:out.status,error:out.error?.message,output:((out.stdout||'')+(out.stderr||'')).slice(-18000)}
}

export function checkSource(info, plan, lookup = readPullRequest) {
  if (!plan.pr) throw Error('No verified pull request source for this assignment.')
  const { target } = info.remediation
  const repo = target.workspaceId + '/' + target.repoId
  const pr = lookup(target, true)
  if (
    pr.state !== 'OPEN' ||
    pr.id !== plan.pr.id ||
    pr.url !== plan.pr.url ||
    pr.sourceRepo !== repo ||
    pr.destinationRepo !== repo ||
    pr.source !== plan.pr.source ||
    (info.remediation.destination && info.remediation.destination !== pr.destination) ||
    !pr.destination ||
    pr.destination === pr.source ||
    !/^[a-f0-9]{12,40}$/.test(pr.head) ||
    !plan.base.startsWith(pr.head)
  )
    throw Error('The PR changed or closed. Review the latest revision before pushing.')
  if(info.remediation.merge){
    if(!matchesRevisions(pr,target,plan.base,info.remediation.destinationHead))
      throw Error('The PR destination changed. Resolve conflicts against the latest revision.')
    verifyTip(info,pr.destination,info.remediation.destinationHead,'The destination branch moved. Resolve conflicts again.')
  }
  verifyTip(info,pr.source,plan.base,'The PR source moved. Review its latest revision first.')
}

function verifyTip(info,branch,expected,error){
  const ref = 'refs/heads/' + branch
  const result = spawnSync('git', [...originTransport, 'ls-remote', '--refs', 'origin', ref], {
    cwd: checkout(info),
    stdio: 'pipe',
    encoding: 'utf8',
    timeout: 12000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.status !== 0) throw Error('Could not verify the remote PR source. Check the branch in Bitbucket.')
  if (result.stdout.trim() !== expected + '\t' + ref) throw Error(error)
}

// Push only the reviewed commit, even if another process moves the local branch.
export function pushApproved(info,state,card,destination=info.branch,lookup=readPullRequest,acceptance){
  if(!info.checkout||info.cards[card]!=='developer'||state.approval?.card!==card||
     state.approval.role!=='reviewer'||state.approval.fingerprint!==state.fingerprint)
    throw Error('An independent approval of this Git candidate is required.')
  if((state.handoff?.merge||state.fixComparison||state.approval.comparison)&&(!state.approval.comparison||state.approval.comparison!==acceptance))
    throw Error('Explicit acceptance of this merge comparison is required.')
  validateCheckout(info)
  const repo=checkout(info)
  const fix=info.remediation
  verifyMerge(info)
  let pr
  if(fix?.sameBranch||destination!==info.branch){
    if(!fix||fix.merged||destination!==fix.source) throw Error('Unrecognized push destination.')
    pr=fix.sameBranch?sourcePR(info):{id:fix.target.prId,source:fix.source,url:reviewUrl(fix.target)}
    checkSource(info,{pr,base:info.head},lookup)
    validateCheckout(info)
  }
  const sha=git(repo,'rev-parse','HEAD')
  if(sha!==state.approval.commit||sha===info.head||git(repo,'status','--porcelain','--untracked-files=all'))
    throw Error('Push requires a clean, committed and unchanged reviewed candidate.')
  git(repo,'--no-replace-objects','merge-base','--is-ancestor',info.head,sha)
  const origin=remoteIdentity(repo)
  if(info.origin&&info.origin!==origin) throw Error('The origin push destination changed after task creation.')
  const ref='refs/heads/'+destination
  git(repo,'check-ref-format',ref)
  // Ancestry above enforces fast-forward only. The explicit lease also rejects
  // a deletion or rewind between ls-remote and the server's atomic ref update.
  const guard=pr?'--force-with-lease='+ref+':'+info.head:'--no-force'
  const result=spawnSync('git',[...originTransport,'-c','push.followTags=false','push','--porcelain',guard,
    '--recurse-submodules=no','origin',sha+':'+ref],{cwd:repo,encoding:'utf8',
    env:{...process.env,GIT_TERMINAL_PROMPT:'0'},timeout:pr?40000:60000})
  if(pr&&result.status!==0&&/stale info|cannot lock ref/.test(result.stdout+' '+result.stderr))
    throw Error('The PR source moved during delivery. Review its latest revision first.')
  if(result.status!==0) throw Error('Git push failed. Check SSH authentication, hooks, branch protection and remote history.')
  if(pr) verifyTip(info,destination,sha,'Push sent but the PR branch tip could not be confirmed. Check Bitbucket.')
  return {remote:'origin',branch:destination,commit:sha,at:new Date().toISOString(),
    ...(pr?{prId:String(pr.id),prUrl:pr.url}:{})}
}
