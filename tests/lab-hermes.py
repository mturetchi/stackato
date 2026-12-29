"""Run the installed Hermes agent against a loopback fixture without using its credential pool."""
import io
import json
import runpy
import socket
import sys
from contextlib import redirect_stdout
from unittest.mock import patch

connect = socket.socket.connect


def local(self, address):
    if isinstance(address, tuple) and address[0] not in ("127.0.0.1", "::1"):
        raise OSError("Offline engine test")
    return connect(self, address)


socket.socket.connect = local
from agent import account_usage
from hermes_constants import get_default_hermes_root, get_hermes_home
from pathlib import Path
import os

data = json.load(sys.stdin)
entry = runpy.run_path(sys.argv[1])
isolated = Path.home() / ".hermes"
profile = Path(os.environ["STACKATO_AUTH_HOME"])
assert profile.parent.parent == Path.home().parents[3] / ".hermes"
assert profile != isolated
assert get_hermes_home() == isolated


def credentials(*args):
    assert get_hermes_home() == profile
    assert get_default_hermes_root() == profile.parent.parent
    return "fixture", data["url"], None


with patch.object(account_usage, "_resolve_codex_usage_credentials", side_effect=credentials), redirect_stdout(sys.stderr):
    sys.stdin = io.StringIO(json.dumps(dict(action="review", packet=data["packet"])))
    entry["run"]()
    assert get_hermes_home() == isolated
    assert get_default_hermes_root() == isolated
