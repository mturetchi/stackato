import './sample-home.mjs'
import { defaults } from './samples.mjs'
import { instructions } from '../scripts/agents.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { source, git, roles } from '../scripts/core.mjs'
import { sandbox } from '../scripts/workspace.mjs'
import { snapshot } from '../scripts/snapshot.mjs'

function fixture(t,write=true) {
  const storage=mkdtempSync(join(tmpdir(),'stackato-test-'))
  t.after(()=>rmSync(storage,{recursive:true,force:true}))
  const {workspace}=snapshot('sample',source,{write},storage)
  function invoke(role,command) {
    return sandbox(workspace,write&&role==='developer',command)
  }
  return {storage,workspace,invoke}
}

test('all agents and project briefs are present',()=>{
  assert.equal(roles.length,8)
  for(const role of roles) assert.match(instructions(role),/^# BMAD /)
  assert.equal(Object.keys(defaults).length,6)
})
test('only developer edits the snapshot and its Git index stays protected',t=>{
  const {workspace,invoke}=fixture(t)
  assert.equal(git(workspace,'diff','--name-only'),'')
  assert.equal(invoke('developer','echo new > sample.txt').status,0)
  assert.equal(invoke('reviewer','cat sample.txt').output,'new\n')
  for(const role of roles.filter(r=>r!=='developer')) assert.notEqual(invoke(role,'touch forbidden').status,0)
  assert.notEqual(invoke('developer','touch .git/forbidden').status,0)
  assert.equal(existsSync(join(workspace,'.git/forbidden')),false)
})
test('a read-only task stays read-only even for Developer',t=>{
  const {invoke}=fixture(t,false)
  assert.notEqual(invoke('developer','touch forbidden').status,0)
})
test('outside links and host environment are inaccessible',t=>{
  const {storage,workspace,invoke}=fixture(t)
  const outside=join(storage,'private')
  writeFileSync(outside,'private')
  symlinkSync(outside,join(workspace,'outside'))
  assert.notEqual(invoke('reviewer','cat outside').status,0)
  assert.equal(invoke('reviewer','test "$HOME" = /tmp/home && test ! -d /home && ! grep -qvE "^(Iface|lo)" /proc/net/route').status,0)
})
test('ambiguous project names fail before dispatch',()=>{
  const cli=join(source,'scripts/stackato.mjs')
  for(const name of ['xyz','unknown','../demo-delta']){
    const p=spawnSync(process.execPath,[cli,'review',name,'look','--preview'],{encoding:'utf8'})
    assert.equal(p.status,1)
    assert.match(p.stderr,/Choose one project ID/)
  }
})
