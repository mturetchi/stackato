import {reviewFix} from './merge-suite.mjs'
import {bindFixComparison,canCompare,mergeReceipt,mergeReport} from './merge-evidence.mjs'
import {startComparison} from './merge-job.mjs'
import {validateDiscussion} from '../packages/core/discussion.mjs'
import {fileDigest} from './review.mjs'
import { profiles, profileFor } from './core.mjs'
import {modelFor,pinModel} from './models.mjs'
import {reportFor,reviewHandoff,validateReassessment,validateCoverage} from '../packages/core/reports.mjs'
import {homedir} from 'node:os'
// Invoked only by the profile plugin with a verified live actor, never by the model.
import {readFileSync,realpathSync,lstatSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {checkout,hostCommand} from './repository.mjs'
import {board,git,json,roles,save} from './core.mjs'
import {context,suggest,safeText,onboard} from './memory.mjs'
import {required,verify,gate} from './verification.mjs'
import {progress,route,file,event,addCard,refresh,selectSkills,deliver,automaticCorrections} from './workflows.mjs'
import {sandbox} from './workspace.mjs'
import {viewQuality,qualityPhase,prepareContract,assess,assessment,recordAssessment,probeCommand} from './quality.mjs'

function transition(info,state,actor,name,args){
  const {role,card,run}=actor
  if(info.pilot && info.cards[card]==='developer'){
    if(name==='kanban_request_changes')throw Error('Use assess and the selected pilot handoff to preserve the correct owner.')
    if(name==='kanban_request_review'||name==='kanban_complete'){
      const draft=assessment(state,actor)
      if(name==='kanban_request_review'){
        if(!['qa','reviewer','architect','analyst','developer'].includes(draft.next)||args.reviewer!==profileFor(draft.next))
          throw Error('Follow the assessment decision: '+draft.next)
        if(['qa','reviewer'].includes(draft.next)) gate(info,state,actor)
        if(role==='developer'&&!draft.question&&info.push&&git(checkout(info),'rev-parse','HEAD')===info.head)
          throw Error('Commit the requested changes before delivery review.')
        const why=state.corrections||draft.next==='architect'?'Repeated review failures':''
        pinModel(info,card,modelFor(info,draft.next,why),run)
        return
      }
      if(role!=='reviewer'||draft.next!=='approve') throw Error('Only the independent Reviewer can approve after assessment.')
    }
  }
  if(name==='kanban_request_review'){
    if(role!=='developer'||!info.write||args.reviewer!=='bmad-code-review')
      throw Error('Developer must request independent review from bmad-code-review.')
    const merge=canCompare(info,state,actor)
    if(merge) startComparison(info)
    else gate(info,state,actor)
    if(info.push&&(git(checkout(info),'rev-parse','HEAD')===info.head||git(checkout(info),'status','--porcelain')))
      throw Error('Commit the requested changes and leave a clean tree before requesting push review.')
    const components=info.checkout?git(checkout(info),'diff','--name-only',info.head,'--').split('\n'):[]
    const risk=state.corrections?'Candidate returned after corrections':state.escalations?.[card]
    pinModel(info,card,modelFor({...info,components},'reviewer',risk),run)
    state.handoff={card,run,fingerprint:state.fingerprint,...(merge?{merge:true}:{})}
  }
  if(name==='kanban_request_changes'){
    if(role!=='reviewer'||info.cards[card]!=='developer')
      throw Error('Cannot return this card. Block with the remaining defect.')
    if(state.corrections>=automaticCorrections)
      throw Error('Automatic corrections exhausted. Block with the remaining findings and reproduction steps. The user can authorize one more round in Stackato.')
    pinModel(info,card,modelFor(info,'developer',state.corrections?'Repeated review failures':''),run)
  }
  if(name!=='kanban_complete') return
  if(['design','contract'].includes(qualityPhase(info,actor))){
    prepareContract(info,state,actor,args.metadata)
    return
  }
  if(role==='developer') throw Error('Developer cannot complete an implementation. Request review.')
  if(role==='orchestrator'&&!state.routed) throw Error('Route to a specialist first.')
  if(role==='orchestrator'&&info.report===card){
    if(state.reportRead!==run) throw Error('Inspect progress before completing the report.')
    if(info.write){
      if(state.approval?.role!=='reviewer'||state.approval.fingerprint!==state.fingerprint)
        throw Error('Missing current independent approval. Block the report.')
      gate(info,state,state.approval)
      if(info.push&&!state.approval.comparison&&(state.delivery?.status!=='pushed'||state.delivery.commit!==state.approval.commit))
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
    validateCoverage(info.comparison,evidence.verdict,evidence.discussion)
    if(evidence.revision!==info.head||evidence.base!==info.baseline||evidence.comparison_sha256!==info.comparison.sha256||evidence.fingerprint!==state.fingerprint)
      throw Error('Use context revision, baseline, comparison.sha256 and fingerprint as revision, base, comparison_sha256 and fingerprint.')
    if(!Array.isArray(evidence.findings)||(evidence.verdict==='changes-required'&&!evidence.findings.length))
      throw Error('Include a findings array. Changes required needs at least one finding.')
    const discussion=info.comparison.discussion
    if(discussion?.count && fileDigest(join(info.workspace,discussion.path))!==discussion.fileHash)
      throw Error('Bitbucket discussion snapshot changed. Request a fresh review.')
    validateDiscussion(discussion,evidence)
    validateReassessment(info.previousReview,evidence)
    if(info.previousReview?.titles.length) for(const item of evidence.reassessment) safeText(item.evidence)
    for(const item of evidence.findings){
      if(!/^.+:[1-9]\d*(?:[-–]\d+)?$/.test(item?.location)||!['critical','high','medium','low','info'].includes(item?.severity))throw Error('Use path:line and critical, high, medium, low or info severity for each finding.')
      for(const field of ['title','location','finding','suggestion'])safeText(item[field])
    }
  }
  delete state.pending
  if(!info.write && (evidence.verdict==='changes-required'||(info.comparison&&evidence.verdict==='incomplete'))) return
  if(evidence.verdict!=='approve') throw Error('Request changes or block missing evidence.')
  if(info.write&&(state.handoff?.card!==card||state.handoff.run===run||
      state.handoff.fingerprint!==state.fingerprint)) throw Error('Missing independent handoff for this candidate.')
  const comparison=gate(info,state,actor)
  const {business,documentation,implementation,consumers}=evidence
  state.pending={...actor,fingerprint:state.fingerprint,business,documentation,implementation,consumers}
  if(comparison)state.pending.comparison=comparison.digest
  if(info.checkout) state.pending.commit=git(checkout(info),'rev-parse','HEAD')
}
function landed(info,state,actor,name){
  if(name==='kanban_request_review'&&(state.handoff?.merge||state.fixComparison)&&info.push){
    info.push=false
    save(file(info,'task.json'),info)
  }
  if(info.pilot)recordAssessment(state,actor,name)
  if(name==='kanban_request_changes') state.corrections++
  if(name==='kanban_complete'&&state.pending?.run===actor.run&&state.pending.card===actor.card){
    state.approval=state.pending
    delete state.pending
    save(file(info,'state.json'),state)
    if(info.push&&!state.approval.comparison) deliver(info,state,actor.card)
  }
  event(info,({kanban_complete:'task.completed',kanban_request_review:'review.requested',
    kanban_request_changes:'review.returned',kanban_block:'task.blocked'})[name],{...actor,fingerprint:state.fingerprint})
}
async function perform({id,root,actor,kind,name,args,rg}){
  const info=json(join(dirname(root),'task.json'))
  const {role,card,run}=actor
  const assigned=info.cards?.[card]
  const pilotOwner=info.pilot&&assigned==='developer'&&['qa','analyst','architect'].includes(role)
  if(info.id!==id||root!==info.workspace||realpathSync(root)!==root||(!info.checkout&&!lstatSync(join(root,'.git')).isDirectory())||
      !assigned||(assigned!==role&&!(assigned==='developer'&&role==='reviewer')&&!pilotOwner)) throw Error('Card assignment rejected.')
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
  else if(kind==='after'){
    landed(info,state,actor,name)
    if(info.memoryVersion){
      const step={...actor,transition:name,fingerprint:state.fingerprint,at:new Date().toISOString()}
      for(const field of ['reason','summary','feedback','message','reviewer']){
        if(typeof args[field]==='string')try{step[field]=safeText(args[field].slice(0,1200))}catch{}
      }
      ;(state.memoryHandoffs??=[]).push(step)
    }
  }
  else if(name==='context'){
    let knowledge
    if(info.memoryVersion){
      const {recall,continuity}=await import('../packages/context/index.mjs')
      const recalled=await recall(info,actor,args.note,args.source).catch(()=>({knowledge:[],memoryUnavailable:true}))
      knowledge={language:'English',...continuity(info,state),...recalled}
    }else knowledge=context({...info,workspace:checkout(info)})
    result={...knowledge,project:id,revision:info.head,action:info.workflow||info.action,
      comparison:info.comparison,previousReview:info.previousReview,untrustedPR:info.reviewContext,baseline:info.baseline,
      reviewFix:info.remediation,
      recovery:info.recovery,
      localReview:state.localReview?.fingerprint===state.fingerprint?state.localReview:undefined,
      stage:role==='orchestrator'?(info.report===card?'report':'intake'):'specialist',
      routing:role==='orchestrator'?info.intent:undefined,skills:selectSkills(info,role),
      mode:info.mode||'snapshot',branch:info.branch,autoPush:!!info.push,
      shell:role==='orchestrator'?'none':info.checkout&&role==='developer'?'host':'sandbox',
      fingerprint:state.fingerprint,required:required(id,info),results:state.results,checkpoints:knowledge.checkpoints??state.checkpoints.slice(-8),
      quality:viewQuality(info,state,actor),
      restricted:state.restricted,corrections:state.corrections,
      authorizedRework:state.rework?.card===card?state.rework:undefined}
    if(state.fixComparison && ['qa','reviewer'].includes(role)){
      result.autoPush=false
      result.prVerification=mergeReport(info)
      result.initialVerification=state.fixComparison.initial
      result.comparisonInstructions='Use check by name for EACH suite. The trusted runner compared the committed candidate against the original PR. A known outcome means identical failures or skips on both revisions and is eligible for technical assessment only. Report those limitations. Compare initialVerification with the serialized rerun. Investigate any failures that did not recur and report uncertainty instead of claiming they are fixed. For any replayed case the original test passed separately but is missing from the committed suite. Inspect whether its replacement preserves coverage and report any gap. Independently exercise the fixes, follow quality.instructions and reassess all open IDs. Do not rerun the whole suite or change unrelated tests. Publication requires separate operator consent.'
    }
    if(role==='reviewer'&&state.handoff?.merge){
      result.autoPush=false
      result.mergeComparison=mergeReport(info)
      result.mergeReviewInstructions='Independent technical review only. Compare the merge to BOTH parents and inspect the conflict resolution, tests, docs and consumers. Use check for each registered suite to inspect the isolated runner results. A known result means identical failures or skips on both parents and is eligible for technical approval only. New failures, incomplete or unavailable evidence require a block. Never change unrelated tests or push. Only the user can publish after review.'
    }
    if(info.comparison?.discussion){
      const {available,count,threads,path}=info.comparison.discussion
      result.comparison={...info.comparison,discussion:{available,count,threads:threads.length,path}}
    }
    if(role==='reviewer'&&info.comparison&&!info.write&&Object.values(state.results).some(r=>r.card===card&&r.run!==run))
      result.reviewResume='Read the prior findings in kanban_show on this card. Reuse evidence matching this comparison, rerun the registered checks and record limitations. Confirmed defects support changes-required even when checks fail. Never approve without fresh passing checks.'
    if(info.action==='onboard-project'&&role==='architect') result.discovery=onboard(id,info.head,true)
    // A review handoff keeps the Kanban card but changes the worker. Bind the
    // official skill to the live claim instead of pinning Amelia on the card.
    if(state.bmadRun!==run||state.bmadCard!==card){
      const name=profileFor(role)
      const folder=join(profiles,name,'skills',name)
      result.bmad={name,instructions:readFileSync(join(folder,'SKILL.md'),'utf8')}
      if(!['orchestrator','developer','reviewer'].includes(role)) result.bmad.activation=json(join(folder,'activation.json'))
      state.bmadRun=run
      state.bmadCard=card
    }
  }else if(name==='assess'){
    if(reviewFix(info)&&!args.assessment?.escalate&&canCompare(info,state,actor)){
      const report=mergeReport(info)
      if(!['known','clean'].includes(report?.status)){
        state.deferredAssessment={...actor,fingerprint:state.fingerprint,data:args.assessment}
        save(path,state)
      }
      bindFixComparison(info,state,actor)
    }
    result=assess(info,state,actor,args.assessment,automaticCorrections)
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
    if(info.pilot)result.quality=viewQuality(info,state,actor)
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
    result=info.memoryVersion?await (await import('../packages/memory/store.mjs')).propose(id,{title:args.note.slice(0,80),note:args.note,type:'experience',role,source:args.source},info):{pending:suggest(info,args.source,args.note)}
  }else if(name==='workspace'){
    if(typeof args.command!=='string'||!args.command.trim()) throw Error('Supply a command.')
    const writable=info.write&&role==='developer'
    const probe=qualityPhase(info,actor)==='verification' && args.note==='qa-test'
    if(probe){
      delete state.probe
      delete state.quality.draft
    }
    save(path,state)
    result=writable&&info.checkout?hostCommand(info,args.command,rg):
      sandbox(checkout(info),writable,probe?probeCommand(info,args.command):args.command,info.nuget,rg,info.checkout)
    event(info,'workspace.finished',{...actor,status:result.status})
    if(writable){
      state=refresh(info)
      if(state.restricted) result.warning='Protected migration changed. Restore it before handoff.'
    }
    if(probe&&result.status===0){
      const selected=Number(result.output.trim().match(/QA_PASSED (\d+)$/)?.[1])
      if(selected>0)state.probe={run,fingerprint:state.fingerprint,selected}
    }else if(info.pilot&&role!=='qa'&&result.status===0)state.probe={run,fingerprint:state.fingerprint}
  }else if(name==='check'){
    if(!['qa','reviewer','developer'].includes(role)) throw Error('Check runner reserved for Developer, QA and Reviewer.')
    if(!required(id,info).includes(args.check)) throw Error('Unknown project check.')
    delete state.results[args.check]
    save(path,state)
    const comparison=(role==='reviewer'&&state.handoff?.merge)||(state.fixComparison&&['qa','reviewer'].includes(role))
    result=comparison?mergeReceipt(info,state,actor,args.check):verify(info,args.check,actor)
    if(role==='developer'&&info.remediation?.merge&&result.receipt.outcome!=='passed'){
      result.next='For a committed resolution with nonempty registered checks, request independent review. Stackato compares the candidate with both parents. No automatic push on this path.'
    }
    state.results[args.check]=result.receipt
    if(canCompare(info,state,actor)){
      if(reviewFix(info))result.next='Stackato is comparing this commit with the original PR. Submit your complete self-review with assess now. If pending, block for comparison. No reruns, unrelated edits or push.'
      try{ startComparison(info) }catch{ result.next='Comparison unavailable. Block for runner assistance.' }
    }
    event(info,'tests.afterRun',result.receipt)
    state.failedChecks??={}
    state.failedChecks[card]=['passed','known','clean'].includes(result.receipt.outcome)?0:(state.failedChecks[card]||0)+1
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
  if(info.memoryVersion&&kind==='after'&&name==='kanban_complete'){
    try{(await import('../packages/memory/learn.mjs')).queue(info,actor)}
    catch{event(info,'learning.failed',actor)}
  }
  return result
}
process.umask(0o077)
try {console.log(JSON.stringify(await perform(JSON.parse(readFileSync(0,'utf8')))))}
catch(err){console.error(err.message);process.exitCode=1}
