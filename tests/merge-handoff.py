"""Exercise the blocked merge handoff against a disposable installed Hermes board."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
runtime = json.loads(subprocess.check_output(["hermes", "--print-runtime-command"]))
bootstrap = runtime[-1].split("runpy.run_module(")[0]
runtime[-1] = bootstrap + "exec(sys.stdin.read())"
paths = json.loads(subprocess.check_output(runtime, input="import json;print(json.dumps(sys.path))", text=True))
runtime[-1] = "import sys; sys.path[:]=" + repr(paths) + "; exec(sys.stdin.read())"

with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home, HERMES_HOME=home + "/.hermes")
    subprocess.run(runtime, check=True, cwd=source, env=env, text=True, input="""
from pathlib import Path
import io, json, sys, runpy, hashlib, subprocess
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
folder = Path.home()/'fixture'
repo = folder/'repo'
repo.mkdir(parents=True)
def git(*args):
    return subprocess.check_output(['git', '-c', 'user.name=Fixture', '-c', 'user.email=a@example.org',
                                    *args],cwd=repo,text=True).strip()
git('init','-q','-b','feature')
git('commit','-qm','fixture','--allow-empty')
db=Path.home()/'.hermes/kanban/boards/stackato-demo/kanban.db'
db.parent.mkdir(parents=True,exist_ok=True)
with connect_closing(db) as conn:
    owner='bmad-agent-dev'
    card=kb.create_task(conn,title='Merge',created_by='stackato',workspace_kind='dir',
                        workspace_path=str(repo),assignee=owner)
    task=kb.claim_task(conn,card)
    run=task.current_run_id
    assert kb.block_task(conn,card,reason='Tests failed',kind='needs_input')
selection=dict(model='gpt-6.3-astra',provider='openai-codex',effort='xhigh')
info=dict(models={card:selection},modelHistory=[],workspace=str(repo),cards={card:'developer'},
          write=True,push=True,remediation=dict(merge=True,sameBranch=True))
state=dict(lastRun=run,fingerprint='f'*64)
(folder/'task.json').write_text(json.dumps(info))
(folder/'state.json').write_text(json.dumps(state))
(folder/'merge-evidence.json').write_bytes(b'{}')
data=dict(workspace=str(repo),board='stackato-demo',card=card,run=run,mergeReview=True,push=True,
          fingerprint=state['fingerprint'],selection=selection,commit=git('rev-parse','HEAD'),
          evidenceHash=hashlib.sha256(b'{}').hexdigest())
def execute(**kwargs):
    sys.stdin=io.StringIO(json.dumps(dict(data,**kwargs)))
    runpy.run_path('scripts/kanban-rework.py',run_name='__main__')
def reject(**kwargs):
    try: execute(**kwargs)
    except ValueError: return
    raise AssertionError('Unexpected handoff')
reject(run=run+1)
reject(evidenceHash='bad')
reject(commit='0'*40)
assert json.loads((folder/'task.json').read_text())==info
execute()
reject()
assert not json.loads((folder/'task.json').read_text())['push']
assert json.loads((folder/'state.json').read_text())['handoff']['merge']
with connect_closing(db) as conn:
    assert kb.get_task(conn,card).skills==['bmad-code-review']
    reviewer=kb.claim_review_task(conn,card)
    assert reviewer.assignee=='bmad-code-review' and reviewer.current_run_id!=run
    sys.stdin=io.StringIO(json.dumps(dict(data,run=reviewer.current_run_id,nextSkill='bmad-agent-dev',**selection)))
    runpy.run_path('scripts/kanban-model.py',run_name='__main__')
    assert kb.get_task(conn,card).skills==['bmad-agent-dev']
    assert kb.request_changes(conn,card,reason='Defect',expected_run_id=reviewer.current_run_id)==(True,owner)
print('Blocked merge handoff, replay protection and reviewer return passed.')

with connect_closing(db) as conn:
    card=kb.create_task(conn,title='Fix findings',created_by='stackato',workspace_kind='dir',
                        workspace_path=str(repo),assignee=owner)
    run=kb.claim_task(conn,card).current_run_id
    assert kb.block_task(conn,card,reason='Comparison pending',kind='needs_input')
info.update(workflow='fix-bug', pilot=dict(fromReview=True,deep=True), remediation=dict(sameBranch=True),
            cards={card:'developer'},models={card:selection})
state.update(lastRun=run)
(folder/'task.json').write_text(json.dumps(info))
(folder/'state.json').write_text(json.dumps(state))
proof=dict(run=run,card=card,fingerprint=state['fingerprint'],digest='c'*64)
decision=dict(role='developer',commit=data['commit'],next='qa',comparison=proof['digest'])
qa=dict(fixComparison=proof,quality=dict(history=[decision]),handoff=dict(card=card,run=run,fingerprint=state['fingerprint']))
data.update(card=card,run=run,selection=dict(**selection,role='qa'),qaTransfer=qa,
            stateHash=hashlib.sha256((folder/'state.json').read_bytes()).hexdigest())
reject(stateHash='stale')
reject(selection=dict(**selection,role='reviewer'))
reject(qaTransfer=dict(qa,fixComparison=dict(proof,run=run+1)))
execute()
reject()
saved=json.loads((folder/'state.json').read_text())
assert saved['fixComparison']==proof and saved['quality']==qa['quality']
assert not json.loads((folder/'task.json').read_text())['push']
with connect_closing(db) as conn:
    assert kb.get_task(conn,card).skills==['bmad-tea']
    murat=kb.claim_review_task(conn,card)
    assert murat.assignee=='bmad-tea' and murat.current_run_id!=run
print('Blocked PR correction recovered into independent QA on the same card with automatic push off.')
""")
