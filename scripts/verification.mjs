import {conditionalGate,mergeReport} from './merge-evidence.mjs'
import {temporalSetup} from './temporal.mjs'
import { verifyMerge } from './conflicts.mjs'
import { projectPolicy } from './project-policy.mjs'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, readlinkSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { checkout,validateCheckout } from './repository.mjs'
import { git } from './core.mjs'
import { checks } from './quality-policy.mjs'
import { recoveryChecks,recoverySetup } from './recovery.mjs'
import { sandbox } from './workspace.mjs'

export const selectedSuites=(id,info)=>({...projectPolicy(id).checks,...checks(info),...recoveryChecks(info)})
export const required=(id,info)=>Object.keys(selectedSuites(id,info))

// Real Git candidates include commits, the index, tracked files and non-ignored additions.
export function inspect(root,info){
  const live=!!info?.checkout
  if(live) validateCheckout(info)
  const tree=createHash('sha256'), protectedTree=createHash('sha256')
  const pattern=projectPolicy(info?.id).protectedPattern
  const protectedPath=pattern && new RegExp(pattern)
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
      if(protectedPath?.test(path)) protectedTree.update(row)
    }
  }
  walk('')
  return {fingerprint:tree.digest('hex'),protectedHash:protectedTree.digest('hex')}
}

export function inspectCandidate(info){return inspect(checkout(info),info)}

const prepare='set -euo pipefail\nmkdir /tmp/candidate\ncp -a /work/. /tmp/candidate/\ncd /tmp/candidate\n'
export function commandFor(spec,info){
  const setup=info.checkout
    ? 'set -euo pipefail\nmkdir /tmp/candidate\ngit ls-files -co --exclude-standard --deduplicate -z | while IFS= read -r -d "" p; do if [[ -f "$p" || -L "$p" ]]; then printf "%s\\0" "$p"; fi; done | tar --null -T - -cf - | tar -C /tmp/candidate -xf -\ncd /tmp/candidate\n'
    : prepare
  if(spec.docs) return setup+'npm --prefix docs/tooling run check'
  if(spec.unittest) return setup+'python3 '+spec.unittest+' -v'
  if(!/^[a-z0-9._/-]+$/i.test(spec.dotnet)||spec.filter&&!/^[\w.]+$/.test(spec.filter)) throw Error('Invalid check definition')
  return setup+temporalSetup(spec.temporal)+(spec.patch?recoverySetup(spec):'')+(spec.probe||'')+
    'mkdir /tmp/offline\ndotnet restore '+spec.dotnet+' --source /tmp/offline -p:NuGetAudit=false -clp:ErrorsOnly\nexitcode=0\n'+
    'dotnet test '+spec.dotnet+' --no-restore -c Release -clp:ErrorsOnly'+(spec.filter?' --filter FullyQualifiedName~'+spec.filter:'')+
    ' --logger "trx;LogFileName=run.trx" --results-directory /tmp/results 2>&1 || exitcode=$?\n'+
    'if test -f /tmp/results/run.trx; then\n'+
    '  grep -m 2 "<Message>" /tmp/results/run.trx | cut -c1-300 || true\n'+
    '  grep -oE "<Counters [^>]+>" /tmp/results/run.trx\nfi\nexit "$exitcode"'
}
export function recordedCommand(spec,info){
  const command=commandFor(spec,info)
  return spec.patch?command.replace(spec.patch,'[local recovery fixture sha256 '+spec.digest+']'):command
}
// Preserve the original receipt. A change of runner inputs requires a new check.
export function displayResults(info, results = {}) {
  const specs = selectedSuites(info.id,info)
  return Object.fromEntries(Object.entries(results).map(([name,receipt])=>{
    const spec=specs[name]
    if (receipt.comparison ? receipt.comparison === mergeReport(info)?.digest : !spec || receipt.command === recordedCommand(spec,info)) return [name, receipt]
    return [name, {...receipt, outcome:'stale', diagnostic:'The check configuration changed. Rerun this check before approval.'}]
  }))
}

export function dotnetCounts(output) {
  const counters=output.match(/<Counters [^>]+>/g)?.at(-1)
  if(!counters) return
  const count=key=>{
    const value=counters.match(new RegExp('\\b'+key+'="(\\d+)"'))?.[1]
    return value===undefined?null:Number(value)
  }
  const selected=count('total'),executed=count('executed'),passed=count('passed'),failed=count('failed')
  const notRun=executed!==null&&selected!==null&&selected>=executed?selected-executed:null
  return {selected,executed,passed,failed,notRun}
}

