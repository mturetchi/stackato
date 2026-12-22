"""Stackato's profile-local Hermes adapter. No identity fields come from tool arguments."""
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time

CONFIG = json.loads(Path(__file__).with_name("runtime.json").read_text())
TRANSITIONS = {"kanban_complete", "kanban_block", "kanban_request_review", "kanban_request_changes"}
ALLOWED = TRANSITIONS | {"kanban_show", "kanban_comment", "kanban_heartbeat"}
OPERATIONS = ["context", "workspace", "check", "checkpoint", "propose", "route"]


def _invoke(kind, name, args):
    env = os.environ
    board = env.get("HERMES_KANBAN_BOARD", "")
    card = env.get("HERMES_KANBAN_TASK", "")
    run = int(env.get("HERMES_KANBAN_RUN_ID") or 0)
    lock = env.get("HERMES_KANBAN_CLAIM_LOCK")
    if not (re.fullmatch(r"stackato-[a-z][a-z0-9-]{0,38}", board) and
            re.fullmatch(r"t_[a-zA-Z0-9_-]+", card) and run and lock):
        raise ValueError("A live Stackato Kanban claim is required.")
    if any(k in args for k in ("assignment", "workspace", "project", "root", "actor")):
        raise ValueError("The host assigns the project and workspace.")
    project = board[len("stackato-"):]
    db = Path(CONFIG["boards"]) / board / "kanban.db"
    root = Path(env.get("HERMES_KANBAN_WORKSPACE", ""))
    if (str(db) != env.get("HERMES_KANBAN_DB") or db.resolve() != db or
            root.name != "repo" or root.resolve() != root or
            root.parent.parent != Path(CONFIG["tasks"]) / project or
            not re.fullmatch(r"run-[a-zA-Z0-9-]+", root.parent.name)):
        raise ValueError("Board or workspace mismatch.")
    if kind != "operation" and (args.get("board") not in (None, board) or
                                args.get("task_id") not in (None, card) or args.get("artifacts") or
                                (args.get("metadata") or {}).get("artifacts")):
        raise ValueError("Only this card is authorized. No attachments.")
    with (root.parent / "worker.lock").open("a") as mutex:
        fcntl.flock(mutex, fcntl.LOCK_EX)
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT status,assignee,workspace_path,current_run_id,claim_lock,claim_expires "
                               "FROM tasks WHERE id=?", (card,)).fetchone()
            if not row or row[2] != str(root):
                raise ValueError("Unknown workspace.")
            if kind != "after" and (row[0] != "running" or row[1] != "stackato-" + CONFIG["role"] or
                                    row[3] != run or row[4] != lock or (row[5] or 0) <= time.time()):
                raise ValueError("Expired or mismatched Kanban claim.")
            if kind == "after" and not conn.execute(
                "SELECT 1 FROM task_runs WHERE task_id=? AND id=? AND ended_at IS NOT NULL AND profile=? AND claim_lock=?",
                (card, run, "stackato-" + CONFIG["role"], lock)).fetchone():
                raise ValueError("Transition has not landed.")
        finally:
            conn.close()
        request = dict(kind=kind, name=name, args=args, id=project, root=str(root),
                       actor=dict(card=card, run=run, role=CONFIG["role"]), rg=CONFIG["rg"])
        # Pass agent sockets and desktop session paths for normal Git authentication.
        host_env = {k: env[k] for k in ("SSH_AUTH_SOCK", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
                                       "DISPLAY", "WAYLAND_DISPLAY", "LANG") if k in env}
        result = subprocess.run([CONFIG["node"], CONFIG["worker"]], input=json.dumps(request),
                                text=True, capture_output=True, timeout=155, cwd=CONFIG["tasks"],
                                env={**host_env, "HOME": CONFIG["home"], "PATH": CONFIG["path"]})
        if result.returncode:
            raise ValueError(result.stderr.strip()[:900] or "Worker refused this operation.")
        return result.stdout.strip()


def handle(args, **_):
    try:
        name = args.get("operation")
        if name not in OPERATIONS:
            raise ValueError("Unknown operation.")
        return _invoke("operation", name, args)
    except Exception as exc:
        return json.dumps({"error": str(exc)})


def before(tool_name="", args=None, **_):
    try:
        if tool_name in {"stackato_task", "todo_list", "skill_view", "skills_list"}:
            return
        if tool_name not in ALLOWED:
            raise ValueError("Outside the Stackato worker tool allowlist.")
        _invoke("before", tool_name, args or {})
    except Exception as exc:
        return {"action": "block", "message": str(exc)}


def after(tool_name="", args=None, result=None, **_):
    if tool_name in TRANSITIONS:
        data = json.loads(result) if isinstance(result, str) else result
        if (isinstance(data, dict) and data.get("ok") and data.get("task_id") == os.environ.get("HERMES_KANBAN_TASK")
                and str(data.get("run_id")) == os.environ.get("HERMES_KANBAN_RUN_ID")):
            _invoke("after", tool_name, args or {})


def register(ctx):
    properties = {key: {"type": "string"} for key in ["command", "check", "note", "source", "role"]}
    properties["operation"] = {"type": "string", "enum": OPERATIONS}
    schema = {"name": "stackato_task",
              "description": "Start with context. workspace uses the assigned checkout. Check context for host or sandbox access. check runs a named trusted check. "
                             "checkpoint saves a note. propose needs note and tracked source path. route takes a read-only role.",
              "parameters": {"type": "object", "properties": properties,
                             "required": ["operation"], "additionalProperties": False}}
    ctx.register_tool(name="stackato_task", toolset="stackato", schema=schema, handler=handle)
    ctx.register_hook("pre_tool_call", before)
    ctx.register_hook("post_tool_call", after)
