#!/usr/bin/env node
import { profileFor, roleFor } from './core.mjs'
import {targetFor} from './review.mjs'
import {pilot,stages as pilotStages} from './quality-policy.mjs'
import {effective} from './models.mjs'
import {assign,assignment,resume,dispatchBoard} from '../packages/core/assignments.mjs'
import { parseArgs } from 'node:util'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { roles, board, git, hermes, kanban, json, readRegistry, register, tasks, mkdir } from './core.mjs'
import { resolveRevision } from './snapshot.mjs'
import { sandbox } from './workspace.mjs'

import {checkout} from './repository.mjs'
import {gate} from './verification.mjs'
import {memory,onboard} from './memory.mjs'
import {agentReady as profileReady,profileStatus,login,credentialStatus} from './agents.mjs'
import {intent} from './routing.mjs'
import {flows,progress,refresh,selectSkills,deliver} from './workflows.mjs'
process.umask(0o077)
const help = `Stackato · Hermes project agents
  stackato projects | doctor | login [role] | register <project> <repo>
  stackato task <project> "request" [--preview | --hold] [--push]
  stackato progress <project> <card>
  stackato <action> <project> "request" [--base REF] [--working] [--nuget] [--hold] [--preview]
  stackato status <project> [card] | dispatch <project> | resume <project> <card>
  stackato path <project> <card> | diff <project> <card> | push <project> <card>
  stackato build|fix-bug|implement-feature <project> "request" [--branch NAME | --in-place | --snapshot] [--push]
  stackato memory <runtime|install|rollback>
  stackato memory <lessons|approve|forget|invalidate|timeline> <project> [lesson ID]
  stackato memory <list|show|approve|forget> <project> [entry]
  stackato onboard-project <project> [--local | --hold | --preview]
  stackato resume-task <project> <card> | evidence <project> <card>
Actions: ${Object.keys(flows).join(', ')}
The default input is committed HEAD. --working includes tracked edits only.
--base selects a review baseline. --nuget exposes the local package cache read-only.
--preview makes no card or copy. --hold creates a blocked card without sending it to a model.
Coding tasks run Developer commands with host account permissions in a new Git worktree.
--in-place edits your current checkout. --push publishes the approved commit to origin.
--snapshot keeps Developer offline in a private copy. Requests go to the configured model on dispatch.`

function doctor(projects) {
  const boards=JSON.parse(hermes('kanban','boards','list','--json'))
  let errors=0
  function check(ok,label){ console.log(ok?'OK':'FAIL',label); if(!ok) errors++ }
  const missing=[]
  for (const role of roles) {
    const name=profileFor(role)
    const {ready,installationIssue}=profileStatus(role)
    if(!ready){check(false,name+' · '+installationIssue);continue}
    const cfg=effective(role)
    const state=credentialStatus(role)
    check(true,[name,cfg.provider,cfg.model,cfg.effort,cfg.adaptive?'adaptive':'pinned',state].join(' · '))
    if(state==='unauthenticated')missing.push(role)
  }
  for (const [id,{repo}] of Object.entries(projects)) {
    const ok=existsSync(join(repo,'.git')) && boards.some(b=>b.slug===board(id))
    check(ok,id+' '+(ok?resolveRevision(repo,'HEAD').slice(0,10):'missing repository or board'))
  }
  const temp=mkdtempSync(join(tmpdir(),'stackato-check-'))
  try {
    mkdir(join(temp,'.git'))
    const test=sandbox(temp,false,'test ! -d /home && ! touch /work/forbidden && ! touch /work/.git/forbidden')
    check(test.status===0 && !existsSync(join(temp,'forbidden')),'Bubblewrap read-only workspace')
  } finally {rmSync(temp,{recursive:true})}
  console.log('Coding tasks: full Developer host access in a real Git worktree. --in-place selects your checkout.')
  if(missing.length) console.log('WARN No configured provider login detected for',missing.join(', '),'· stackato login')
  console.log('Local checks only. Model authorization and live inference are not tested.')
  if(errors) process.exitCode=1
}

function checkQuota(agents){
  for(const role of new Set(agents)){
    if(credentialStatus(role)==='rate-limited')throw Error('Quota exhausted for '+role+'. Retry manually after the reset.')
  }
}
function dispatch(id) {
  checkQuota(roles)
  if(!roles.every(profileReady)) throw Error('Stackato installation incomplete. Run the installer before dispatch.')
  const result=dispatchBoard(id)
  if(result.spawned.length) for(const item of result.spawned) console.log('Dispatched',item.task_id,item.assignee)
  else console.log('No new worker started. Check board status and pending handoffs.')
}

