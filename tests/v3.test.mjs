import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {roles,json,source} from '../scripts/core.mjs'
import {agentDir,agentSkills,yaml} from '../scripts/agents.mjs'
import {identify,intent} from '../scripts/routing.mjs'
import {flows,selectSkills} from '../scripts/workflows.mjs'

const catalog=json(join(source,'projects/catalog.json'))
const projects=Object.fromEntries(Object.entries(catalog).map(([id,p])=>[id,{repo:'/repos/'+p.directory}]))
test('native distributions own the plugin and package only selected skills',()=>{
  for(const role of roles){
    const manifest=yaml(join(agentDir(role),'distribution.yaml'))
    assert.equal(manifest.name,'stackato-'+role)
    assert.ok(manifest.distribution_owned.includes('plugins/stackato-guard'))
    assert.ok(yaml(join(agentDir(role),'config.yaml')).plugins.enabled.includes('stackato-guard'))
    for(const action of Object.keys(flows)){
      for(const skill of selectSkills({action,id:'feed-monitor',request:'retry API and migration'},role))
        assert.ok(agentSkills(role).includes(skill))
    }
  }
})
test('both languages resolve project names and distinguish authority from subject matter',()=>{
  for(const [id,project] of Object.entries(projects)){
    for(const name of [id,catalog[id].directory]){
      for(const [request,expected] of [
        ['Investigate delayed alerts, implement the fix, verify business rules and push the reviewed changes.', 'fix-bug'],
        ['Repară eroarea și fă push după review','fix-bug'],
        ['Adaugă un test de integrare','implement-feature'],
        ['Review the fix and the push logic','review-change'],
        ['Verifică testele','verify-change'],['Design an interface','design'],
        ['Plan the fix','plan-task'],['Analizează cerințele','requirements'],
        ['Diagnose the pipeline','diagnose'],['Investighează problema','investigate']
      ]){
        const message=name+': '+request
        assert.equal(identify(projects,message),id)
        const result=intent(id,project,message)
        assert.equal(result.suggested,expected,message)
        assert.equal(result.push,expected==='fix-bug',message)
        assert.ok(result.allowed.every(key=>flows[key].includes('developer')===result.write))
      }
    }
  }
  for(const text of ['Vivai','FXM','myidhub and FXFeedMonitor','myidhub-clone']) assert.throws(()=>identify(projects,text))
})
test('examples, proposals, negations and push notifications do not authorize publication',()=>{
  const inspect=text=>intent('feed-monitor',projects['feed-monitor'],text)
  for(const message of ['Review changes without editing','How would I implement the fix and push?',
    'Do not fix, implement or push','Nu modifica, repară sau publica','Example: fix it and push','Review the push notifications']){
    assert.equal(inspect(message).write,false,message)
  }
  for(const message of ['Fix it, do not push','Implement push notifications','Fix a bug and push notifications','Add a button and push the notification',
    'Repară eroarea fără push','Add a feature and push only if I approve']){
    assert.equal(inspect(message).push,false,message)
  }
})

test('Direct requests for previous findings always need implementation consent',()=>{
  const inspect=text=>intent('feed-monitor',projects['feed-monitor'],text)
  for(const text of ['now please fix these observations','Please fix these review findings.',
    'Acum te rog rezolvă observațiile','Address the review comments']){
    const plan=inspect(text)
    assert.equal(plan.reviewFix,true,text)
    assert.equal(plan.suggested,'fix-bug',text)
    assert.equal(plan.push,false)
  }
  for(const text of ['Fix a feedback loop','Implement a dashboard for observations','Fix the feedback widget']){
    assert.equal(inspect(text).reviewFix,undefined,text)
  }
  for(const text of ['Do not fix these findings','Nu corecta observațiile','Could you fix these observations?',
    'The user fixed your observations, please review again','Review the fix for these findings']){
    assert.equal(inspect(text).write,false,text)
  }
})

test('A scoped repair after pasted evidence does not turn into verification or inherit a push',()=>{
  const inspect=text=>intent('vivai-va',projects['vivai-va'],text)
  const report='Blockers\nRequestLifecycleActivity.cs:948 — Subsequent valid stops disappear. Two callbacks and only one persisted entry. Preserve retry idempotency.'
  const command='please solve it isolately, fast, without high usage of tokens'
  for(const message of [report+'\n\n'+command,report+'\nTe rog rezolvă problema, fără consum mare de tokeni','Please solve this bug']){
    const result=inspect(message)
    assert.equal(result.suggested,'fix-bug')
    assert(result.write && !result.push)
  }
  assert.equal(inspect(report).suggested,'investigate')
  assert.equal(inspect(report+'\nVerify this').suggested,'verify-change')
  for(const request of ['Do not solve it','Can you solve it?', 'Read only.\nPlease solve it','Please solve it without editing','Nu modifica nimic.\nRezolvă problema']){
    assert.equal(inspect(report+'\n'+request).write,false,request)
  }
  assert.equal(inspect('File.cs:42 broken\npush\nplease solve it').push,false)
})
