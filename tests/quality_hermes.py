"""Exercise real Hermes claims in the disposable integration home."""
import json
import re


def pilot(src, repo, cli, worker):
    # Use this disposable checkout's known offline check for the synthetic task.
    config = src / "projects/checks.json"
    checks = json.loads(config.read_text())
    checks["demo-echo"] = checks["demo-foxtrot"]
    config.write_text(json.dumps(checks))
    cli("register", "demo-echo", str(repo))
    flow = cli("fix-bug", "demo-echo", "Repair the policy example", "--hold")
    steps = re.findall(r"Card: (\w+) (\w+)", flow)
    assert [role for _, role in steps] == ["analyst", "architect", "qa", "reviewer", "developer"], flow
    for card, role in steps[:2]:
        worker(card, role, "ok('kanban_complete',summary='Identified constraints and scope.')", "demo-echo")
    worker(steps[2][0], "qa", """
assert ok(operation='context')['quality']['phase']=='design'
assert 'error' in call('kanban_complete',summary='Missing contract')
ok('kanban_complete',summary='QA test design',metadata={'criteria':[dict(rule='The example is present',source='README.md',probe='Check the file')]})
""", "demo-echo")
    worker(steps[3][0], "reviewer", """
assert not ok(operation='context')['quality']['locked']
assert 'error' in call('kanban_complete',summary='No consent')
ok('kanban_complete',summary='Reviewed coverage',metadata=dict(acceptContract=True,rationale='The check detects a missing example.'))
""","demo-echo")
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
""","demo-echo")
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
""","demo-echo")
        if not i:
            worker(card,"reviewer",setup+"""
report['findings']=[dict(title='Second line missing',criterion='AC2',location='example:1',origin='regression',severity='high',proof='Only one line present.',blocker=True)]
assert ok(operation='assess',assessment=report)['next']=='developer'
ok('kanban_request_review',reviewer='stackato-developer',summary='F1 needs another example.')
""","demo-echo")
        else:
            worker(card,"reviewer",setup+"""
assert q['comparison']['incremental'] and q['comparison']['files']==['example']
assert q['requiredFindings']==['F1']
assert ok(operation='assess',assessment=report)['next']=='approve'
ok('kanban_complete',summary='Two examples verified.',metadata=dict(verdict='approve',business='Complies',documentation='Matches',implementation='Two examples',consumers='No clients'))
""","demo-echo")
    report=json.loads(cli("evidence","demo-echo",card))
    assert report["approval"]["role"]=="reviewer"
    assert report['quality']['findings'][0]['status']=='fixed'
    assert report['corrections']==1
    print('Native pilot contract, QA, incremental correction and fresh review passed.',flush=True)
