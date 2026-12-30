import {hasPullRequest} from './review.mjs'
import {basename} from 'node:path'
const normalize=text=>text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').trim()
const names=(id,project)=>[id,basename(project.repo)].filter(name=>/^[\w-]+$/.test(name))
  .map(name=>new RegExp('(?<![\\w-])'+normalize(name)+'(?![\\w-])','gi'))

export function mentioned(projects,message){
  return Object.keys(projects).filter(id=>names(id,projects[id]).some(re=>re.test(normalize(message))))
}
export function identify(projects,message){
  const matches=mentioned(projects,message)
  if(matches.length!==1) throw Error('Name exactly one registered project in your request.')
  return matches[0]
}

// A pasted finding is evidence. Require an explicit repair directive on its
// own line, and never infer publishing rights from the report.
export function reportedFinding(text){
  const lines=text.trim().split(/\r?\n/)
  const directive=normalize(lines.pop())
  if(!/^(?:(?:now|please|acum|te rog|vreau sa)\s+)*(?:solve|resolve|fix|repair|address|repara|rezolva|corecteaza)(?:\b|-)/.test(directive)) return
  const description=lines.join('\n').trim()
  const locations=[...description.matchAll(/(?:^|\s)([\w./-]+\.\w+:[1-9]\d*)\b/g)]
  if(locations.length!==1||hasPullRequest(text)) return
  return {location:locations[0][1],description}
}

export function intent(id,project,request){
  const pr=hasPullRequest(request)
  let text=normalize(request.replace(/https:\/\/bitbucket\.org\/\S+/gi,' '))
  for(const name of names(id,project)) text=text.replace(name,' ')
  const clauses=text.split(/[,;.!\n]|\b(?:and then|and|then|si apoi|si|apoi)\b/)
    .map(s=>s.trim().replace(/^(?:(?:now|acum|please|te rog|vreau sa|sa|in|for|pentru|pe|dupa review)\b|[\s:-])+/,''))
  const any=re=>clauses.some(s=>re.test(s))
  const hypothetical=/[?`"“”]|\b(?:if|daca|example|exemplu|pretend|suppose|hypothetical|would|could|how to|cum sa|preview|simulate|dry run)\b/.test(text)
  const denied=/\b(?:do not|don['’]?t|never|without|no|nu|fara|avoid|skip|except|only|doar|read[- ]only)\b/
  const edit=/^(?:implement|fix|solve|resolve|repair|refactor|modify|update|add|create|remove|change|write|edit|upgrade|implement(?:eaza|ezi)|repara|repari|rezolva|rezolvi|corecteaza|adauga|modifica|actualizeaza|scrie|refactorizeaza)\b/
  const conflicts=(pr||/\b(?:git|merge|pr|pull request)\b/.test(text))&&any(/^(?:(?:resolve|fix|solve)\s+(?:(?:the|all|these|git|pr|merge)\s+)*conflicts?|(?:rezolva|rezolvi|repara|solutioneaza)\s+(?:(?:toate|aceste)\s+)*conflict(?:ul|ele|e)(?:\s+de\s+merge)?)\b/)
  const reviewFix=any(/^(?:fix|repair|address|resolve|implement|apply|repara|rezolva|corecteaza|aplica|implementeaza)\s+(?:(?:all|of|the|those|these|your|above|previous|remaining|toate|aceste|acele|\d+)\s+)*(?:(?:review\s+)?(?:observations?|findings?)|review (?:comments?|feedback)|observati(?:i|ile|a)|constatari(?:le)?|comentariile din review)\b/)
  const publish=/^(?:push|publish|fa push|faci push|da push|publica)(?:\s+(?:(?:the |these )?(?:reviewed |approved )?(?:changes?|branch|commit|code)|codul|modificarile))?(?:\s+(?:to |pe |la |in )?(?:origin|github))?(?:\s+(?:after (?:independent )?(?:review|approval)|dupa (?:review|aprobare)))?$/
  const noEdit=/\b(?:do not|don['’]?t|never|without|no|nu|fara|avoid|skip|only|doar|read[- ]only)\b(?!\s+(?:push|publish|fa push|publica)\b)/
  // Counts in evidence and resource constraints do not deny edits.
  const finding=reportedFinding(request)
  const permissions=!finding?text:text
    .replace(/\b(?:only|doar)\s+(?:one|two|three|un|o|doi|doua|\d+)\b/g,'')
    .replace(/\b(?:without (?:high|excessive) (?:usage of tokens|token usage)|without (?:using|spending) (?:too )?many tokens|fara (?:consum mare de|a consuma multi) tokeni)\b/g,'')
  const write=!hypothetical&&(any(edit)||reviewFix||conflicts||!!finding)&&!noEdit.test(permissions)
  const push=write&&!denied.test(text)&&!finding&&any(publish)
  let suggested='investigate'
  if(write&&conflicts) suggested='build'
  else if(write) suggested=finding||reviewFix||/bug|regres|defect|fix|solve|rezolva|error|eroare|repar|delayed|intarzi|corecte/.test(text)?'fix-bug':'implement-feature'
  else if(/\b(plan|planifica|planificare|strategie)\b/.test(text)) suggested='plan-task'
  else if(/review|revizui|revedere/.test(text)) suggested='review-change'
  else if(/\b(?:test\w*|verif\w*|validat\w*|validez\w*|valida\w*)\b/.test(text)) suggested='verify-change'
  else if(/design|\bux\b|interfata/.test(text)) suggested='design'
  else if(/requirement|cerinte|business rule|reguli/.test(text)) suggested='requirements'
  else if(/pipeline|deploy|diagnos|diagnost|infrastructure|build/.test(text)) suggested='diagnose'
  const allowed=write&&conflicts?['build']:write?['fix-bug','implement-feature','build']:
    ['investigate','requirements','design','diagnose','plan-task','verify-change','review-change']
  if(pr&&!write) return {suggested:'review-change',allowed:['review-change'],write:false,push:false}
  return {suggested,allowed,write,push,...(write&&conflicts?{resolveConflicts:true}:{}),...(write&&!conflicts&&reviewFix?{reviewFix:true}:{})}
}
