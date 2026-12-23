import {modelFor,pinModel} from './models.mjs'
import {reportFor,reviewHandoff,validateReassessment} from '../packages/core/reports.mjs'
import {homedir} from 'node:os'
// Invoked only by the profile plugin with a verified live actor, never by the model.
import {readFileSync,realpathSync,lstatSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {checkout,hostCommand} from './repository.mjs'
import {board,git,json,roles,save} from './core.mjs'
import {context,suggest,safeText,onboard} from './memory.mjs'
import {required,verify,gate} from './verification.mjs'
import {progress,route,file,event,addCard,refresh,selectSkills,deliver} from './workflows.mjs'
import {sandbox} from './workspace.mjs'

function transition(info,state,actor,name,args){
  const {role,card,run}=actor
  if(name==='kanban_request_review'){
    if(role!=='developer'||!info.write||args.reviewer!=='stackato-reviewer')
      throw Error('Developer must request independent review from stackato-reviewer.')
    gate(info,state,actor)
    if(info.push&&(git(checkout(info),'rev-parse','HEAD')===info.head||git(checkout(info),'status','--porcelain')))
      throw Error('Commit the requested changes and leave a clean tree before requesting push review.')
    const components=info.checkout?git(checkout(info),'diff','--name-only',info.head,'--').split('\n'):[]
    const risk=state.corrections?'Candidate returned after corrections':state.escalations?.[card]
    pinModel(info,card,modelFor({...info,components},'reviewer',risk),run)
    state.handoff={card,run,fingerprint:state.fingerprint}
  }
  if(name==='kanban_request_changes'){
    if(role!=='reviewer'||info.cards[card]!=='developer'||state.corrections>=2)
      throw Error('Cannot return this card. Block with the remaining defect.')
    pinModel(info,card,modelFor(info,'developer',state.corrections?'Repeated review failures':''),run)
  }
  if(name!=='kanban_complete') return
  if(role==='developer') throw Error('Developer cannot complete an implementation. Request review.')
  if(role==='orchestrator'&&!state.routed) throw Error('Route to a specialist first.')
  if(role==='orchestrator'&&info.report===card){
    if(state.reportRead!==run) throw Error('Inspect progress before completing the report.')
    if(info.write){
      if(state.approval?.role!=='reviewer'||state.approval.fingerprint!==state.fingerprint)
        throw Error('Missing current independent approval. Block the report.')
      gate(info,state,state.approval)
      if(info.push&&(state.delivery?.status!=='pushed'||state.delivery.commit!==state.approval.commit))
        throw Error('Reviewed delivery is incomplete. Block and report the missing push.')
    }
  }
  if(role==='qa'&&(info.workflow||info.action)==='verify-change') gate(info,state,actor)
  if(role!=='reviewer') return
  const evidence=args.metadata||{}
  for(const key of ['business','documentation','implementation','consumers']){
    if(!evidence[key]) throw Error('Provide review evidence for '+key)
    safeText(evidence[key])
  }
  if(info.comparison){
    if(evidence.revision!==info.head||evidence.base!==info.baseline||evidence.comparison_sha256!==info.comparison.sha256||evidence.fingerprint!==state.fingerprint)
      throw Error('Use context revision, baseline, comparison.sha256 and fingerprint as revision, base, comparison_sha256 and fingerprint.')
    if(!Array.isArray(evidence.findings)||(evidence.verdict==='changes-required'&&!evidence.findings.length))
      throw Error('Include a findings array. Changes required needs at least one finding.')
    validateReassessment(info.previousReview,evidence)
    if(info.previousReview?.titles.length) for(const item of evidence.reassessment) safeText(item.evidence)
    for(const item of evidence.findings){
      if(!/^.+:[1-9]\d*(?:[-–]\d+)?$/.test(item?.location)||!['critical','high','medium','low','info'].includes(item?.severity))throw Error('Use path:line and critical, high, medium, low or info severity for each finding.')
      for(const field of ['title','location','finding','suggestion'])safeText(item[field])
    }
  }
  delete state.pending
  if(evidence.verdict==='changes-required'&&!info.write) return
  if(evidence.verdict!=='approve') throw Error('Request changes or block missing evidence.')
  if(info.write&&(state.handoff?.card!==card||state.handoff.run===run||
      state.handoff.fingerprint!==state.fingerprint)) throw Error('Missing independent handoff for this candidate.')
  gate(info,state,actor)
  const {business,documentation,implementation,consumers}=evidence
  state.pending={...actor,fingerprint:state.fingerprint,business,documentation,implementation,consumers}
  if(info.checkout) state.pending.commit=git(checkout(info),'rev-parse','HEAD')
}
function landed(info,state,actor,name){
  if(name==='kanban_request_changes') state.corrections++
  if(name==='kanban_complete'&&state.pending?.run===actor.run&&state.pending.card===actor.card){
    state.approval=state.pending
    delete state.pending
    save(file(info,'state.json'),state)
    if(info.push) deliver(info,state,actor.card)
  }
  event(info,({kanban_complete:'task.completed',kanban_request_review:'review.requested',
    kanban_request_changes:'review.returned',kanban_block:'task.blocked'})[name],{...actor,fingerprint:state.fingerprint})
}
function perform({id,root,actor,kind,name,args,rg}){
  const info=json(join(dirname(root),'task.json'))
  const {role,card,run}=actor
  const assigned=info.cards?.[card]
  if(info.id!==id||root!==info.workspace||realpathSync(root)!==root||(!info.checkout&&!lstatSync(join(root,'.git')).isDirectory())||
      !assigned||(assigned!==role&&!(assigned==='developer'&&role==='reviewer'))) throw Error('Card assignment rejected.')
  const path=file(info,'state.json')
  let state=refresh(info)
  if(state.lastRun!==run&&kind!=='after'){
    state.lastRun=run
    event(info,'agent.beforeStart',{...actor,skills:selectSkills(info,role)})
  }
  if(kind!=='after') event(info,'tool.beforeCall',{...actor,name})
  if(state.restricted&&!['workspace','context','checkpoint','kanban_block','kanban_comment'].includes(name))
    throw Error('Restore protected migration changes before proceeding.')
  let result={ok:true}
  if(kind==='before') transition(info,state,actor,name,args)
  else if(kind==='after') landed(info,state,actor,name)
  else if(name==='context'){
    result={...context({...info,workspace:checkout(info)}),project:id,revision:info.head,action:info.workflow||info.action,
      comparison:info.comparison,previousReview:info.previousReview,untrustedPR:info.reviewContext,baseline:info.baseline,
      reviewFix:info.remediation,
      stage:role==='orchestrator'?(info.report===card?'report':'intake'):'specialist',
      routing:role==='orchestrator'?info.intent:undefined,skills:selectSkills(info,role),
      mode:info.mode||'snapshot',branch:info.branch,autoPush:!!info.push,
      shell:role==='orchestrator'?'none':info.checkout&&role==='developer'?'host':'sandbox',
      fingerprint:state.fingerprint,required:required(id),results:state.results,checkpoints:state.checkpoints.slice(-8),
      restricted:state.restricted,corrections:state.corrections}
    if(info.action==='onboard-project'&&role==='architect') result.discovery=onboard(id,info.head,true)
  }else if(name==='escalate'){
    const why=safeText(args.note)
    const choice=modelFor(info,role,why)
    if(!info.models?.[card]||choice.model===info.models[card].model&&choice.effort===info.models[card].effort)
       throw Error('Already at selected limit or pinned. Block with a concise explanation.')
    pinModel(info,card,choice,run)
    state.escalations??={}
    state.escalations[card]=why
    result={next:choice,action:'Block the current card for manual resume.'}
  }else if(name==='checkpoint'){
    state.checkpoints.push({...actor,at:new Date().toISOString(),fingerprint:state.fingerprint,note:safeText(args.note)})
  }else if(name==='progress'&&role==='orchestrator'){
    result=progress(info,state)
    if(info.report===card&&info.comparison){
      const db=join(homedir(),'.hermes/kanban/boards',board(info.id),'kanban.db')
      const review=reviewHandoff(reportFor(info,state,result.cards,db))
      if(review) result={independentReview:review,...result}
    }
    if(info.report===card) state.reportRead=run
  }else if(name==='route'&&role==='orchestrator'&&info.action==='task'){
    state.routed=route(info,card,args.workflow)
    result={workflow:info.workflow,cards:info.cards,report:info.report}
  }else if(name==='route'){
    if(role!=='orchestrator'||info.action!=='ask'||!roles.includes(args.role)||['developer','orchestrator'].includes(args.role))
      throw Error('Only read-only specialist routing is allowed.')
    state.routed??=addCard(info,args.role,card)
    result={card:state.routed}
  }else if(role==='orchestrator'&&!(info.report===card&&name==='propose')) throw Error('Coordinator has no workspace access.')
  else if(name==='propose'){
    result={pending:suggest(info,args.source,args.note)}
  }else if(name==='workspace'){
    if(typeof args.command!=='string'||!args.command.trim()) throw Error('Supply a command.')
    const writable=info.write&&role==='developer'
    save(path,state)
    result=writable&&info.checkout?hostCommand(info,args.command,rg):
      sandbox(checkout(info),writable,args.command,info.nuget,rg,info.checkout)
    event(info,'workspace.finished',{...actor,status:result.status})
    if(writable){
      state=refresh(info)
      if(state.restricted) result.warning='Protected migration changed. Restore it before handoff.'
    }
  }else if(name==='check'){
    if(!['qa','reviewer','developer'].includes(role)) throw Error('Check runner reserved for Developer, QA and Reviewer.')
    if(!required(id).includes(args.check)) throw Error('Unknown project check.')
    delete state.results[args.check]
    save(path,state)
    result=verify(info,args.check,actor)
    state.results[args.check]=result.receipt
    event(info,'tests.afterRun',result.receipt)
    state.failedChecks??={}
    state.failedChecks[card]=result.receipt.outcome==='passed'?0:(state.failedChecks[card]||0)+1
    if(state.failedChecks[card]===2){
      const why='Repeated verification failures'
      const choice=modelFor(info,role,why)
      if(info.models?.[card]&&(choice.model!==info.models[card].model||choice.effort!==info.models[card].effort)){
        pinModel(info,card,choice,run)
        result.escalation='Deeper reasoning selected for the next run. Block and request manual resume.'
      }
    }
  }else throw Error('Unknown operation.')
  save(path,state)
  return result
}
process.umask(0o077)
try {console.log(JSON.stringify(perform(JSON.parse(readFileSync(0,'utf8')))))}
catch(err){console.error(err.message);process.exitCode=1}