// Collect bounded diagnostics inside the sandbox. Keep test arguments,
// raw assertions and paths out of the persistent receipt.
export function failureSummary(command){
  const parser=readFileSync(new URL('./merge-trx.py',import.meta.url),'utf8').split("if __name__ ==")[0]
  return command.replace('  grep -m 2', `  if (( exitcode != 0 )); then
    /usr/bin/python3 -I - 2>/dev/null <<'PY' || true
${parser}
rows = summarize(Path('/tmp/results/run.trx'))['rows']
names = [row[2] for row in rows if row[1] in ('infra','fail')]
print('STACKATO_FAILED_CASES ' + json.dumps(names[:50]))
PY
  fi
  grep -m 2`)
}
export function failureNames(output,failed){
  if(!(failed>0)) return
  const line=output.match(/^STACKATO_FAILED_CASES (.+)$/gm)?.at(-1)
  if(!line) return
  try{
    const names=JSON.parse(line.slice('STACKATO_FAILED_CASES '.length))
    if(Array.isArray(names)&&names.length===Math.min(50,failed)&&names.every(n=>typeof n==='string'&&/^[a-zA-Z0-9_.+\x60-]{1,220}$/.test(n)))return names
  }catch{}
}

export function verify(info,name,actor){
  if(!required(info.id,info).includes(name)) throw Error('Select a registered check for this project.')
  const spec=selectedSuites(info.id,info)[name]
  const command=recordedCommand(spec,info)
  const {fingerprint}=inspectCandidate(info)
  const run=commandFor(spec,info)
  const script=spec.dotnet&&info.remediation&&actor.role==='developer'?failureSummary(run):run
  const {status,output,error}=sandbox(checkout(info),false,script,info.nuget,undefined,info.checkout,spec.timeoutMs,spec.dotnet?spec.temporal:undefined)
  let selected=null,failed=null,complete=true,counts
  if(spec.dotnet){
    counts=dotnetCounts(output)
    selected=counts?.selected??(error?null:0)
    failed=counts?.failed??null
    complete=!!counts&&selected===counts.passed&&failed===0&&
      (counts.executed===null||counts.executed===selected)&&(!spec.expected||selected===spec.expected)
  }else if(spec.unittest){
    selected=Number(output.match(/Ran (\d+) tests? in /)?.[1]||0)
    complete=/\nOK\s*$/.test(output)
  }
  const stable=inspectCandidate(info).fingerprint===fingerprint
  const outcome=!stable?'stale':status!==0?'failed':selected===0||!complete?'unverified':'passed'
  const receipt={name,command,...counts,selected,failed,filter:spec.filter||null,fingerprint,status,outcome,...actor,at:new Date().toISOString()}
  if(script!==run) receipt.failureNames=failureNames(output,failed)
  if(error?.includes('ETIMEDOUT')) receipt.diagnostic='Check timed out after '+(spec.timeoutMs??120000)/1000+' seconds. No complete result is available.'
  else if(spec.dotnet&&status!==0&&selected===0&&/\bNU110[12]\b/.test(output))
    receipt.diagnostic='Offline restore failed. The local NuGet cache lacks a required package or version. Tests did not start.'
  else if(spec.dotnet&&status!==0&&output.includes('Temporal cache digest mismatch.'))
    receipt.diagnostic='The offline Temporal binaries do not match the pinned digests. Tests did not start.'
  else if(spec.dotnet&&status!==0&&/temporal\.download|download\.temporal\.io|failed to download.*temporal/i.test(output))
    receipt.diagnostic='Temporal could not download the test server offline. Configure the local Temporal cache for this check.'
  else if(spec.dotnet&&counts?.notRun>0&&failed===0)
    receipt.diagnostic='Some selected tests did not run. This check requires every selected test to pass.'
  return {receipt,output:error||output.slice(-2400)}
}
export function gate(info,state,actor){
  verifyMerge(info)
  if (state.fixComparison || (state.handoff?.merge && actor.role==='reviewer') || actor.comparison) return conditionalGate(info,state,actor)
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
