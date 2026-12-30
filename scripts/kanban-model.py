"""Use Hermes' public card controls while a card is blocked, dependent or still claimed."""
from pathlib import Path
import json
import sys
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing, write_txn

data = json.load(sys.stdin)
task_id = data["card"]
db = Path.home()/".hermes"/"kanban"/"boards"/data["board"]/"kanban.db"
with connect_closing(db) as conn:
    task = kb.get_task(conn,task_id)
    if not task or task.workspace_path != data["workspace"] or task.created_by != "stackato":
        raise ValueError("Assignment changed")
    if data.get("run") and (task.current_run_id != data["run"] or task.status != "running"):
        raise ValueError("Claim changed")
    # On a review claim Hermes also asks for sdlc-review. A BMAD-only profile
    # must have its own entry point in the preload list before dispatch.
    if data.get("resumeSkill"):
        with write_txn(conn):
            if conn.execute("""UPDATE tasks SET skills=? WHERE id=? AND status='blocked' AND assignee=?
                               AND workspace_path=? AND current_run_id IS NULL AND claim_lock IS NULL""",
                            (json.dumps([data["resumeSkill"]]), task_id, data["resumeSkill"],
                             data["workspace"])).rowcount != 1:
                raise ValueError("Blocked assignment changed")
        sys.exit(0)
    model, provider, effort = data["model"], data["provider"], data["effort"]
    kb.normalize_reasoning_effort(effort)
    previous = data.get("previous")
    if previous and any(current and current != previous[k] for k, current in (
            ("model",task.model_override), ("provider",task.provider_override), ("effort",task.reasoning_effort))):
        raise ValueError("Card has an external override. Reconcile it before handoff.")
    try:
        if not kb.set_model_override(conn,task_id,model,provider):
            raise ValueError("Missing card")
        if not kb.set_reasoning_effort(conn,task_id,effort):
            raise ValueError("Missing card")
        if data.get("nextSkill") and data.get("run"):
            with write_txn(conn):
                if conn.execute("""UPDATE tasks SET skills=? WHERE id=? AND current_run_id=? AND status='running'""",
                                (json.dumps([data["nextSkill"]]), task_id, data["run"])).rowcount != 1:
                    raise ValueError("Claim changed before skill handoff")
    except Exception:
        kb.set_reasoning_effort(conn,task_id,task.reasoning_effort)
        kb.set_model_override(conn,task_id,task.model_override,task.provider_override)
        raise
