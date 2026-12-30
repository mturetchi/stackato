"""Resume blocked Developer or Reviewer work on the same card with operator consent."""
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
import subprocess
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing, write_txn


def replace(path, content):
    with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    os.replace(tmp.name, path)


def merge_handoff(conn, data, info, state, task, latest):
    card, run = data["card"], data["run"]
    repair = data.get("qaTransfer")
    if repair:
        saved = Path(info["workspace"]).parent / "state.json"
        current = hashlib.sha256(saved.read_bytes()).hexdigest()
        proof = repair["fixComparison"]
        decision = repair["quality"]["history"][-1]
        if (not info["pilot"].get("fromReview") or not info["pilot"].get("deep")
                or info["remediation"].get("merge") or info["workflow"] != "fix-bug"
                or current != data["stateHash"] or proof["run"] != run or proof["card"] != card
                or proof["fingerprint"] != state["fingerprint"] or decision["next"] != "qa"
                or decision["role"] != "developer" or decision["commit"] != data["commit"]
                or decision["comparison"] != proof["digest"] or data["selection"]["role"] != "qa"):
            raise ValueError("PR correction assessment changed")
    if (not task or task.created_by != "stackato" or task.workspace_path != data["workspace"]
            or task.assignee != "bmad-agent-dev" or task.status != "blocked"
            or task.current_run_id or task.claim_lock or not latest or latest["id"] != run
            or latest["profile"] != task.assignee or latest["outcome"] != "blocked"
            or info["workspace"] != task.workspace_path or info["cards"][card] != "developer"
            or not info["write"] or bool(info.get("push")) != data["push"]
            or not (repair or info["remediation"].get("merge")) or not info["remediation"].get("sameBranch")
            or state["fingerprint"] != data["fingerprint"] or state["lastRun"] != run
            or state.get("restricted") or state.get("approval") or state.get("delivery")
            or kb._landing_status_after_parents(conn, card) != "ready"):
        raise ValueError("Stale merge review")
    stop = conn.execute("""SELECT json_extract(payload,'$.stackato_stop') FROM task_events
                           WHERE task_id=? AND kind='blocked' ORDER BY id DESC LIMIT 1""", (card,)).fetchone()
    if stop and stop[0]:
        raise ValueError("Stopped by operator")
    previous = info["models"][card]
    if any(current and current != previous[key] for key, current in (
            ("model", task.model_override), ("provider", task.provider_override),
            ("effort", task.reasoning_effort))):
        raise ValueError("External override")

    def git(*args):
        return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", *args],
                                       cwd=info["workspace"], text=True, timeout=10).strip()
    if git("rev-parse", "HEAD") != data["commit"] or git("status", "--porcelain"):
        raise ValueError("Candidate changed")
    evidence = Path(info["workspace"]).parent / "merge-evidence.json"
    if hashlib.sha256(evidence.read_bytes()).hexdigest() != data["evidenceHash"]:
        raise ValueError("Comparison changed")
    selection = data["selection"]
    model, provider = kb._validate_model_override(selection["model"], selection["provider"])
    effort = kb.normalize_reasoning_effort(selection["effort"])
    reviewer = "bmad-tea" if repair else "bmad-code-review"
    conn.execute("""UPDATE tasks SET status='review', assignee=?, skills=?, model_override=?,
                    provider_override=?, reasoning_effort=?, scheduled_until=NULL,
                    consecutive_failures=0, last_failure_error=NULL WHERE id=?""",
                 (reviewer, json.dumps([reviewer]), model, provider, effort, card))
    summary = (f"Review existing merge {data['commit']} against both parents. No Developer round or push. "
               "Call stackato_task context, inspect the conflict resolution and use check on each mandatory "
               "suite for the independent comparison. Known failures and skips match both parents. "
               "If technically sound, complete with metadata.verdict approve and business, documentation, "
               "implementation and consumers evidence. Block new failures or gaps. Only the user can publish.")
    if repair:
        summary = (f"Independently verify PR corrections at {data['commit']} against the original PR. "
                   "Read stackato_task context and quality.instructions. Run adversarial probes with note "
                   "qa-test and inspect each registered suite via check. Known cases match the original PR. "
                   "Reassess every open ID and submit assess. Follow the returned handoff. No push.")
        state.update(quality=repair["quality"], fixComparison=proof, handoff=repair["handoff"])
        state.pop("deferredAssessment", None)
    else:
        state["handoff"] = dict(card=card, run=run, fingerprint=data["fingerprint"], merge=True)
    kb.add_comment(conn, card, "stackato", summary)
    kb._append_event(conn, card, "unblocked", {"status": "review", "resume_status": "review",
                                              "blocked_run": run})
    kb._append_event(conn, card, "review_requested", {"implementer": task.assignee,
                     "reviewer": reviewer, "summary": summary}, run_id=run)
    state.pop("pending", None)
    info["push"] = False
    info["models"][card] = selection
    info["modelHistory"].append(dict(**selection, card=card, at=datetime.now(timezone.utc).isoformat()))


