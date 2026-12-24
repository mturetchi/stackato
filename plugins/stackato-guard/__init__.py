"""Stackato's profile-local Hermes adapter. No identity fields come from tool arguments."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import threading
import sqlite3
import subprocess
import time

CONFIG = json.loads(Path(__file__).with_name("runtime.json").read_text())
TRANSITIONS = {"kanban_complete", "kanban_block", "kanban_request_review", "kanban_request_changes"}
ALLOWED = TRANSITIONS | {"kanban_show", "kanban_comment", "kanban_heartbeat"}
OPERATIONS = ["context", "workspace", "check", "checkpoint", "propose", "route", "progress", "escalate", "probe", "assess"]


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
            if kind != "after" and (row[0] != "running" or row[1] != CONFIG["profile"] or
                                    row[3] != run or row[4] != lock or (row[5] or 0) <= time.time()):
                raise ValueError("Expired or mismatched Kanban claim.")
            if kind == "after" and not conn.execute(
                "SELECT 1 FROM task_runs WHERE task_id=? AND id=? AND ended_at IS NOT NULL AND profile=? AND claim_lock=?",
                (card, run, CONFIG["profile"], lock)).fetchone():
                raise ValueError("Transition has not landed.")
        finally:
            conn.close()
        request = dict(kind=kind, name=name, args=args, id=project, root=str(root),
                       actor=dict(card=card, run=run, role=CONFIG["role"]), rg=CONFIG["rg"])
        # Pass agent sockets and desktop session paths for normal Git authentication.
        host_env = {k: env[k] for k in ("SSH_AUTH_SOCK", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
                                       "DISPLAY", "WAYLAND_DISPLAY", "LANG") if k in env}
        result = subprocess.run([CONFIG["node"], CONFIG["worker"]], input=json.dumps(request),
                                text=True, capture_output=True, timeout=335 if name == "check" else 155, cwd=CONFIG["tasks"],
                                env={**host_env, "HOME": CONFIG["home"], "PATH": CONFIG["path"]})
        if result.returncode:
            raise ValueError(result.stderr.strip()[:900] or "Worker refused this operation.")
        return result.stdout.strip()


def handle(args, **_):
    try:
        name = args.get("operation")
        if name == "probe":
            return json.dumps({"agent": CONFIG["role"], "ok": True})
        if name not in OPERATIONS:
            raise ValueError("Unknown operation.")
        return _invoke("operation", name, args)
    except Exception as exc:
        return json.dumps({"error": str(exc)})



# Only Hermes supplies the original message. A session cannot reuse another
# session's request, or supply its own text, project, branch or push flag.
_turns = {}
_turn_lock = threading.Lock()


def remember(session_id="", turn_id="", user_message="", platform="", parent_session_id="", **_):
    if (not session_id or not turn_id or parent_session_id or platform not in ("cli", "local", "desktop")
            or not isinstance(user_message, str) or not user_message.strip()):
        return
    with _turn_lock:
        if len(_turns) >= 64:
            _turns.pop(next(iter(_turns)))
        if _turns.get(session_id, {}).get("id") != turn_id:
            _turns[session_id] = dict(id=turn_id, platform=platform, message=user_message, key=secrets.token_hex(16),
                                      lock=threading.Lock(), expires=time.monotonic()+1800)


def ui_scope(session_id, turn, operation):
    # The server owns the session binding and explicit confirmation. The agent
    # can request intake, but cannot start a worktree or approve a delivery.
    database = Path(CONFIG["tasks"]).parent / "ui" / "workspace.db"
    if not database.is_file():
        if turn["platform"] == "desktop":
            raise ValueError("Open a project in Stackato first.")
        return None
    from contextlib import closing
    with closing(sqlite3.connect(database.as_uri()+"?mode=rw", uri=True)) as db:
        project = db.execute("SELECT project FROM conversations WHERE session=?", (session_id,)).fetchone()
        if not project:
            if turn["platform"] == "desktop":
                raise ValueError("Unregistered desktop session.")
            return None
        row = db.execute("SELECT id,mode,stage,plan FROM requests WHERE conversation="
                         "(SELECT id FROM conversations WHERE session=?) AND wire=? AND active=1",
                         (session_id, turn["message"])).fetchone()
        if not row:
            raise ValueError("No matching active UI request.")
        if operation == "start":
            if row[1] == "chat":
                raise ValueError("Chat only. No task requested.")
            db.execute("UPDATE requests SET requested=1 WHERE id=? AND active=1", (row[0],))
            db.commit()
            return {"project": project[0], "status": row[2], "request": row[0],
                    "notice": "Stackato handles confirmation and scheduling. Check the activity panel for live status."}
        if operation == "projects":
            return {"count": 1, "projects": [project[0]]}
        if not turn["message"].startswith(project[0]+": "):
            raise ValueError("Project binding mismatch.")
        if operation == "preview":
            # The authenticated turn includes untrusted review evidence. Only
            # the server's plan was classified from the original instruction.
            plan = json.loads(row[3])
            if plan.get("fix"):
                fix = plan["fix"]
                return {"project": project[0], "request": row[0], "status": row[2],
                        "suggested": plan["suggested"], "allowed": plan["allowed"],
                        "write": plan["write"], "push": plan["push"],
                        "pr": fix["target"]["prId"], "head": fix["head"], "findings": fix["count"],
                        "notice": "The implementation request is already registered. The user must click "
                                  "Confirm implementation in Stackato. No resubmission or settings change is needed."}
        return None


def orchestrate(args, session_id="", **_):
    try:
        if args.get("operation") == "probe":
            return json.dumps({"agent": CONFIG["role"], "ok": True})
        turn = _turns.get(session_id)
        if (not turn or args.get("_turn") != turn["key"] or time.monotonic() > turn["expires"]
                or os.getenv("HERMES_KANBAN_TASK") or CONFIG["role"] != "orchestrator"):
            raise ValueError("A current local Orchestrator conversation is required.")
        with turn["lock"]:
            operation = args["operation"]
            if operation == "start" and "receipt" in turn:
                return turn["receipt"]
            scoped = ui_scope(session_id, turn, operation)
            if scoped is not None:
                return json.dumps(scoped)
            data = dict(operation=operation, message=turn["message"], hold=args.get("hold") is True,
                        card=args.get("card"))
            result = subprocess.run([CONFIG["node"], Path(CONFIG["worker"]).with_name("intake.mjs")],
                                    input=json.dumps(data), capture_output=True, text=True, timeout=180,
                                    cwd=CONFIG["tasks"], env={"HOME": CONFIG["home"], "PATH": CONFIG["path"]})
            if result.returncode:
                raise ValueError(result.stderr.strip()[:600])
            if operation == "start":
                turn["receipt"] = result.stdout
            return result.stdout
    except Exception as exc:
        return json.dumps({"error": str(exc)})


def before(tool_name="", args=None, session_id="", turn_id="", **_):
    try:
        if tool_name == "stackato_orchestrate" and args == {"operation": "probe"}:
            return
        if tool_name == "stackato_orchestrate":
            turn = _turns.get(session_id)
            if not turn or turn["id"] != turn_id or set(args or {}) - {"operation", "card", "hold"}:
                raise ValueError("Use the original local conversation turn.")
            return {"action": "modify", "args": {"_turn": turn["key"]}}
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
    properties = {key: {"type": "string"} for key in ["command", "check", "note", "source", "role", "workflow"]}
    properties["operation"] = {"type": "string", "enum": OPERATIONS}
    properties["assessment"] = {"type": "object", "additionalProperties": True,
                                "description": "Pilot evidence and findings in the format from context.quality.instructions."}
    schema = {"name": "stackato_task",
              "description": "Start with context. workspace uses the assigned checkout. Check context for host or sandbox access. check runs a named trusted check. "
                             "checkpoint saves a note. propose needs note and tracked source path. route takes a permitted workflow (legacy ask takes role). progress reads the assignment.",
              "parameters": {"type": "object", "properties": properties,
                             "required": ["operation"], "additionalProperties": False}}
    if CONFIG["role"] == "orchestrator" and not os.getenv("HERMES_KANBAN_TASK"):
        ctx.register_hook("pre_llm_call", remember)
        schema = {"name": "stackato_orchestrate",
                  "description": "Coordinate the current user request. Preview shows project knowledge and intent. "
                                 "Start queues one intake. Use hold only to pause it. Status requires a card ID.",
                  "parameters": {"type": "object", "additionalProperties": False,
                                 "properties": {"_turn": {"type": "string", "description": "Internal. Always omit."},
                                                "operation": {"type": "string", "enum": ["projects", "preview", "start", "status", "probe"]},
                                                "card": {"type": "string"}, "hold": {"type": "boolean"}},
                                 "required": ["operation"]}}
        ctx.register_tool(name="stackato_orchestrate", toolset="stackato", schema=schema, handler=orchestrate)
    else:
        ctx.register_tool(name="stackato_task", toolset="stackato", schema=schema, handler=handle)
    ctx.register_hook("pre_tool_call", before)
    ctx.register_hook("post_tool_call", after)
