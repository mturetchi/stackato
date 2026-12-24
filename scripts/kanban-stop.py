"""Operator stop. Park one exact Hermes claim without releasing its dependents."""
import fcntl
import json
from pathlib import Path
import sys

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.kanban_db_dispatch import _terminate_reclaimed_worker


def stop(conn, data):
    card = data["card"]
    reason = "Stopped by you. Resume the assignment to continue."
    # Reclaim alone makes the card runnable again. Archive releases children
    # and can clean the workspace. Keep the card blocked until explicit resume.
    with write_txn(conn):
        row = conn.execute("""
            SELECT *, (SELECT max(id) FROM task_events WHERE task_id=t.id) AS event
            FROM tasks t WHERE id=? AND created_by='stackato'""", (card,)).fetchone()
        if (not row or row["workspace_path"] != data["workspace"]
                or row["assignee"] != data["profile"]):
            raise ValueError("Assignment changed")
        phase = row["status"]
        run = row["current_run_id"]
        generation = run if phase == "running" else row["event"]
        if phase not in ("running", "ready", "review") or f"{phase}:{generation}" != data["token"]:
            raise ValueError("Stale stop")
        if phase == "running":
            claim = row["claim_lock"]
            if (not run or not row["worker_pid"] or not row["worker_started_at"] or not claim
                    or not conn.execute("""SELECT 1 FROM task_runs WHERE id=? AND task_id=?
                        AND profile=? AND claim_lock=? AND ended_at IS NULL""",
                        (run, card, row["assignee"], claim)).fetchone()):
                raise ValueError("No verified worker")
            phase = kb._retry_status_for_run(conn, card, run)
            # Hermes checks host ownership and the process start fingerprint.
            result = _terminate_reclaimed_worker(row["worker_pid"], claim, started_at=row["worker_started_at"])
            if not result["terminated"]:
                raise ValueError("Worker termination unconfirmed")
            kb._end_run(conn, card, outcome="blocked", status="blocked", summary=reason)
        elif run or row["claim_lock"] or row["worker_pid"]:
            raise ValueError("Unexpected claim")
        conn.execute("""UPDATE tasks SET status='blocked', claim_lock=NULL, claim_expires=NULL,
                        worker_pid=NULL, worker_started_at=NULL, block_kind=NULL WHERE id=?""", (card,))
        kb._append_event(conn, card, "blocked", dict(reason=reason, source_status=phase,
                         stackato_stop=True), run_id=run)


if __name__ == "__main__":
    data = json.load(sys.stdin)
    folder = Path(data["workspace"]).parent
    db = Path.home() / ".hermes/kanban/boards" / data["board"] / "kanban.db"
    # Let an in-flight workspace command finish. A stale click cannot follow
    # a handoff, target the next run, or signal a PID supplied by the client.
    with (folder / "worker.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with connect_closing(db) as conn:
            stop(conn, data)
