import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, renameSync, existsSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { git, tasks, mkdir, save } from './core.mjs'

// Export tracked files without sharing the original object database or remotes.
const exclude = ['.env*','.mcp.json','nuget.config','.npmrc','.netrc','.gitmodules','.pypirc','.hermes/config.yaml',
  '*.key','*.pem','*.pfx','*.p12','*.jks','*.snk','*.kdbx','id_rsa*','id_ed25519*','auth.json',
  'secrets.json','credentials.json','appsettings.*.local.json','**/.aws/**','**/Secrets/**','**/credentials/**']
  .map(p=>':(exclude,icase,glob)'+(p.startsWith('**/') ? p : '**/'+p))

export function resolveRevision(repo, ref) {
  return git(repo,'rev-parse','--verify','--end-of-options',ref+'^{commit}')
}

// Sample's two vault client libraries are source code. Keep all other Secrets paths filtered.
function selections(id,repo,revision) {
  const groups=[['.',...exclude]]
  if(id==='demo-delta'){
    const files=git(repo,'ls-tree','-r','--name-only','-z',revision,'--','Secrets').split('\0')
      .filter(p=>/^Secrets\/Sample\.Secrets(?:\.Abstractions)?\/(?:Vault\/|Configuration\/)?[A-Za-z0-9_.]+\.(?:csproj|cs)$/.test(p))
    if(files.length) groups.push(files)
  }
  return groups
}
function extract(id, repo, revision, target, temp) {
  mkdir(target)
  const archive = join(temp,'source.tar')
  for(const paths of selections(id,repo,revision)){
    execFileSync('git',['archive','--format=tar','--output='+archive,revision,'--',...paths],{cwd:repo})
    execFileSync('tar',['-xf',archive,'--no-same-owner','-C',target])
    unlinkSync(archive)
  }
}

export function snapshot(id, repo, {base,working=false,write=false,nuget=false}={}, storage=tasks) {
  const head=resolveRevision(repo,'HEAD')
  const baseline=base ? resolveRevision(repo,base) : head
  const parent=join(storage,id)
  mkdir(parent)
  const dir=join(parent,'run-'+randomUUID())
  mkdirSync(dir,{mode:0o700})
  const workspace=join(dir,'repo')
  try {
    extract(id,repo,baseline,workspace,dir)
    git(workspace,'init','--quiet','--template=')
    // This index is the immutable diff base. Never change the user's own index.
    git(workspace,'-c','core.autocrlf=false','add','-f','--','.')
    if (baseline!==head) {
      const candidate=join(dir,'candidate')
      extract(id,repo,head,candidate,dir)
      renameSync(join(workspace,'.git'),join(candidate,'.git'))
      rmSync(workspace,{recursive:true})
      renameSync(candidate,workspace)
    }
    if (working) for(const paths of selections(id,repo,head)){
      const patch=execFileSync('git',['diff','--binary','--no-ext-diff','--no-textconv',head,'--',...paths],
        {cwd:repo,maxBuffer:64*1024*1024})
      if (patch.length) execFileSync('git',['apply','--whitespace=nowarn','-'],{cwd:workspace,input:patch})
    }
    const info={id,workspace,write,working,head,baseline}
    const cache=join(homedir(),'.nuget/packages')
    if (nuget && existsSync(cache)) info.nuget=cache
    save(join(dir,'task.json'),info)
    return info
  } catch (err) {
    rmSync(dir,{recursive:true,force:true})
    throw err
  }
}
