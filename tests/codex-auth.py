"""Use the installed credential pool in an isolated home. No network or live tokens."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

command = json.loads(subprocess.check_output(["hermes","--print-runtime-command"]))
bootstrap = command.pop().split("runpy.run_module(")[0]
adapter = Path(__file__).resolve().parents[1]/"packages/hermes-client/bridge.py"
paths=json.loads(subprocess.check_output([*command,bootstrap+"import json; print(json.dumps(sys.path))"]))
bootstrap="import os,sys,runpy; sys.path[:]="+repr(paths)+"; "
script = bootstrap + """
from pathlib import Path
import json
from hermes_cli import auth, auth_codex as oauth, codex_models
from agent import account_usage
from types import SimpleNamespace
from unittest.mock import patch
scope = runpy.run_path(sys.argv[1])
rows=[]
scope['codex_login'].__globals__['send']=lambda kind,**data:rows.append(dict(kind=kind,**data))
if os.environ['STEP']=='login':
    assert Path(os.environ['HERMES_HOME'])==Path.home()/'.hermes'
    with patch.object(oauth,'_codex_request_device_code',return_value=dict(device_auth_id='private',user_code='example',interval=4)), \\
         patch.object(oauth,'_codex_poll_authorization_code',return_value={}), \\
         patch.object(oauth,'_codex_exchange_authorization_code',return_value=dict(access_token='synthetic-grant',refresh_token='synthetic-refresh')):
        scope['codex_login']()
    assert rows[0]['code']=='example' and rows[1]['authenticated']
    assert len(auth.read_credential_pool('openai-codex'))==1
else:
    assert auth.read_credential_pool('openai-codex')[0]['access_token']=='synthetic-grant'
    with patch.object(account_usage,'_resolve_codex_usage_credentials',return_value=('synthetic-grant','',None)), \\
         patch.object(codex_models,'_fetch_models_from_api',return_value=['gpt-6.3-astra']) as live, \\
         patch.object(account_usage,'_fetch_codex_account_usage_read_only',return_value=None) as usage:
        scope['codex_status']()
        assert rows[-1]['inherited'] and rows[-1]['status']=='authenticated'
        live.return_value=[]
        scope['codex_status']()
        assert rows[-1]['status']=='unverified'
        window=SimpleNamespace(label='Week',used_percent=100,scope='account',reset_at=None)
        usage.return_value=SimpleNamespace(unavailable_reason=None,plan='fixture',windows=[window])
        scope['codex_status']()
        assert rows[-1]['status']=='rate-limited'
assert 'synthetic-grant' not in json.dumps(rows) and 'synthetic-refresh' not in json.dumps(rows)
"""
with tempfile.TemporaryDirectory() as folder:
    home=Path(folder)
    root=home/".hermes"
    for profile in ["default","default"]+list(json.loads((adapter.parents[2]/"bmad/hosts.json").read_text()).values()):
        target=root if profile=="default" else root/"profiles"/profile
        target.mkdir(parents=True,exist_ok=True)
        env=dict(HOME=folder,HERMES_HOME=str(target),PATH=os.environ["PATH"],HERMES_PROFILE=profile,
                 STEP="login" if target==root else "verify")
        subprocess.run([*command,script,str(adapter)],env=env,cwd=home,check=True)
    assert not (home/".codex/auth.json").exists()
print("Device flow, replacement, eight inherited profiles, quota and catalog checks passed.")
