import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,existsSync} from 'node:fs'
import {source,git,json,save,mkdir,read} from '../scripts/core.mjs'
import {snapshot} from '../scripts/snapshot.mjs'
import {initialize,refresh,skills,flows,selectSkills,resumeState} from '../scripts/workflows.mjs'
import {gate,verify} from '../scripts/verification.mjs'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'stackato-unit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('skill routing matches workflow and project',()=>{
  assert.equal(new Set(skills).size,12)
  for(const skill of skills) assert.ok(read(join(source,'skills',skill,'SKILL.md')).includes('name: '+skill+'\n'))
  assert.deepEqual(flows['fix-bug'],['analyst','architect','qa','developer'])
  assert.deepEqual(selectSkills({id:'vivai-chat',request:'retry'},'orchestrator'),['maintenance-intake'])
  assert.ok(selectSkills({id:'vivai-chat',request:'check migrations'},'reviewer').includes('migration-review'))
  assert.ok(selectSkills({id:'vivai-va',request:'review'},'reviewer').includes('retry-safety'))
})
test('old and new commands preview safely on each project',t=>{
  const HOME=setup(t)
  const root=join(HOME,'.local/share/stackato')
  mkdir(root)
  const cli=join(source,'scripts/stackato.mjs')
  const registered=json(join(source,'projects/catalog.json'))
  save(join(root,'projects.json'),Object.fromEntries(Object.entries(registered).map(([id,p])=>[id,{repo:source,brief:p.brief}])))
  for(const id of Object.keys(registered)){
    for(const action of [...Object.keys(flows),"task"]){
      const env={...process.env,HOME}
      const result=spawnSync(process.execPath,[cli,action,id,'check','--preview'],{env,encoding:'utf8'})
      assert.equal(result.status,0,result.stderr)
      assert.ok(result.stdout.includes('stackato-'+id))
    }
  }
})
test('memory only retrieves validated project facts and rejects stale sources',t=>{
  const dir=setup(t),env={...process.env,HOME:dir}
  const store=join(dir,'.local/share/stackato'),repo=join(dir,'repo')
  mkdir(store);mkdir(repo)
  git(repo,'init','-q','--template=')
  const commit=rule=>{
    writeFileSync(join(repo,'README.md'),rule)
    git(repo,'add','README.md')
    git(repo,'-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','fixture')
    return git(repo,'rev-parse','HEAD')
  }
  let head=commit('Wait for 15 seconds')
  save(join(store,'projects.json'),{one:{repo,brief:'One'},two:{repo,brief:'Two'}})
  function call(code){
    return JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
      "import {suggest,context,memory} from './scripts/memory.mjs';const info="+JSON.stringify({id:'one',workspace:repo,head})+
      ";console.log(JSON.stringify("+code+"))"],{env,cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}))
  }
  const key=call("suggest(info,'README.md','Wait for 15 seconds')")
  assert.deepEqual(call('context(info).knowledge'),[])
  call("memory('approve','one','"+key+"')")
  assert.equal(call('context(info).knowledge')[0].note,'Wait for 15 seconds')
  assert.deepEqual(call("context({...info,id:'two'}).knowledge"),[])
  assert.throws(()=>call("memory('show','two','"+key+"')"))
  writeFileSync(join(repo,'README.md'),'Wait for 20 seconds')
  assert.deepEqual(call('context(info).staleSources'),['README.md'])
  head=commit('Wait for 20 seconds')
  assert.equal(call("memory('list','one')")[0].status,'stale')
  assert.throws(()=>call("memory('approve','one','"+key+"')"))
  call("memory('forget','one','"+key+"')")
  assert.deepEqual(call("memory('list','one')"),[])
})
test('checks require real nonzero selections on this run and this candidate',t=>{
  const info=snapshot('hermes-style',source,{},setup(t))
  const actor={card:'t_demo',run:1,role:'reviewer'}
  const file=join(info.workspace,'tests/engineering/test_policy.py')
  mkdir(dirname(file))
  writeFileSync(file,'import unittest\nunittest.main()')
  initialize(info)
  let state=refresh(info)
  assert.throws(()=>gate(info,state,actor))
  state.results.policy=verify(info,'policy',actor).receipt
  assert.equal(state.results.policy.selected,0)
  assert.throws(()=>gate(info,state,actor))
  writeFileSync(file,'import unittest\nclass Sample(unittest.TestCase):\n def test_number(self): self.assertEqual(1, 1)\nunittest.main()')
  state=refresh(info)
  state.results.policy=verify(info,'policy',actor).receipt
  gate(info,state,actor)
  assert.throws(()=>gate(info,state,{...actor,run:2}))
  assert.throws(()=>gate(info,state,{...actor,role:'developer'}))
  save(join(dirname(info.workspace),'state.json'),{...state,approval:actor})
  symlinkSync('/nonexistent',join(info.workspace,'new-link'))
  state=refresh(info)
  assert.equal(state.approval,undefined)
  assert.throws(()=>gate(info,state,actor))
})
test('Vivai snapshot retains vault interfaces, filters configuration and flags protected changes',t=>{
  const dir=setup(t),repo=join(dir,'repo')
  mkdir(repo)
  git(repo,'init','-q','--template=')
  const library='Secrets/Vivai.Secrets.Abstractions'
  mkdir(join(repo,library))
  const code=library+'/ISecretProvider.cs'
  const filtered=['NuGet.Config','Secrets/notes.txt',library+'/private.json','nested/Secrets/key.cs']
  for(const path of ['README.md',code,...filtered]){
    mkdir(dirname(join(repo,path)))
    writeFileSync(join(repo,path),'sample')
  }
  git(repo,'add','-f','.')
  git(repo,'-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','fixture')
  writeFileSync(join(repo,code),'working')
  const info=snapshot('vivai-chat',repo,{working:true},dir)
  assert.equal(read(join(info.workspace,code)),'working')
  for(const path of filtered) assert.equal(existsSync(join(info.workspace,path)),false)
  initialize(info)
  const migrations=join(info.workspace,'DiscussionBot.Persistence/Migrations')
  mkdir(migrations)
  writeFileSync(join(migrations,'change.cs'),'example')
  assert.equal(refresh(info).restricted,true)
  rmSync(migrations,{recursive:true})
  assert.equal(refresh(info).restricted,false)
})
test('held legacy cards migrate only when the original assignment matches',t=>{
  const info=snapshot('sample',source,{},setup(t))
  const task={id:'t_test',created_by:'stackato',assignee:'stackato-reviewer',title:'Audit',body:'other'}
  assert.throws(()=>resumeState(info,task))
  task.body='Workspace tool assignment: sample/'+dirname(info.workspace).split('/').at(-1)
  resumeState(info,task)
  assert.equal(json(join(dirname(info.workspace),'task.json')).cards.t_test,'reviewer')
})
