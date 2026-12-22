// Only the conversational Orchestrator can submit a trusted Hermes turn.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {readRegistry,source,git} from './core.mjs'
import {identify,intent} from './routing.mjs'
import {targetFor} from './review.mjs'
import {context} from './memory.mjs'

function handle({message,operation,hold,card}){
  const projects=readRegistry()
  if(operation==='projects') return {count:Object.keys(projects).length,projects:Object.keys(projects)}
  const id=identify(projects,message)
  const cli=(...args)=>execFileSync(process.execPath,[join(source,'scripts/stackato.mjs'),...args],
    {encoding:'utf8',stdio:'pipe',maxBuffer:4*1024*1024})
  if(operation==='status'){
    if(!/^t_[a-z0-9_-]+$/i.test(card)) throw Error('Supply a card ID.')
    return JSON.parse(cli('progress',id,card))
  }
  const project=projects[id]
  const routing=intent(id,project,message)
  if(operation==='preview'){
    const target=targetFor(project.repo,message)
    if(target) return {project:id,...routing,target,notice:'Atlassian MCP loads the PR at launch. When start returns a desktop request ID, scheduling follows your reply. Acknowledge the pending lookup and use status only after receiving a Kanban card ID.'}
    return {project:id,...routing,...context({id,head:git(project.repo,'rev-parse','HEAD')})}
  }
  if(operation!=='start'||/\b(?:preview|dry run|do not start|nu porni|example|exemplu)\b/i.test(message))
    throw Error('Supply a direct task request.')
  const started=cli('task',id,...(hold?['--hold']:['--no-dispatch']),'--',message)
  const root=/Card: (t_[a-z0-9_-]+)/i.exec(started)?.[1]
  if(!root) throw Error('Check board status before retrying.')
  const result={project:id,card:root,...routing,held:!!hold}
  if(!hold){
    try {result.dispatch=cli('dispatch',id).trim()}
    catch {result.dispatch='Queued. Check the Hermes gateway before retrying dispatch.'}
  }
  return result
}
try{console.log(JSON.stringify(handle(JSON.parse(readFileSync(0,'utf8')))))}
catch(error){console.error(error.stderr?.trim().slice(0,500)||error.message);process.exitCode=1}
