import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, readlinkSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { checkout,validateCheckout } from './repository.mjs'
import { source,json,git } from './core.mjs'
import { checks } from './quality-policy.mjs'
import { recoveryChecks,recoverySetup } from './recovery.mjs'
import { sandbox } from './workspace.mjs'

const suites=json(join(source,'projects/checks.json'))
const selectedSuites=(id,info)=>({...suites[id],...checks(info),...recoveryChecks(info)})
export const required=(id,info)=>Object.keys(selectedSuites(id,info))

// Real Git candidates include commits, the index, tracked files and non-ignored additions.
export function inspect(root,info){
  const live=!!info?.checkout
  if(live) validateCheckout(info)
  const tree=createHash('sha256'), protectedTree=createHash('sha256')
  const paths=new Set()
  if(live){
    tree.update(git(root,'rev-parse','HEAD'))
    tree.update(git(root,'ls-files','--stage','-z'))
    for(const path of git(root,'ls-files','-co','--exclude-standard','-z').split('\0')){
      const parts=path.split('/')
      while(parts.length){paths.add(parts.join('/'));parts.pop()}
    }
  }
  function walk(dir){
    for(const name of readdirSync(join(root,dir)).sort()){
      if(!dir&&name==='.git') continue
      const path=join(dir,name), file=join(root,path)
      if(live&&!paths.has(path)) continue
      const stat=lstatSync(file)
      if(stat.isDirectory()){walk(path);continue}
      if(!stat.isSymbolicLink()&&!stat.isFile()) throw Error('Unexpected special file in candidate.')
      const bytes=stat.isSymbolicLink()?readlinkSync(file):readFileSync(file)
      const row=JSON.stringify([path,stat.mode,createHash('sha256').update(bytes).digest('hex')])
      tree.update(row)
      if(/(^|\/)DiscussionBot\.Persistence\/Migrations\/|(^|\/)ChatBotDbContextModelSnapshot\.cs$/.test(path)) protectedTree.update(row)
    }
  }
  walk('')
  return {fingerprint:tree.digest('hex'),protectedHash:protectedTree.digest('hex')}
}

export function inspectCandidate(info){return inspect(checkout(info),info)}

const prepare='set -euo pipefail\nmkdir /tmp/candidate\ncp -a /work/. /tmp/candidate/\ncd /tmp/candidate\n'
// Insert the discriminating assertion only in the disposable test copy.
const boundary=`node --input-type=module <<'JS'
import fs from 'node:fs'
const file='tests/FXM.Tests/ShadowQuotePolicyTests.cs'
const original=fs.readFileSync(file,'utf8')
const anchor='episode.Observe(Start.AddSeconds(60), 60, false);'
if(!original.includes(anchor)) throw Error('Revalidate the shadow policy fixture before running this check.')
fs.writeFileSync(file,original.replace(anchor,'episode.Observe(Start.AddMilliseconds(59900), 59.9m, false); Assert.Null(episode.ConfirmedAtUtc); '+anchor))
JS
`
function commandFor(spec,info){
  const setup=info.checkout
    ? 'set -euo pipefail\nmkdir /tmp/candidate\ngit ls-files -co --exclude-standard --deduplicate -z | while IFS= read -r -d "" p; do if [[ -f "$p" || -L "$p" ]]; then printf "%s\\0" "$p"; fi; done | tar --null -T - -cf - | tar -C /tmp/candidate -xf -\ncd /tmp/candidate\n'
    : prepare
  if(spec.docs) return setup+'npm --prefix docs/tooling run check'
  if(spec.unittest) return setup+'python3 '+spec.unittest+' -v'
  if(!/^[a-z0-9._/-]+$/i.test(spec.dotnet)||spec.filter&&!/^[\w.]+$/.test(spec.filter)) throw Error('Invalid check definition')
  return setup+(spec.patch?recoverySetup(spec):'')+(spec.boundary?boundary:'')+
    'mkdir /tmp/offline\ndotnet restore '+spec.dotnet+' --source /tmp/offline -p:NuGetAudit=false -clp:ErrorsOnly\nexitcode=0\n'+
    'dotnet test '+spec.dotnet+' --no-restore -c Release -clp:ErrorsOnly'+(spec.filter?' --filter FullyQualifiedName~'+spec.filter:'')+
    ' --logger "trx;LogFileName=run.trx" --results-directory /tmp/results 2>&1 || exitcode=$?\n'+
    'if test -f /tmp/results/run.trx; then\n'+
    '  grep -m 2 "<Message>" /tmp/results/run.trx | cut -c1-300 || true\n'+
    '  grep -oE "<Counters [^>]+>" /tmp/results/run.trx\nfi\nexit "$exitcode"'
}
function recordedCommand(spec,info){
  const command=commandFor(spec,info)
  return spec.patch?command.replace(spec.patch,'[local recovery fixture sha256 '+spec.digest+']'):command
}
export function verify(info,name,actor){
  if(!required(info.id,info).includes(name)) throw Error('Select a registered check for this project.')
  const spec=selectedSuites(info.id,info)[name]
  const command=recordedCommand(spec,info)
  const {fingerprint}=inspectCandidate(info)
  const {status,output,error}=sandbox(checkout(info),false,commandFor(spec,info),info.nuget,undefined,info.checkout,spec.timeoutMs)
  let selected=null,failed=null,complete=true
  if(spec.dotnet){
    const counters=output.match(/<Counters [^>]+>/g)?.at(-1)||''
    const count=key=>Number(counters.match(new RegExp('\\b'+key+'="(\\d+)"'))?.[1])
    selected=count('total')||0
    failed=counters?count('failed'):null
    if(error&&!counters) selected=null
    complete=selected===count('passed')&&failed===0&&(!spec.expected||selected===spec.expected)
  }else if(spec.unittest){
    selected=Number(output.match(/Ran (\d+) tests? in /)?.[1]||0)
    complete=/\nOK\s*$/.test(output)
  }
  const stable=inspectCandidate(info).fingerprint===fingerprint
  const outcome=!stable?'stale':status!==0?'failed':selected===0||!complete?'unverified':'passed'
  const receipt={name,command,selected,failed,filter:spec.filter||null,fingerprint,status,outcome,...actor,at:new Date().toISOString()}
  if(error?.includes('ETIMEDOUT')) receipt.diagnostic='Check timed out after '+(spec.timeoutMs??120000)/1000+' seconds. No complete result is available.'
  else if(spec.dotnet&&status!==0&&selected===0&&/\bNU110[12]\b/.test(output))
    receipt.diagnostic='Offline restore failed. The local NuGet cache lacks a required package or version. Tests did not start.'
  return {receipt,output:error||output.slice(-2400)}
}
export function gate(info,state,actor){
  const names=required(info.id,info)
  if(!names.length) throw Error('No trusted checks configured for this project. Block approval.')
  for(const name of names){
    const result=state.results[name]
    const spec=selectedSuites(info.id,info)[name]
    if(!result||result.command!==recordedCommand(spec,info)||result.outcome!=='passed'||result.status!==0||
       (spec.expected && result.selected!==spec.expected)||
       result.fingerprint!==state.fingerprint||result.run!==actor.run||result.card!==actor.card||result.role!==actor.role||
       (!spec.docs&&!(result.selected>0))) throw Error('Missing, stale or unsuccessful check: '+name)
  }
}
