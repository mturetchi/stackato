import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {read,readRegistry} from '../scripts/core.mjs'
import {snapshot} from '../scripts/snapshot.mjs'
import {verify} from '../scripts/verification.mjs'
import {onboard} from '../scripts/memory.mjs'
import {sandbox} from '../scripts/workspace.mjs'

const local={skip:process.env.STACKATO_PILOT!=='1'}
function storage(t){
  const dir=mkdtempSync(join('/tmp','stackato-pilot-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('six local snapshots and read-only discovery',local,t=>{
  for(const id of ['feed-monitor','fxmaniacs','myidhub','vivai-chat','vivai-va','hermes-style']){
    const info=snapshot(id,readRegistry()[id].repo,{},storage(t))
    const items=onboard(id,info.head,true)
    assert.ok(items.length>=3)
    assert.equal(sandbox(info.workspace,false,'git ls-files | head -3; ! touch denied').status,0)
    console.log(id,items.length,'sources')
  }
})
test('real shadow confirmation boundary rejects synthetic early confirmation',local,t=>{
  const id='feed-monitor'
  const info=snapshot(id,readRegistry()[id].repo,{nuget:true},storage(t))
  for(const name of ['docs','shadow-policy']){
    const {receipt,output}=verify(info,name,{role:'reviewer'})
    console.log(name,receipt.selected,receipt.outcome)
    assert.equal(receipt.outcome,'passed',output)
  }
  const file=join(info.workspace,'src/Modules/Monitoring/FXM.Monitoring.Domain/Activity/ShadowQuoteEpisode.cs')
  const text=read(file)
  const mutant=text.replace('at - ConfirmationStartedAtUtc >=','TimeSpan.FromSeconds(Math.Round((at - ConfirmationStartedAtUtc.Value).TotalSeconds)) >=')
  assert.notEqual(mutant,text)
  writeFileSync(file,mutant)
  const result=verify(info,'shadow-policy',{role:'reviewer'})
  assert.equal(result.receipt.outcome,'failed')
  assert.match(result.output,/HistoricalWarningCannotShortenTheLocalConfirmationPeriod/)
  assert.match(result.output,/Assert.Null/)
})
