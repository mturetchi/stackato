"""Use Hermes' public card controls while a card is blocked, dependent or still claimed."""
from pathlib import Path
import json
import sys
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing

data = json.load(sys.stdin)
task_id = data["card"]
db = Path.home()/".hermes"/"kanban"/"boards"/data["board"]/"kanban.db"
with connect_closing(db) as conn:
    task = kb.get_task(conn,task_id)
    if not task or task.workspace_path != data["workspace"] or task.created_by != "stackato":
        raise ValueError("Assignment changed")
    if data.get("run") and (task.current_run_id != data["run"] or task.status != "running"):
        raise ValueError("Claim changed")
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
    except Exception:
        kb.set_model_override(conn,task_id,task.model_override,task.provider_override)
        raise
