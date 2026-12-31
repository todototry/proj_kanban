"""Process-local automation observation and existing execution adapters.

Frozen generation and batch publication live in inbox_generation; all real writes
continue through the existing locked board and dispatch callbacks.
"""
import asyncio
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta
from pathlib import Path

import ai_inbox as inbox
import orca_dispatch
from inbox_generation import scan, scoped_snapshot as scoped_state
from inbox_store import InboxStore, running_run_for_item

_OBSERVATIONS = {}
_OBSERVATION_LOCK = threading.Lock()
AUTOMATIC_ORIGIN = ContextVar("inbox_automatic_origin", default=False)
EXECUTION_ADMISSION = ContextVar("inbox_execution_admission", default=None)


def task_revisions(data):
    return {t["id"]: inbox._hash_payload({k: v for k, v in t.items() if k not in {"logs", "history", "agent_runs"}})
            for p in data.get("projects", []) for t in p.get("tasks", [])}


def observe_commit(directory, before, after):
    """Called after a successful board publication; no IO or generation here."""
    revisions = task_revisions(after)
    changed = {key for key in set(before) | set(revisions) if before.get(key) != revisions.get(key)}
    with _OBSERVATION_LOCK:
        pending, own = _OBSERVATIONS.setdefault(str(Path(directory).resolve()), (set(), {}))
        if AUTOMATIC_ORIGIN.get():
            own.update({key: revisions.get(key) for key in changed})
        else:
            pending.update(changed)


@contextmanager
def automatic_origin():
    token = AUTOMATIC_ORIGIN.set(True)
    try:
        yield
    finally:
        AUTOMATIC_ORIGIN.reset(token)


@contextmanager
def execution_admission(project_id, action):
    """Permission is checked under the settings store lock at execution job start."""
    token = EXECUTION_ADMISSION.set((project_id, action))
    try:
        yield
    finally:
        EXECUTION_ADMISSION.reset(token)


async def apply_draft(directory, item_id, callback, trigger):
    item, key = inbox.find_item(InboxStore(directory).load(), item_id)
    changes = item.get("result", {}).get("draft", {}).get("changes", [])
    fields = [c["field"] for c in changes if c.get("kind", "wording") in {"wording", "evidence"}]
    if fields and callback:
        return await inbox.apply_draft_job(directory, item_id, {"fields": fields}, callback, trigger=trigger)


async def launch(directory, item_id, state_provider, dispatch_dir, runner_factory, trigger):
    if dispatch_dir is None or runner_factory is None:
        return
    item, key = inbox.find_item(InboxStore(directory).load(), item_id)
    runs = orca_dispatch.list_run_records(dispatch_dir, task_id=item["task_id"])
    if any(r.get("state") in {"reserved", "worktree_created", "unknown"} or
           r.get("state") == "launched" and r.get("final_state") not in {"done", "failed"} for r in runs):
        async def refuse(run):
            raise ValueError("An active or unknown Agent run already exists; no duplicate launch.")
        return await inbox.execute_job(directory, "approve_plan", trigger, key, item_id, refuse,
                                       failure_action="plan_approve_failed")
    plan = item.get("result", {}).get("plan")
    if not plan or plan.get("state") != "prepared":
        if item.get("suggestion_type") in {"agent", "launch_today"}:
            raise ValueError("No frozen prepared plan is available; prepare it explicitly before launch.")
        await inbox.prepare_plan_job(directory, item_id, state_provider, dispatch_dir=dispatch_dir, runner_factory=runner_factory, trigger=trigger)
        item, key = inbox.find_item(InboxStore(directory).load(), item_id)
        plan = item["result"]["plan"]
    return await inbox.approve_plan_job(directory, item_id, {"confirm": True, "plan_id": plan["plan_id"],
                                       "prompt_hash": plan["prompt_hash"], "input_hash": plan["input_hash"]},
                                       state_provider, dispatch_dir=dispatch_dir, runner_factory=runner_factory, trigger=trigger)


class Scheduler:
    """Process-local trigger observation, not a restart/resumption mechanism."""
    def __init__(self):
        self.started = False
        self.last_interval = None
        self.tasks = {}
        self.results = set()
        self.interval_config = None

    async def tick(self, directory, state_provider, service, *, now=None, **callbacks):
        now = now or datetime.now().astimezone()
        state = InboxStore(directory).load()
        if running_run_for_item(state, kind="scan"):
            return
        settings = state["settings"]
        if not settings.get("automation_enabled"):
            self.interval_config = None
            self.last_interval = None
        data = state_provider()
        tasks = task_revisions(data)
        with _OBSERVATION_LOCK:
            pending, own = _OBSERVATIONS.pop(str(Path(directory).resolve()), (set(), {}))
        self.tasks.update(own)
        results = set()
        if settings.get("automation_enabled") and settings.get("agent_result_enabled") and callbacks.get("dispatch_dir"):
            factory = callbacks.get("runner_factory")
            try:
                if factory:
                    records = await asyncio.to_thread(orca_dispatch.list_runs, callbacks["dispatch_dir"], factory() if callable(factory) else factory)
                else:
                    records = orca_dispatch.list_run_records(callbacks["dispatch_dir"])
                if isinstance(records, dict):
                    for field in ("orca_error", "collection_error"):
                        if records.get(field):
                            inbox.record_observation_error(directory, ValueError(records[field]))
                    records = [] if records.get("collection_error") else records.get("runs", [])
            except Exception as exc:
                inbox.record_observation_error(directory, exc)
                records = []
            for record in records:
                error = record.get("live_error") or (record.get("live") or {}).get("error")
                if error:
                    inbox.record_observation_error(directory, ValueError(error), record)
            results = {(r.get("id"), r.get("task_id"), inbox._hash_payload(r.get("result_hash") or r.get("result") or r.get("result_summary") or r.get("final_state") or r.get("live_state"))) for r in records
                       if (r.get("final_state") or r.get("live_state")) in {"done", "failed"} and r.get("task_id") and not r.get("live_error")}
        triggers = []
        if settings.get("automation_enabled"):
            if not self.started and settings.get("startup_enabled"):
                triggers.append(("startup", None, None))
            if self.started and settings.get("task_change_enabled"):
                pending.update(task for task, revision in tasks.items() if self.tasks.get(task) != revision)
                triggers.extend(("changes", task, None) for task in sorted(pending))
            if self.started and settings.get("agent_result_enabled"):
                triggers.extend(("results", task, run_id) for run_id, task, _ in sorted(results - self.results))
            interval_config = (settings.get("interval_enabled"), settings["scan_interval_minutes"])
            if self.interval_config != interval_config:
                self.last_interval = now
                self.interval_config = interval_config
            if settings.get("interval_enabled") and now - self.last_interval >= timedelta(minutes=settings["scan_interval_minutes"]):
                triggers.append(("interval", None, None))
                self.last_interval = now
        self.started, self.tasks = True, tasks
        # A collector outage or a disappearing retained run must not forget an
        # already observed identity and later redeliver the same report.
        self.results.update(results)
        for trigger, task, source_run_id in triggers:
            try:
                await scan(directory, state_provider, service, trigger=trigger, task_id=task, source_run_id=source_run_id, **callbacks)
            except Exception:
                # Scan failures are retained by execute_job; each trigger is independent.
                continue
        # Do not reset after generation: concurrent human edits remain observable.
