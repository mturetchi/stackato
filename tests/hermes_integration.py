"""Exercise the installed Hermes runtime in separate processes with a disposable HOME."""
import json
import os
from pathlib import Path
import re
import shutil
import shlex
import subprocess
import tempfile

SOURCE = Path(__file__).resolve().parents[1]
CLI = SOURCE / "scripts/stackato.mjs"
RUNTIME = json.loads(subprocess.check_output(["hermes", "--print-runtime-command"]))
assert "runpy.run_module" in RUNTIME[-1]
RUNTIME[-1] = RUNTIME[-1].split("runpy.run_module")[0] + "exec(sys.stdin.read())"

PATHS=json.loads(subprocess.check_output(RUNTIME,input="import json; print(json.dumps(sys.path))",text=True))
BOOT="import os,sys,runpy; sys.path[:]=" + repr(PATHS) + "; "
RUNTIME[-1]=BOOT+"exec(sys.stdin.read())"
# Only run adapter scripts in this isolated interpreter. The test drives workers
# itself, so refuse the inline gateway bootstrap before it can launch a daemon.
NATIVE_COMMAND=json.dumps([*RUNTIME[:-1], BOOT + "len(sys.argv)>1 or sys.exit(1); runpy.run_module('hermes_cli.main')"])

WORKER = """
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_dispatch import _resolve_worker_cli_toolsets
from hermes_cli.config import load_config
import model_tools, json
from pathlib import Path
env=os.environ
db=Path(env['HERMES_KANBAN_DB'])
tid=env['HERMES_KANBAN_TASK']
from hermes_cli.kanban_db_connect import connect
conn=connect(db_path=db)
task=kb.get_task(conn,tid)
assert task.assignee==env['HERMES_PROFILE'],task
assert task.provider_override=='openai-codex'
assert task.model_override in ('gpt-6.2-sol','gpt-6.3-astra')
assert task.reasoning_effort in ('medium','high','xhigh','max')
if task.status=='blocked':
    assert kb.unblock_task(conn,tid)
if task.status=='review':
    task=kb.claim_review_task(conn,tid)
else:
    task=kb.claim_task(conn,tid)
assert task
env.update(HERMES_KANBAN_WORKSPACE=task.workspace_path,HERMES_KANBAN_RUN_ID=str(task.current_run_id),
           HERMES_KANBAN_CLAIM_LOCK=task.claim_lock)
ts=_resolve_worker_cli_toolsets(env['HERMES_HOME'])
tools=model_tools.get_tool_definitions(ts, load_config()['agent']['disabled_toolsets'], quiet_mode=True)
assert 'stackato_task' in [x['function']['name'] for x in tools]
def call(name='stackato_task',**args):
    return json.loads(model_tools.handle_function_call(name,args))
def ok(name='stackato_task',**args):
    out=call(name,**args)
    assert 'error' not in out,out
    return out
"""

