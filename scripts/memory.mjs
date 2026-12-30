import { createHash } from 'node:crypto'
import { existsSync, readdirSync, unlinkSync, readFileSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { home, mkdir, json, save, git, readRegistry } from './core.mjs'

const root=join(home,'memory')
const preferences=join(home,'preferences.json')
const digest=value=>createHash('sha256').update(value).digest('hex')
const now=()=>new Date().toISOString()
export function initPreferences(){
  mkdir(home)
  if(!existsSync(preferences)) save(preferences,{language:'English',preferences:[]})
}
function project(id){
  const projects=readRegistry()
  if(!Object.hasOwn(projects,id)) throw Error('Unknown project')
  return projects[id]
}
function directory(id){
  project(id)
  return join(root,id)
}
function records(id){
  const dir=directory(id)
  return existsSync(dir)?readdirSync(dir).filter(f=>/^[a-f0-9]{20}\.json$/.test(f)).map(f=>json(join(dir,f))):[]
}
export function safeText(value){
  if(typeof value!=='string'||!value.trim()||value.length>1200||/[\x00-\x08]|-----BEGIN |bearer\s+\S+|(?:password|token|secret|api[_-]?key)\s*[:=]|gh[pousr]_\w{12}/i.test(value))
    throw Error('Provide a short sanitized English note without secrets.')
  return value.trim()
}
function sources(id,revision,{comparison,workspace,checkout}={}){
  const {repo,brief}=project(id)
  const files=new Map([['@project',digest(brief)]])
  if(comparison&&workspace){
    // Filtered read-only snapshots have no commit history.
    for(const path of git(workspace,'ls-files','-co','--exclude-standard','-z').split('\0').filter(Boolean)){
      const candidate=join(workspace,path)
      try {
        if(realpathSync(candidate)!==candidate||!lstatSync(candidate).isFile()) continue
        const bytes=readFileSync(candidate)
        files.set(path,createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'))
      } catch {} // deleted path
    }
    return files
  }
  // A PR source may exist only in the assignment's private clone. Read the pinned
  // tree there, never from the mutable merge index or a different local branch.
  for(const row of git(checkout||repo,'--no-replace-objects','ls-tree','-r','-z',revision).split('\0')){
    const match=row.match(/^100(?:644|755) blob (\w+)\t([^\n\t]+)$/)
    if(match) files.set(match[2],match[1])
  }
  return files
}
function propose(id,revision,files,source,note){
  if(!files.has(source)||/(?:^|\/)\.env|credential|secret|\.pem$|\.key$/i.test(source)) throw Error('Use a tracked, non-sensitive source file.')
  note=safeText(note)
  const blob=files.get(source)
  const key=digest(JSON.stringify([id,source,blob,note])).slice(0,20)
  const file=join(directory(id),key+'.json')
  mkdir(directory(id))
  if(!existsSync(file)) save(file,{id:key,project:id,note,source,revision,blob,created:now(),validated:null})
  return key
}
export function suggest(info,source,note){
  return propose(info.id,info.head,sources(info.id,info.head,info),source,note)
}
export function onboard(id,revision,preview=false){
  const {brief}=project(id)
  const files=sources(id,revision)
  const items=[['@project',brief]]
  const paths=[...files.keys()].sort((a,b)=>a.length-b.length||a.localeCompare(b))
  const categories=[
    ['Repository instructions and restrictions',/(^|\/)AGENTS\.md$/i,5],
    ['Documentation entry point',/(^|\/)(README|index|documentation-map)\.(md|json)$/i,3],
    ['Architecture and contracts',/(architectur|design-pack|integration|contract|feeder).*\.md$/i,4],
    ['Build definition',/\.(slnx?|csproj)$|(^|\/)package\.json$/i,3],
    ['Test target',/tests?[^/]*\.csproj$|\/test_.*\.py$/i,4]
  ]
  for(const [label,pattern,limit] of categories){
    for(const path of paths.filter(p=>pattern.test(p)&&!/(credential|secret|node_modules\/)/i.test(p)).slice(0,limit)){
      let note=label+' · '+path
      if(label==='Test target') note+=' · '+(path.endsWith('.py')?'python3 '+path:'dotnet test '+path)
      items.push([path,note])
    }
  }
  return items.map(([source,note])=>({source,note,...(preview?{}:{id:propose(id,revision,files,source,note)})}))
}
function entries(id,revision,info={}){
  const workspace=info.checkout||info.workspace
  const files=sources(id,revision,info)
  return records(id).filter(entry=>entry.project===id).map(entry=>{
    let stale=files.get(entry.source)!==entry.blob
    if(!stale&&workspace&&entry.source!=='@project'){
      const path=join(workspace,entry.source)
      try{
        if(realpathSync(path)!==path||!lstatSync(path).isFile()) stale=true
        else {
          const bytes=readFileSync(path)
          stale=createHash(entry.blob.length===64?'sha256':'sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==entry.blob
        }
      }catch{stale=true}
    }
    return {...entry,status:stale?'stale':entry.validated?'approved':'pending'}
  })
}
export function context(info){
  const global=existsSync(preferences)?json(preferences):{}
  const memory=entries(info.id,info.head,info)
  return {language:'English',preferences:(global.preferences||[]).map(safeText),
    knowledge:memory.filter(e=>e.status==='approved'),staleSources:memory.filter(e=>e.status==='stale').map(e=>e.source)}
}
export function memory(action,id,key){
  const {repo}=project(id)
  const revision=git(repo,'rev-parse','HEAD')
  const all=entries(id,revision)
  if(action==='list') return all
  const entry=all.find(e=>e.id===key)
  if(!entry) throw Error('Unknown memory entry for this project.')
  const file=join(directory(id),key+'.json')
  if(action==='show') return entry
  if(action==='forget'){unlinkSync(file);return {forgotten:key}}
  if(action!=='approve') throw Error('Choose list, show, approve or forget.')
  if(entry.status==='stale') throw Error('Source changed. Inspect the new revision and propose a replacement.')
  const {status,...record}=entry
  save(file,{...record,validated:now(),validatedRevision:revision})
  return {approved:key,revision}
}