async function main() {
  const {positionals:[action,id,...rest],values:options}=parseArgs({allowPositionals:true, options:{
    'in-place':{type:'boolean'},snapshot:{type:'boolean'},branch:{type:'string'},push:{type:'boolean'},
    'no-dispatch':{type:'boolean'},local:{type:'boolean'},base:{type:'string'},working:{type:'boolean'},nuget:{type:'boolean'},hold:{type:'boolean'},
    preview:{type:'boolean'},help:{type:'boolean',short:'h'}
  }})
  const projects=readRegistry()
  if(!action || options.help || action==='help') return console.log(help)
  if(action==='login') return login(id)
  if(action==='doctor') return doctor(projects)
  if(action==='projects') return Object.entries(projects).forEach(([name,p])=>console.log(name,p.repo))
  if(action==='register' && id && rest.length===1) {
    register(projects,id,rest[0])
    return console.log('Registered',id)
  }
  if(action==='memory'){
    const runtime=await import('../packages/engram-client/index.mjs')
    if(id==='runtime')return console.log(JSON.stringify(runtime.settings()))
    if(id==='install'||id==='rollback')return console.log(JSON.stringify(await runtime.install(id==='rollback')))
    if(id==='lessons'||/^[a-f0-9]{24}$/.test(rest[1]||'')){
      const m=await import('../packages/memory/store.mjs')
      m.registered(rest[0])
      return console.log(JSON.stringify(id==='lessons'?m.list(rest[0]):id==='show'?m.entry(rest[0],rest[1]):await m.act(rest[0],rest[1],id),null,2))
    }
    if(rest.length!==(id==='list'?1:2)) throw Error('Use memory list PROJECT or memory show|approve|forget PROJECT ENTRY_ID.')
    return console.log(JSON.stringify(memory(id,rest[0],rest[1]),null,2))
  }
  if(options.local&&action!=='onboard-project') throw Error('--local is only for onboarding.')
  if(!Object.hasOwn(projects,id)) throw Error('Choose one project ID: '+Object.keys(projects).join(', '))
  const {repo,brief}=projects[id]
  if((options['in-place']||options.branch!==undefined||options.push||options.snapshot)&&action!=='task'&&!flows[action]?.includes('developer'))
    throw Error('Use repository options with build, fix-bug or implement-feature.')
  if(action==='status'){
    if(!rest.length) return console.log(kanban(id,'list'))
    const card=rest[0]
    if(!/^t_[a-z0-9_-]+$/i.test(card)) throw Error('Specify a Hermes card ID.')
    console.log(kanban(id,'show',card))
    const {task}=JSON.parse(kanban(id,'show',card,'--json'))
    const dir=dirname(task.workspace_path||'')
    if(dirname(dir)===join(tasks,id)&&existsSync(join(dir,'task.json'))){
      const info=json(join(dir,'task.json'))
      if(info.cards?.[card]==='developer'&&info.checkout){
        const state=json(join(dir,'state.json'))
        console.log('Git:',info.mode,info.branch,checkout(info))
        if(state.delivery) console.log('Push:',state.delivery.status,state.delivery.commit||state.delivery.error)
        else if(info.push) console.log('Push requested. No confirmed delivery yet. Check evidence before retrying.')
      }
    }
    return
  }
  if(action==='dispatch') return options.preview?console.log('Would dispatch',id):dispatch(id)
  if(['progress','resume','resume-task','path','diff','evidence','push'].includes(action)){
    const card=rest[0]
    if(!/^t_[a-z0-9_-]+$/i.test(card)) throw Error('Specify a Hermes card ID.')
    const {task}=JSON.parse(kanban(id,'show',card,'--json'))
    const info=assignment(id,task)
    if(action==='progress'){
      if(!info.cards?.[card]) throw Error('Unknown task card.')
      return console.log(JSON.stringify(progress(info,refresh(info,false)),null,2))
    }
    const cwd=checkout(info)
    if(action==='path') return console.log(cwd)
    if(action==='diff'){
      execFileSync('git',['diff','--no-ext-diff','--no-textconv',...(info.checkout?[info.head]:[]),'--'],{cwd,stdio:'inherit'})
      return console.log('New files:',git(cwd,'ls-files','--others','--exclude-standard')||'(none)')
    }
    if(action==='push'){
      if(task.status!=='done'||!info.checkout) throw Error('Select a completed implementation in a real repository.')
      const state=refresh(info,false)
      if(!state.approval||state.approval.card!==card) throw Error('A current independent approval is required.')
      gate(info,state,state.approval)
      if(options.preview) return console.log('Would push',state.approval.commit,'to origin',info.branch)
      const delivery=deliver(info,state,card)
      if(delivery.status!=='pushed') throw Error(delivery.error)
      return console.log('Pushed',delivery.commit,'to origin',delivery.branch)
    }
    if(action==='evidence'){
      if(!info.cards?.[card]) throw Error('No v2 evidence for this card. Legacy cards migrate on resume.')
      const state=refresh(info,false)
      delete state.pending
      if(state.approval){
        try {gate(info,state,state.approval)}
        catch {state.approval=null}
      }
      return console.log(JSON.stringify({...state,approval:task.status==='done'&&state.approval?.card===card?state.approval:null},null,2))
    }
    if(task.status!=='blocked') throw Error('Only blocked cards need resume. Use dispatch for pending work.')
    if(options.preview) return console.log('Would resume',id,card)
    if(!profileReady(roleFor(task.assignee))) throw Error('Install the assigned Stackato profile before resuming.')
    checkQuota([roleFor(task.assignee)])
    console.log(resume(info,task))
    if(!options['no-dispatch']) dispatch(id)
    return
  }
  if(action!=='task'&&!Object.hasOwn(flows,action)) throw Error(help)
  const request=rest.join(' ').trim()||({'onboard-project':'Discover project rules and verify onboarding sources.',
    'review-change':'Review the selected changes against documented behavior.',
    'verify-change':'Verify the candidate against registered checks.'})[action]
  if(!request) throw Error(help)
  const routing=action==='task'?intent(id,projects[id],request):null
  const workflow=routing?.suggested||action
  const selection=options.snapshot||options.working||options['in-place']?null:pilot(id,workflow,request)
  const stages=[...(routing?['orchestrator']:[]),...pilotStages(flows[workflow],selection)]
  if(routing?.push) options.push=true
  if(routing&&options.push) routing.push=true
  if(routing) console.log('Suggested workflow:',routing.suggested,'· final report by orchestrator')
  const write=stages.includes('developer')
  const live=write&&!options.snapshot&&!options.working
  if((!live&&(options.push||options['in-place']||options.branch!==undefined))||
     (options['in-place']&&options.branch!==undefined)||options.branch==='')
    throw Error('Choose a new branch or --in-place. --snapshot and --working use isolated copies without push.')
  if(options.base&&write) throw Error('Use --base for comparison, not implementation.')
  const head=resolveRevision(repo,'HEAD')
  const base=options.base?resolveRevision(repo,options.base):head
  console.log(id,'→',board(id),'→',stages.join(' → '),write?(selection?.deep?'→ qa → reviewer':'→ reviewer'):'· read-only')
  if(routing) console.log('Permitted workflows:',routing.allowed.join(', '))
  const target=targetFor(repo,request)
  if(target) console.log('Atlassian MCP · PR #'+target.prId+' · Git comparison verified at launch')
  else console.log('Input:',head,'· base:',base,options.working?'+ tracked edits':'')
  if(live) console.log('Developer: full host permissions ·',options['in-place']?'current checkout '+repo:'Git worktree '+(options.branch||'on a new codex/ branch'),options.push?'· push approved commit to origin':'')
  else if(write) console.log('Developer: isolated snapshot')
  if(action==='onboard-project'){
    if(options.working||options.base) throw Error('Onboarding uses committed HEAD.')
    const items=onboard(id,head,options.preview)
    console.log(items.length,'knowledge sources',options.preview?'discovered':'indexed for review')
    if(options.local) return
  }
  if(options.preview){
    for(const role of stages) console.log(role,selectSkills({id,request,action,workflow:routing?.suggested},role).join(', '))
    return console.log(brief+'\n'+request)
  }
  for(const role of [...stages,...(write?['reviewer']:[])])
    if(!profileReady(role)) throw Error('Run the Stackato installer first.')
  if(!options.hold) checkQuota(stages)
  assign({id,action,request,routing,head,live,write,options,memoryVersion:(await import('../packages/engram-client/index.mjs')).enabled()?1:undefined})
  if(!options.hold&&!options['no-dispatch']) dispatch(id)
}
try {await main()} catch(e) {console.error(e.message);process.exitCode=1}
