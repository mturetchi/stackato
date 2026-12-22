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
    launcher.write_text("#!/bin/sh\nexec "+shlex.join(RUNTIME[:-1]+[BOOT+"import argparse;from hermes_cli.kanban import build_parser,kanban_command; p=argparse.ArgumentParser();build_parser(p.add_subparsers());assert sys.argv[1:4]==['-p','default','kanban'];sys.exit(kanban_command(p.parse_args(sys.argv[3:])))"])+' "$@"\n')
    launcher.chmod(0o700)
    env["PATH"]=str(bin_dir)+":"+env["PATH"]
    for role in ["reviewer","developer","architect","analyst","qa","orchestrator"]:
        name="stackato-"+role
        src=Path.home()/".hermes/profiles"/name
        target=profiles/name
        target.mkdir(parents=True)
        shutil.copy(src/"config.yaml",target)
        shutil.copy(src/"SOUL.md",target)
        shutil.copytree(src/"skills",target/"skills")
        shutil.copytree(src/"plugins",target/"plugins")
        cfg=target/"plugins/stackato-guard/runtime.json"
        settings=json.loads(cfg.read_text())
        settings.update(home=str(home),path=env["PATH"],tasks=str(home/".local/share/stackato/tasks"),boards=str(boards))
        cfg.write_text(json.dumps(settings))

    def cli(*args):
        return subprocess.check_output(["node",str(CLI),*args],env=env,text=True).strip()

    def worker(card,role,code,project="hermes-style"):
        board="stackato-"+project
        name="stackato-"+role
        proc=dict(env,HERMES_HOME=str(profiles/name),HERMES_PROFILE=name,HERMES_KANBAN_BOARD=board,
                  HERMES_KANBAN_DB=str(boards/board/"kanban.db"),HERMES_KANBAN_TASK=card)
        subprocess.run(RUNTIME,input=WORKER+code,text=True,env=proc,check=True,cwd=home)

    def git(*args):
        return subprocess.check_output(["git",*args],env=env,text=True,cwd=home).strip()
    # Real branches and pushes are confined to disposable repositories.
    remote=home/"origin.git"
    repo=home/"checkout"
    git("clone","-q","--bare","--no-local",SOURCE.parent/"hermes-style",remote)
    git("clone","-q",remote,repo)
    git("-C",repo,"config","user.name","Stackato Test")
    git("-C",repo,"config","user.email","test@example.org")
    initial=git("-C",repo,"rev-parse","HEAD")
    for project in ["hermes-style","other"]:
        cli("register",project,str(repo))
        assert (boards/("stackato-"+project)).is_dir()
        cli("onboard-project",project,"--local")
        item=json.loads(cli("memory","list",project))[0]
        cli("memory","approve",project,item["id"])
    outside=re.search(r"Card: (\w+)",cli("investigate","other","inspect","--hold"))[1]
    other=cli("path","other",outside)
    route=re.search(r"Card: (\w+)",cli("ask","hermes-style","inspect the package","--hold"))[1]
    worker(route,"orchestrator","""
assert 'error' in call(operation='route',role='developer')
assert 'error' in call(operation='workspace',command='pwd')
child=ok(operation='route',role='architect')['card']
assert child==ok(operation='route',role='architect')['card']
ok('kanban_complete',summary='Routed to architecture for inspection.')
""")
    onboarding=re.search(r"Card: (\w+)",cli("onboard-project","hermes-style","--hold"))[1]
    worker(onboarding,"architect","""
assert ok(operation="context")["discovery"]
ok(operation="propose",source="README.md",note="Use the policy examples for onboarding.")
ok("kanban_complete",summary="Onboarding sources inspected.")
""")
    flow=cli("fix-bug","hermes-style","Check policy behavior","--hold","--push","--branch","codex/test-policy")
    cards=re.findall(r"Card: (\w+)",flow)
    assert len(cards)==4,flow
    first=cards[0]
    worker(first,"analyst",f"""
ctx=ok(operation='context')
assert len(ctx['knowledge'])==1 and ctx['knowledge'][0]['project']=='hermes-style'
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
    cli("resume-task","hermes-style",first,"--no-dispatch")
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
assert ctx['shell']=='host' and ctx['autoPush'] and ctx['branch']=='codex/test-policy'
result=ok(operation='workspace',command='echo example > new-file && git add new-file && git commit -m example')
assert result['status']==0,result
assert 'error' in call('kanban_complete',summary='Self approval')
assert 'error' in call('kanban_request_review',reviewer='stackato-reviewer',summary='No checks')
out=ok(operation='check',check='policy')
assert out['receipt']['outcome']=='passed',out
ok('kanban_request_review',reviewer='stackato-reviewer',summary='Added example and ran the policy tests.')
""")
    assert "codex/test-policy" not in git("-C",remote,"branch","--list")
    assert "new-file" in cli("diff","hermes-style",cards[-1])
    worker(cards[-1],"reviewer","""
evidence=dict(business='Synthetic example',documentation='No changed promises',implementation='New example file',consumers='No readers',verdict='approve')
assert 'error' in call('kanban_complete',summary='Stale results',metadata=evidence)
assert ok(operation='workspace',command='touch forbidden')['status']!=0
assert 'new-file' in ok(operation='workspace',command='git diff --name-only HEAD^ --')['output']
out=ok(operation='check',check='policy')
assert out['receipt']['outcome']=='passed',out
ok('kanban_complete',summary='Independent checks passed for the example.',metadata=evidence)
""")
    assert json.loads(cli("evidence","hermes-style",cards[-1]))["approval"]["role"]=="reviewer"
    workspace=Path(cli("path","hermes-style",cards[-1]))
    report=json.loads(cli("evidence","hermes-style",cards[-1]))
    assert report.get("delivery",{}).get("status")=="pushed",report
    assert git("-C",remote,"rev-parse","codex/test-policy")==report["approval"]["commit"]
    assert git("-C",repo,"rev-parse","HEAD")==initial and not (repo/"new-file").exists()
    assert "Push: pushed" in cli("status","hermes-style",cards[-1])
    assert "Pushed" in cli("push","hermes-style",cards[-1])
    (workspace/"changed").write_text("untracked")
    evidence=json.loads(cli("evidence","hermes-style",cards[-1]))
    assert not evidence["approval"] and not evidence["results"]
    refused=subprocess.run(["node",str(CLI),"push","hermes-style",cards[-1]],env=env,capture_output=True,text=True)
    assert refused.returncode and "approval" in refused.stderr
    isolated=re.search(r"Card: (\w+)",cli("build","hermes-style","Local only","--hold","--snapshot"))[1]
    worker(isolated,"developer","""
assert ok(operation='context')['shell']=='sandbox'
assert ok(operation='workspace',command='test -z "$(git remote)" && touch example && test "$HOME" = /tmp/home')['status']==0
ok("kanban_block",reason="End of snapshot check",kind="needs_input")
""")
    inplace=re.search(r"Card: (\w+)",cli("build","hermes-style","Edit locally","--hold","--in-place"))[1]
    assert Path(cli("path","hermes-style",inplace))==repo
    worker(inplace,"developer","""
assert ok(operation='context')['mode']=='in-place'
assert ok(operation='workspace',command='echo edited > local-file')['status']==0
ok("kanban_block",reason="End of sandbox exercise",kind="needs_input")
""")
    assert (repo/"local-file").read_text()=="edited\n"
    projects=json.loads((SOURCE/"projects/catalog.json").read_text())
    for project,entry in projects.items():
        if project!="hermes-style":
            cli("register",project,str(SOURCE.parent/entry["directory"]))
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
