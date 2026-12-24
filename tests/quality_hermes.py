"""Exercise real Hermes claims in the disposable integration home."""
import json
import re


def pilot(src, repo, cli, worker):
    # Use this disposable checkout's known offline check for the synthetic task.
    config = src / "projects/checks.json"
    checks = json.loads(config.read_text())
    checks["vivai-va"] = checks["hermes-style"]
    config.write_text(json.dumps(checks))
    cli("register", "vivai-va", str(repo))
    flow = cli("fix-bug", "vivai-va", "Repair the policy example", "--hold")
    steps = re.findall(r"Card: (\w+) (\w+)", flow)
    assert [role for _, role in steps] == ["analyst", "architect", "qa", "reviewer", "developer"], flow
    for card, role in steps[:2]:
        worker(card, role, "ok('kanban_complete',summary='Identified constraints and scope.')", "vivai-va")
    worker(steps[2][0], "qa", """
assert ok(operation='context')['quality']['phase']=='design'
assert 'error' in call('kanban_complete',summary='Missing contract')
ok('kanban_complete',summary='QA test design',metadata={'criteria':[dict(rule='The example is present',source='README.md',probe='Check the file')]})
""", "vivai-va")
    worker(steps[3][0], "reviewer", """
assert not ok(operation='context')['quality']['locked']
assert 'error' in call('kanban_complete',summary='No consent')
ok('kanban_complete',summary='Reviewed coverage',metadata=dict(acceptContract=True,rationale='The check detects a missing example.'))
""","vivai-va")
    card=steps[-1][0]
    setup="""
ctx=ok(operation='context')
q=ctx['quality']
assert q['locked'] and len(q['criteria'])==2
assert ok(operation='workspace',command='git status --short')['status']==0
ok(operation='check',check='policy')
report=dict(evidence=[dict(id=c['id'],proof='Verified '+c['id']+' by checking the example.') for c in q['criteria']],
            impact='No callers outside the fixture.',adversarial='Missing file fails the check.',
            reassessment=[dict(id=k,status='fixed',proof='Retested the recorded counterexample.') for k in q['requiredFindings']])
"""
    for i in range(2):
        worker(card,"developer","""
assert 'error' in call('kanban_request_review',reviewer='stackato-reviewer',summary='Skip QA')
assert ok(operation='workspace',command='echo example >> example && git add example && git commit -m example')['status']==0
"""+setup+"""
assert 'error' in call(operation='assess',assessment={**report,'evidence':[]})
assert ok(operation='assess',assessment=report)['next']=='qa'
assert 'error' in call('kanban_request_review',reviewer='stackato-reviewer',summary='Skip QA')
ok('kanban_request_review',reviewer='stackato-qa',summary='Self-review passed.')
""","vivai-va")
        worker(card,"qa",setup+"""
assert q['phase']=='verification'
assert 'error' in call('kanban_complete',summary='Skip review')
assert 'error' in call(operation='assess',assessment=report)
assert ok(operation='workspace',note='qa-test',command='true')['status']!=0
probe=ok(operation='workspace',note='qa-test',command='''cat >/tmp/probes/test_case.py <<'PY'
import pathlib,unittest
class Probe(unittest.TestCase):
    def test_addition(self):
        self.assertFalse(pathlib.Path('/tmp/base/example').exists())
        self.assertTrue(pathlib.Path('/tmp/candidate/example').is_file())
PY''')
assert probe['status']==0,probe
assert ok(operation='assess',assessment=report)['next']=='reviewer'
ok('kanban_request_review',reviewer='stackato-reviewer',summary='Adversarial checks passed.')
""","vivai-va")
        if not i:
            worker(card,"reviewer",setup+"""
report['findings']=[dict(title='Second line missing',criterion='AC2',location='example:1',origin='regression',severity='high',proof='Only one line present.',blocker=True)]
assert ok(operation='assess',assessment=report)['next']=='developer'
ok('kanban_request_review',reviewer='stackato-developer',summary='F1 needs another example.')
""","vivai-va")
        else:
            worker(card,"reviewer",setup+"""
assert q['comparison']['incremental'] and q['comparison']['files']==['example']
assert q['requiredFindings']==['F1']
assert ok(operation='assess',assessment=report)['next']=='approve'
ok('kanban_complete',summary='Two examples verified.',metadata=dict(verdict='approve',business='Complies',documentation='Matches',implementation='Two examples',consumers='No clients'))
""","vivai-va")
    report=json.loads(cli("evidence","vivai-va",card))
    assert report["approval"]["role"]=="reviewer"
    assert report['quality']['findings'][0]['status']=='fixed'
    assert report['corrections']==1
    print('Native pilot contract, QA, incremental correction and fresh review passed.',flush=True)

    # Use a real source branch on the disposable origin and stub only MCP metadata.
    import os
    import subprocess
    env = dict(HOME=str(src.parent), LANG='C.UTF-8',
               PATH=str(src.parent/'.local/bin')+':'+os.environ['PATH'])
    remote = src.parent / 'origin.git'
    assert remote.resolve() == (repo.parent / 'origin.git').resolve()
    head = subprocess.check_output(['git','-C',repo,'rev-parse','HEAD'],env=env,text=True).strip()
    ref = 'refs/heads/VA-417'
    subprocess.run(['git','-C',remote,'update-ref',ref,head],env=env,check=True)
    metadata = dict(id=228, url='https://bitbucket.org/demo/app/pull-requests/228', state='OPEN',
                    source='VA-417', destination='development', sourceRepo='demo/app',
                    destinationRepo='demo/app', head=head)
    (src / 'packages/hermes-client/atlassian.py').write_text(
        "import json,sys\nassert sys.argv[1]=='metadata' and json.loads(sys.argv[2])['prId']==228\n"
        + "print(" + repr(json.dumps(metadata)) + ")\n")
    intake = subprocess.check_output(['node', '--input-type=module'], cwd=src, env=env, text=True, input="""
import { createHash } from 'node:crypto'
import { assign } from './packages/core/assignments.mjs'
import { plan } from './packages/core/workspace.mjs'
import { sourceOrigin } from './scripts/repository.mjs'
import { readRegistry } from './scripts/core.mjs'
const id='vivai-va', request='Please fix these review findings.'
const routing=plan(id,request)
const findings=[{title:'Missing example', problem:'No example file', location:'example:1', severity:'medium'}]
const digest=createHash('sha256').update(JSON.stringify(findings)).digest('hex')
const source='VA-417', destination='development'
const origin=sourceOrigin(readRegistry()[id].repo,source,destination)
const remediation={findings,digest,target:{workspaceId:'demo',repoId:'app',prId:228},count:1,head:routing.head,
  sameBranch:true,source,destination,origin}
console.log(assign({id,request,routing,action:'task',live:true,write:true,head:routing.head,remediation,
  uiRequest:'fixture',options:{hold:true,push:true}}))
""").strip().splitlines()[-1]
    assert re.fullmatch(r"t_[0-9a-z]+", intake), intake
    worker(intake,'orchestrator',"""
ctx=ok(operation='context')
assert ctx['quality']['fromReview'] and ctx['quality']['locked']
assert ctx['routing']['roles']==['orchestrator','developer','qa','reviewer']
assert 'error' in call(operation='route',workflow='build')
flow=ok(operation='route',workflow='fix-bug')
assert list(flow['cards'].values())==['orchestrator','developer','orchestrator'],flow
ok('kanban_complete',summary='Fix the attached example finding.')
""",'vivai-va')
    steps=json.loads(cli('progress','vivai-va',intake))['cards']
    card=steps[1]['card']
    short=setup.replace("len(q['criteria'])==2", "len(q['criteria'])==1 and q['requiredFindings']==['PR1']")
    worker(card,'developer',"""
assert ok(operation='assess',assessment=dict(escalate='analyst',reason='Which example is required?'))['next']=='analyst'
ok('kanban_request_review',reviewer='stackato-analyst',summary='Clarify the example.')
""",'vivai-va')
    worker(card,'analyst',"""
assert ok(operation='context')['quality']['phase']=='escalation'
assert ok(operation='assess',assessment=dict(recommendation='Use the documented example.'))['next']=='developer'
ok('kanban_request_review',reviewer='stackato-developer',summary='Use the documented example.')
""",'vivai-va')
    worker(card,'developer',"""
assert 'error' in call(operation='assess',assessment=dict(escalate='analyst',reason='Repeat consultation.'))
assert ok(operation='workspace',command='test $(git branch --show-current) = VA-417 && echo example >> example && git add example && git commit -m resolve')['status']==0
"""+short+"""
assert 'error' in call(operation='assess',assessment={**report,'reassessment':[]})
assert ok(operation='assess',assessment=report)['next']=='qa'
assert 'error' in call('kanban_request_review',reviewer='stackato-reviewer',summary='Skip QA')
ok('kanban_request_review',reviewer='stackato-qa',summary='Verify PR1.')
""",'vivai-va')
    worker(card,'qa',short+"""
assert 'error' in call(operation='assess',assessment=report)
assert ok(operation='workspace',note='qa-test',command='''cat >/tmp/probes/test_case.py <<'PYTEST'
import pathlib,unittest
class Probe(unittest.TestCase):
    def test_addition(self):
        self.assertFalse(pathlib.Path('/tmp/base/example').exists())
        self.assertTrue(pathlib.Path('/tmp/candidate/example').is_file())
PYTEST''')['status']==0
assert ok(operation='assess',assessment=report)['next']=='reviewer'
ok('kanban_request_review',reviewer='stackato-reviewer',summary='Verified example.')
""",'vivai-va')
    worker(card,'reviewer',short+"""
assert 'error' in call(operation='assess',assessment={**report,'reassessment':[]})
assert ok(operation='assess',assessment=report)['next']=='approve'
ok('kanban_complete',summary='PR1 verified.',metadata=dict(verdict='approve',business='Complies',documentation='Matches',implementation='New example',consumers='No clients'))
""",'vivai-va')
    result=json.loads(cli("evidence","vivai-va",card))
    assert result["quality"]["findings"][0]["status"]=="fixed"
    assert result["delivery"]["status"]=="pushed", result.get("delivery")
    assert result["delivery"]["branch"]=="VA-417"
    assert result["delivery"]["prUrl"]==metadata["url"]
    published = subprocess.check_output(['git','-C',remote,'rev-parse',ref],env=env,text=True).strip()
    assert published == result["approval"]["commit"] != head
    assert result["delivery"]["commit"]==result["approval"]["commit"]
    assert result["corrections"]==0
    print('Fix findings to Developer, QA, Reviewer and disposable origin passed.',flush=True)