def authorize(conn, data, info, state):
    card, run = data["card"], data["run"]
    task = kb.get_task(conn, card)
    latest = conn.execute(
        "SELECT id, profile, outcome, summary FROM task_runs WHERE task_id=? ORDER BY id DESC LIMIT 1",
        (card,),
    ).fetchone()
    if data.get("mergeReview"):
        return merge_handoff(conn, data, info, state, task, latest)
    handoff = state.get("handoff") or {}
    if (not task or task.created_by != "stackato" or task.workspace_path != data["workspace"]
            or task.assignee not in (("bmad-code-review", "bmad-tea") if info.get("pilot") else ("bmad-code-review",))
            or task.status not in ("blocked", "triage")
            or task.current_run_id or task.claim_lock or not latest or latest["id"] != run
            or latest["profile"] not in (task.assignee, {"bmad-code-review": "stackato-reviewer",
                                                        "bmad-tea": "stackato-qa"}.get(task.assignee))
            or latest["outcome"] != "blocked"
            or info["workspace"] != task.workspace_path or info["cards"][card] != "developer"
            or not info["write"] or bool(info.get("push")) != data["push"]
            or handoff.get("card") != card or handoff["fingerprint"] != data["fingerprint"]
            or state["fingerprint"] != data["fingerprint"] or state["lastRun"] != run
            or state["corrections"] != data["corrections"] or state.get("restricted")
            or state.get("approval") or state.get("delivery")):
        raise ValueError("Stale review")
    if info.get("pilot"):
        last = state["quality"]["history"][-1]
        if last["next"] != "block" or last["run"] != run:
            raise ValueError("Missing pilot escalation")
        state["quality"]["next"] = "developer"
    # Hermes sends repeated requests for input to triage. Only the operator
    # can continue this review. Preserve the recurrence counter and history.
    if task.status == "triage" and not conn.execute(
        """SELECT 1 FROM task_events WHERE task_id=? AND run_id=?
           AND kind='block_loop_detected' AND json_valid(payload)
           AND json_extract(payload,'$.kind')='needs_input'
           AND json_extract(payload,'$.source_status')='review'""", (card, run)
    ).fetchone():
        raise ValueError("Unrelated triage")
    previous = info["models"][card]
    if any(current and current != previous[key] for key, current in (
            ("model", task.model_override), ("provider", task.provider_override),
            ("effort", task.reasoning_effort))):
        raise ValueError("External override")
    local = state.get("localReview") or {}
    if data.get("reviewCommit") or local.get("blockedRun") == run:
        commit = data.get("reviewCommit")
        if (not commit or local.get("commit") != commit or local.get("blockedRun") != run
                or local.get("card") != card or local.get("fingerprint") != state["fingerprint"]
                or handoff.get("role") != "local" or handoff.get("run") != "local-" + commit
                or info.get("push") or info.get("pilot") or info["mode"] != "worktree"
                or task.assignee != "bmad-code-review" or data.get("recovery")
                or kb._landing_status_after_parents(conn, card) != "ready"):
            raise ValueError("Invalid local review handoff")
        def git(*args):
            return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", *args],
                                           cwd=info["workspace"], text=True, timeout=10).strip()
        if git("rev-parse", "HEAD") != commit or git("status", "--porcelain"):
            raise ValueError("Candidate changed")
        conn.execute("""UPDATE tasks SET status='review', skills='["bmad-code-review"]', scheduled_until=NULL,
                        consecutive_failures=0, last_failure_error=NULL WHERE id=?""", (card,))
        kb.add_comment(conn, card, "stackato",
                       f"Review the local fix {commit} against {local['base']}. {local['summary']} "
                       "Recheck the original requirements and affected consumers, rerun all mandatory "
                       "checks independently and report the outcome. No Developer round or push authorized.")
        kb._append_event(conn, card, "unblocked", {"status": "review", "resume_status": "review",
                                                  "local_commit": commit, "blocked_run": run})
        state["results"] = {}
        return
    selection = data["selection"]
    model, provider = kb._validate_model_override(selection["model"], selection["provider"])
    effort = kb.normalize_reasoning_effort(selection["effort"])
    # unblock_task would restore 'review'. request_changes requires an active
    # claim. Move owner, model and phase together, with Hermes parent gating.
    landing = kb._landing_status_after_parents(conn, card)
    conn.execute("""
        UPDATE tasks SET status=?, assignee='bmad-agent-dev', skills=NULL, model_override=?,
            provider_override=?, reasoning_effort=?, consecutive_failures=0,
            last_failure_error=NULL, scheduled_until=NULL
        WHERE id=?
    """, (landing, model, provider, effort, card))
    state["corrections"] += 1
    at = datetime.now(timezone.utc).isoformat()
    rework = dict(card=card, run=run, round=state["corrections"], at=at, fingerprint=data["fingerprint"])
    recovery = data.get("recovery")
    if recovery:
        fixture = Path(info["workspace"]).parent / f"recovery-{run}.json"
        if (info.get("recovery") or info["mode"] != "worktree"
                or hashlib.sha256(fixture.read_bytes()).hexdigest() != recovery["digest"]):
            raise ValueError("Recovery fixture changed")
        info["recovery"] = dict(**recovery, card=card, run=run)
    kb.add_comment(conn, card, "user",
                   f"Authorized correction round {state['corrections']} only. Address the blocked review "
                   f"from run {run} and its comments in this checkout. Rerun checks and request fresh "
                   "independent review. Existing delivery permissions are unchanged."
                   + (" Read context.recovery and run the mandatory recovery check." if recovery else ""))
    kb._append_event(conn, card, "assigned", {"from": task.assignee, "assignee": "bmad-agent-dev"})
    kb._append_event(conn, card, "rework_authorized", rework, run_id=run)
    state["rework"] = dict(**rework, findings=latest["summary"])
    state["results"] = {}
    state.pop("handoff")
    state.pop("fixComparison", None)
    state.pop("deferredAssessment", None)
    state.pop("pending", None)
    info["models"][card] = selection
    info["modelHistory"].append(dict(**selection, card=card, at=at))


data = json.load(sys.stdin)
folder = Path(data["workspace"]).parent
db = Path.home() / ".hermes" / "kanban" / "boards" / data["board"] / "kanban.db"
# Serialize with the guard's worker hooks. Publish the runnable card only
# after both assignment files are ready, restoring them on transaction failure.
with (folder / "worker.lock").open("a") as lock, connect_closing(db) as conn:
    fcntl.flock(lock, fcntl.LOCK_EX)
    originals = {}
    try:
        with write_txn(conn):
            paths = [folder / "task.json", folder / "state.json"]
            before = [p.read_bytes() for p in paths]
            docs = [json.loads(content) for content in before]
            authorize(conn, data, *docs)
            for path, old, doc in zip(paths, before, docs):
                originals[path] = old
                replace(path, (json.dumps(doc, indent=2) + "\n").encode())
    except Exception:
        for path, old in originals.items():
            replace(path, old)
        raise
    kb.notify_task_updated(conn, data["card"], ("assignee", "status", "model_override", "reasoning_effort"),
                           board=data["board"])