def run(home):
    env = {"HOME":str(home),"PATH":os.environ["PATH"],"LANG":"C.UTF-8"}
    profiles=home/".hermes/profiles"
    boards=home/".hermes/kanban/boards"
    bin_dir=home/".local/bin"
    bin_dir.mkdir(parents=True)
    launcher=bin_dir/"hermes"
    # Materialize a clean source tree. Use the installed Hermes interpreter
    # and its native distribution APIs without touching live agent homes.
    src=home/"stackato"
    for rel in subprocess.check_output(["git","ls-files","-co","--exclude-standard","-z"],cwd=SOURCE,text=True).split("\0"):
        path=SOURCE/rel
        if path.is_file():
            (src/rel).parent.mkdir(parents=True,exist_ok=True)
            shutil.copy(path,src/rel)
    shutil.copytree(SOURCE/"bmad/.hermes",src/"bmad/.hermes")
    hosts=json.loads((src/"bmad/hosts.json").read_text())
    CLI=src/"scripts/stackato.mjs"
    wrapper=BOOT+"""
import argparse
assert sys.argv[1:3]==['-p','default']
if sys.argv[3]=='profile':
    from hermes_cli.profile_distribution import install_distribution,update_distribution
    if sys.argv[4]=='install':
        install_distribution(sys.argv[5])
    else:
        assert sys.argv[4]=='update'
        update_distribution(sys.argv[5],force_config='--force-config' in sys.argv)
else:
    assert sys.argv[3]=='kanban'
    from hermes_cli.kanban import build_parser,kanban_command
    p=argparse.ArgumentParser()
    build_parser(p.add_subparsers())
    sys.exit(kanban_command(p.parse_args(sys.argv[3:])))
"""
    launcher.write_text("#!/bin/sh\nif [ \"$1\" = --print-runtime-command ]; then echo "+shlex.quote(NATIVE_COMMAND)+"; exit; fi\nexec "+shlex.join(RUNTIME[:-1]+[wrapper])+' "$@"\n')
    launcher.chmod(0o700)
    env["PATH"]=str(bin_dir)+":"+env["PATH"]
    if os.getenv("STACKATO_UI_INTEGRATION"):
        subprocess.run(["node",SOURCE/"tests/projects-smoke.mjs"],check=True,
                       env=dict(env,STACKATO_TEST_KANBAN="isolated"))
    # Keep this offline. A different model provider needs no catalog download.
    install=dict(env)
    def setup():
        subprocess.run(["node",src/"scripts/install.mjs"],cwd=src,env=install,check=True,stdout=subprocess.PIPE)
    setup()
    cfg=profiles/"bmad-tea/config.yaml"
    cfg.write_text(cfg.read_text()+"\n")
    before=cfg.read_bytes()
    setup()
    assert cfg.read_bytes()==before
    import yaml
    custom=yaml.safe_load(before)
    custom['agent']['reasoning_effort']='low'
    custom['model']['default']='gpt-6.3-astra'
    custom['stackato']={'adaptive':False}
    cfg.write_text(json.dumps(custom))
    setup()
    assert yaml.safe_load(cfg.read_text())==custom
    cfg.write_bytes(before)
    for role,name in hosts.items():
        installed=profiles/name
        assert name in (installed/"SOUL.md").read_text()
        assert (installed/"plugins/stackato-guard/runtime.json").is_file()
        assert (installed/"skills"/name/"SKILL.md").is_file()
    review = hosts["reviewer"]
    dev_skills = profiles/hosts["developer"]/"skills"
    review_skills = profiles/review/"skills"
    assert (dev_skills/review/"SKILL.md").read_bytes() == (review_skills/review/"SKILL.md").read_bytes()
    assert (dev_skills/review/"references").is_dir()
    assert not (review_skills/hosts["developer"]).exists()
    print("Clean eight-profile installation and update passed.",flush=True)

    def cli(*args):
        return subprocess.check_output(["node",str(CLI),*args],env=env,text=True).strip()

    def worker(card,role,code,project="demo-foxtrot"):
        board="stackato-"+project
        name=hosts[role]
        proc=dict(env,HERMES_HOME=str(profiles/name),HERMES_PROFILE=name,HERMES_KANBAN_BOARD=board,
                  HERMES_KANBAN_DB=str(boards/board/"kanban.db"),HERMES_KANBAN_TASK=card)
        subprocess.run(RUNTIME,input=WORKER+code,text=True,env=proc,check=True,cwd=home)

    def git(*args):
        return subprocess.check_output(["git",*args],env=env,text=True,cwd=home).strip()
    # Real branches and pushes are confined to disposable repositories.
    remote=home/"origin.git"
    repo=home/"checkout"
    # Exercise real Git without accessing any sibling repositories.
    seed = home / "sample"
    git("init", "-q", "-b", "main", seed)
    (seed/"README.md").write_text("# Example project\n")
    (seed/"tests/sample").mkdir(parents=True)
    (seed/"tests/sample/test_example.py").write_text(
        "import unittest\nclass Example(unittest.TestCase):\n    def test_add(self): self.assertEqual(2+2,4)\nunittest.main()\n")
    git("-C", seed, "add", ".")
    git("-C", seed, "-c", "user.name=Fixture", "-c", "user.email=test@example.org", "commit", "-qm", "Fixture")
    git("clone","-q","--bare","--no-local",seed,remote)
    policy = home / ".local/share/stackato/project-policies.json"
    policy.write_text(json.dumps({"demo-foxtrot":{"checks":{"policy":{"unittest":"tests/sample/test_example.py"}}}}))
    policy.chmod(0o600)
    git("clone","-q",remote,repo)
    git("-C",repo,"config","user.name","Stackato Test")
    git("-C",repo,"config","user.email","test@example.org")
    initial=git("-C",repo,"rev-parse","HEAD")
    if os.getenv("STACKATO_QUALITY_ONLY"):
        from quality_hermes import pilot
        return pilot(src,repo,cli,worker)
    for project in ["demo-foxtrot","other"]:
        cli("register",project,str(repo))
        assert (boards/("stackato-"+project)).is_dir()
        cli("onboard-project",project,"--local")
        item=json.loads(cli("memory","list",project))[0]
        cli("memory","approve",project,item["id"])
    # Stop one verified synthetic process, keep its work, and reject stale clicks on resume.
    testcard=re.search(r"Card: (\w+)",cli("review-change","demo-foxtrot","--hold"))[1]
    worker(testcard,"reviewer","""
import subprocess, threading, runpy
from hermes_cli.kanban_db_dispatch import _set_worker_pid
from pathlib import Path
import sys
stop=runpy.run_path(str(Path.home()/"stackato/scripts/kanban-stop.py"))["stop"]
data=dict(card=tid,token=f"running:{task.current_run_id}",workspace=task.workspace_path,profile=task.assignee)
with subprocess.Popen(["sleep","60"]) as child:
    try:
        _set_worker_pid(conn,tid,child.pid,run_id=task.current_run_id,claim_lock=task.claim_lock)
        waiter=threading.Thread(target=child.wait,daemon=True)
        waiter.start()
        for invalid in [dict(data,token="running:0"),dict(data,workspace="/"),dict(data,profile="bmad-agent-dev")]:
            try: stop(conn,invalid)
            except ValueError: pass
            else: raise AssertionError("Accepted a different run")
        assert child.poll() is None
        stop(conn,data)
        waiter.join(3)
        assert not waiter.is_alive() and child.returncode<0
    finally:
        if child.poll() is None: child.terminate()
kb.recompute_ready(conn)
assert kb.get_task(conn,tid).status=="blocked" and Path(task.workspace_path).is_dir()
assert kb.unblock_task(conn,tid)
assert kb.get_task(conn,tid).status=="ready"
try: stop(conn,data)
except ValueError: pass
else: raise AssertionError("Accepted stale stop after resume")
event=conn.execute("SELECT max(id) FROM task_events WHERE task_id=?",(tid,)).fetchone()[0]
stop(conn,dict(data,token=f"ready:{event}"))
assert kb.get_task(conn,tid).status=="blocked"
""")
    print("Verified worker stop, sticky hold, resume and stale stop refusal passed.",flush=True)
    outside=re.search(r"Card: (\w+)",cli("investigate","other","inspect","--hold"))[1]
    other=cli("path","other",outside)
    route=re.search(r"Card: (\w+)",cli("ask","demo-foxtrot","inspect the package","--hold"))[1]
    worker(route,"orchestrator","""
assert 'error' in call(operation='route',role='developer')
assert 'error' in call(operation='workspace',command='pwd')
child=ok(operation='route',role='architect')['card']
assert child==ok(operation='route',role='architect')['card']
ok('kanban_complete',summary='Routed to architecture for inspection.')
""")
    onboarding=re.search(r"Card: (\w+)",cli("onboard-project","demo-foxtrot","--hold"))[1]
    worker(onboarding,"architect","""
info=ok(operation="context")
assert info["discovery"] and info["bmad"]["name"]=="bmad-agent-architect"
assert info["bmad"]["activation"]["agent"]["name"]=="Winston"
ok(operation="propose",source="README.md",note="Use the policy examples for onboarding.")
ok("kanban_complete",summary="Onboarding sources inspected.")
""")
    chat=dict(env,HERMES_HOME=str(profiles/"bmad"),HERMES_PROFILE="bmad")
    interactive="""
import model_tools,json
from hermes_cli.lifecycle import invoke_hook
tools=model_tools.get_tool_definitions(['stackato'],[],quiet_mode=True)
assert 'stackato_orchestrate' in [x['function']['name'] for x in tools]
def call(op,session='demo',turn='turn1',**args):
    return json.loads(model_tools.handle_function_call('stackato_orchestrate',dict(operation=op,**args),session_id=session,turn_id=turn))
assert 'error' in call('start')
invoke_hook('pre_llm_call',session_id='demo',turn_id='turn1',platform='cli',user_message='Investigate demo-foxtrot policy examples')
assert 'error' in call('start',session='different')
assert 'error' in call('start',turn='stale')
assert 'error' in call('start',project='other')
assert call('preview')['knowledge'][0]['project']=='demo-foxtrot'
out=call('start',hold=True)
assert out.get('held') and not out['write'],out
assert out==call('start',hold=True)
assert call('status',card=out['card'])['cards'][0]['status']=='blocked'
# A web session has to match both the registered project and original user turn.
import sqlite3
from pathlib import Path
db_path=Path.home()/".local/share/stackato/ui/workspace.db"
db_path.parent.mkdir(exist_ok=True)
with sqlite3.connect(db_path) as local:
    local.executescript('''
        CREATE TABLE conversations(id,session,project);
        CREATE TABLE requests(id,conversation,wire,mode,stage,active,requested,plan DEFAULT '{}');
        INSERT INTO conversations VALUES('chat','gui','demo-foxtrot');
        INSERT INTO requests VALUES('request','chat','demo-foxtrot: Fix this','auto','confirm',1,0,'{}');
    ''')
    for sid in ("gui","unknown"):
        invoke_hook('pre_llm_call',session_id=sid,turn_id='turn1',platform='desktop',user_message='demo-foxtrot: Fix this')
    assert 'error' in call('start',session='unknown')
    assert call('projects',session='gui')['projects']==['demo-foxtrot']
    assert call('start',session='gui')['status']=='confirm'
    assert local.execute('select stage,requested from requests').fetchone()==('confirm',1)
    invoke_hook('pre_llm_call',session_id='gui',turn_id='turn2',platform='desktop',user_message='other: Fix this')
    assert 'error' in call('start',session='gui',turn='turn2')
    wire = "demo-foxtrot: now please fix these observations. Evidence: read only? push"
    plan = dict(suggested="fix-bug", allowed=["fix-bug"], write=True, push=False,
                fix=dict(target=dict(prId=77),head="a"*40,count=8))
    local.execute("UPDATE requests SET wire=?,plan=?", (wire,json.dumps(plan)))
    local.commit()
    invoke_hook('pre_llm_call',session_id='gui',turn_id='turn3',platform='desktop',user_message=wire)
    preview=call('preview',session='gui',turn='turn3')
    assert preview['write'] and not preview['push'] and preview['findings']==8,preview
    assert preview['status']=='confirm' and preview['pr']==77
local.close()
db_path.unlink()
print(out['card'])
"""
    intake=subprocess.check_output(RUNTIME,input=interactive,env=chat,text=True,cwd=home).strip().splitlines()[-1]
    worker(intake,"orchestrator","""
assert 'error' in call(operation='route',workflow='build')
assert 'error' in call('kanban_complete',summary='Premature')
ok(operation='route',workflow='investigate')
ok('kanban_complete',summary='Routed read-only investigation.')
""")
    def ui(*args):
        return subprocess.check_output(["node",SOURCE/"tests/ui-delivery.mjs",*args],env=env,text=True,cwd=home)
    if os.getenv("STACKATO_UI_INTEGRATION"):
        created=json.loads(ui("start"))
        root,branch=created["root"],created["branch"]
    else:
        branch="codex/test-policy"
        flow=cli("task","demo-foxtrot","Fix the policy bug and push the reviewed changes","--hold","--branch",branch)
        root=re.search(r"Card: (\w+)",flow)[1]
    worker(root,"orchestrator","""
assert ok(operation='context')['routing']['push']
out=ok(operation='route',workflow='fix-bug')
assert out==ok(operation='route',workflow='fix-bug')
assert 'error' in call(operation='route',workflow='build')
ok('kanban_complete',summary='Routed a synthetic defect.')
""")
    steps=json.loads(cli("progress","demo-foxtrot",root))["cards"]
    assert [c["role"] for c in steps]==["orchestrator","analyst","architect","qa","developer","orchestrator"],steps
    cards=[c["card"] for c in steps[1:-1]]
    first=cards[0]
    worker(first,"analyst",f"""
ctx=ok(operation='context')
assert len(ctx['knowledge'])==1 and ctx['knowledge'][0]['project']=='demo-foxtrot'
assert ok(operation='workspace',command='touch forbidden')['status']!=0
assert 'error' in call('kanban_show',board='stackato-other',task_id='{outside}')
env['HERMES_KANBAN_WORKSPACE']={other!r}
for op in ['context','workspace']:
    assert 'error' in call(operation=op,command='pwd')
env['HERMES_KANBAN_WORKSPACE']=task.workspace_path
env['HERMES_KANBAN_CLAIM_LOCK']='expired'
assert 'error' in call(operation='context')
env['HERMES_KANBAN_CLAIM_LOCK']=task.claim_lock
ok(operation='checkpoint',note='Check the policy examples next.')
ok('kanban_block',reason='Pause for restart test',kind='needs_input')
assert 'error' in call(operation='context')
""")
    if os.getenv("STACKATO_UI_INTEGRATION"):
        ui("resume",first)
    else:
        cli("resume-task","demo-foxtrot",first,"--no-dispatch")
    worker(first,"analyst","""
assert ok(operation='context')['checkpoints'][-1]['note']=='Check the policy examples next.'
ok('kanban_complete',summary='Policy examples identified for the synthetic case.')
""")
    for card,role in zip(cards[1:3],["architect","qa"]):
        worker(card,role,"""
ok(operation='context')
ok('kanban_complete',summary='Synthetic reproduction details for the next stage.')
""")
    worker(cards[-1],"developer","""
ctx=ok(operation='context')
assert ctx['bmad']['name']=='bmad-agent-dev'
assert ctx['skills']==['bmad-agent-dev']
review=json.loads(model_tools.handle_function_call('skill_view',{'name':'bmad-code-review'}))
assert review.get('success') and '# Code Review' in review['content'],review.get('error')
assert ctx['shell']=='host' and ctx['autoPush'] and ctx['branch'].startswith('codex/')
result=ok(operation='workspace',command='echo example > new-file && git add new-file && git commit -m example')
assert result['status']==0,result
assert 'error' in call('kanban_complete',summary='Self approval')
assert 'error' in call('kanban_request_review',reviewer='bmad-code-review',summary='No checks')
out=ok(operation='check',check='policy')
assert out['receipt']['outcome']=='passed',out
ok('kanban_request_review',reviewer='bmad-code-review',summary='Added example and ran the policy tests.')
""")
    assert branch not in git("-C",remote,"branch","--list")
    assert "new-file" in cli("diff","demo-foxtrot",cards[-1])
    for _ in range(2):
        worker(cards[-1],"reviewer","""
ok('kanban_request_changes',reason='Synthetic correction required.')
""")
        worker(cards[-1],"developer","""
count=ok(operation='context')['corrections']
assert count>0 and task.reasoning_effort==('xhigh' if count==1 else 'max')
assert ok(operation='workspace',command='echo correction >> new-file && git commit -am correction')['status']==0
assert 'error' in call('kanban_request_review',reviewer='bmad-code-review',summary='Stale checks')
ok(operation='check',check='policy')
ok('kanban_request_review',reviewer='bmad-code-review',summary='Correction ready.')
""")
    if os.getenv("STACKATO_UI_INTEGRATION"):
        worker(cards[-1],"reviewer","""
assert 'error' in call('kanban_request_changes',reason='Attempt third correction')
ok('kanban_block',reason='Remaining issue F1. Another round required.',kind='needs_input')
""")
        ui("rework",cards[-1])
        worker(cards[-1],"developer","""
ctx=ok(operation='context')
assert ctx['corrections']==3 and 'F1' in ctx['authorizedRework']['findings']
assert 'error' in call('kanban_request_review',reviewer='bmad-code-review',summary='No fresh checks')
assert ok(operation='workspace',command='echo authorized >> new-file && git commit -am authorized')['status']==0
ok(operation='check',check='policy')
ok('kanban_request_review',reviewer='bmad-code-review',summary='Authorized correction ready.')
""")
        worker(cards[-1],"reviewer","""
assert 'error' in call('kanban_request_changes',reason='No automatic fourth correction')
ok('kanban_block',reason='F2 needs another operator decision.',kind='needs_input')
assert kb.get_task(conn,tid).status=='triage'
""")
        ui("triage",cards[-1])
        worker(cards[-1],"developer","""
ctx=ok(operation='context')
assert ctx['corrections']==4 and 'F2' in ctx['authorizedRework']['findings']
assert ok(operation='workspace',command='echo fourth >> new-file && git commit -am fourth')['status']==0
ok(operation='check',check='policy')
ok('kanban_request_review',reviewer='bmad-code-review',summary='Fourth correction ready.')
""")
    worker(cards[-1],"reviewer","""
assert task.reasoning_effort=='max'
assert 'error' in call('kanban_request_changes',reason='No more automatic rounds')
evidence=dict(business='Synthetic example',documentation='No changed promises',implementation='New example file',consumers='No readers',verdict='approve')
assert 'error' in call('kanban_complete',summary='Stale results',metadata=evidence)
assert ok(operation='workspace',command='touch forbidden')['status']!=0
assert 'new-file' in ok(operation='workspace',command='git diff --name-only HEAD^ --')['output']
out=ok(operation='check',check='policy')
assert out['receipt']['outcome']=='passed',out
ok('kanban_complete',summary='Independent checks passed for the example.',metadata=evidence)
""")
    assert json.loads(cli("evidence","demo-foxtrot",cards[-1]))["approval"]["role"]=="reviewer"
    workspace=Path(cli("path","demo-foxtrot",cards[-1]))
    report=json.loads(cli("evidence","demo-foxtrot",cards[-1]))
    assert report.get("delivery",{}).get("status")=="pushed",report
    assert git("-C",remote,"rev-parse",branch)==report["approval"]["commit"]
    assert git("-C",repo,"rev-parse","HEAD")==initial and not (repo/"new-file").exists()
    assert "Push: pushed" in cli("status","demo-foxtrot",cards[-1])
    assert "Pushed" in cli("push","demo-foxtrot",cards[-1])
    worker(steps[-1]["card"],"orchestrator","""
assert ok(operation='context')['stage']=='report'
assert 'error' in call('kanban_complete',summary='Premature report')
progress=ok(operation='progress')
assert progress['delivery']['status']=='pushed'
assert 'Independent checks passed' in progress['cards'][-2]['result'],progress['cards'][-2]
assert 'error' in call(operation='route',workflow='fix-bug')
ok(operation='propose',source='README.md',note='Check policy examples during onboarding.')
ok('kanban_complete',summary='Reported verified delivery.')
""")
    if os.getenv("STACKATO_UI_INTEGRATION"):
        ui("result",root)
    (workspace/"changed").write_text("untracked")
    if os.getenv("STACKATO_UI_INTEGRATION"):
        ui("stale",root)
        print("UI → native Kanban → independently reviewed local Git delivery passed.",flush=True)
    evidence=json.loads(cli("evidence","demo-foxtrot",cards[-1]))
    assert not evidence["approval"] and not evidence["results"]
    refused=subprocess.run(["node",str(CLI),"push","demo-foxtrot",cards[-1]],env=env,capture_output=True,text=True)
    assert refused.returncode and "approval" in refused.stderr
    isolated=re.search(r"Card: (\w+)",cli("build","demo-foxtrot","Local only","--hold","--snapshot"))[1]
    worker(isolated,"developer","""
assert ok(operation='context')['shell']=='sandbox'
assert ok(operation='workspace',command='test -z "$(git remote)" && touch example && test "$HOME" = /tmp/home')['status']==0
ok("kanban_block",reason="End of snapshot check",kind="needs_input")
""")
    inplace=re.search(r"Card: (\w+)",cli("build","demo-foxtrot","Edit locally","--hold","--in-place"))[1]
    assert Path(cli("path","demo-foxtrot",inplace))==repo
    worker(inplace,"developer","""
assert ok(operation='context')['mode']=='in-place'
assert ok(operation='workspace',command='echo edited > local-file')['status']==0
ok("kanban_block",reason="End of sandbox exercise",kind="needs_input")
""")
    assert (repo/"local-file").read_text()=="edited\n"
    for project in ["demo-foxtrot", "other", "demo-alpha", "demo-bravo", "demo-charlie", "demo-delta"]:
        if project not in ("demo-foxtrot","other"):
            copy = home / project
            git("clone", "-q", remote, copy)
            cli("register",project,str(copy))
        cli("onboard-project",project,"--local")
        check=re.search(r"Card: (\w+)",cli("review-change",project,"--hold"))[1]
        worker(check,"reviewer","""
assert ok(operation='context')['project']==env['HERMES_KANBAN_BOARD'][9:]
assert ok(operation='workspace',command='git ls-files | head -1')['output'].strip()
assert ok(operation='workspace',command='touch denied')['status']!=0
assert 'error' in call('kanban_complete',summary='Attempt without review fields')
ok('kanban_block',reason='Offline test only',kind='needs_input')
""",project)
        print(project,"read-only review and onboarding passed",flush=True)
    print("Hermes restart, isolation, workflow, handoff and invalidation passed.")

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="stackato-hermes-",dir="/tmp") as directory:
        run(Path(directory))
