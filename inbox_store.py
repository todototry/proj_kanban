"""Private ignored store for the global AI Inbox.

Inbox suggestions, per-item states, review drafts, prepared-plan pointers, run
records and the audit trail live under ``.kanban-inbox/`` next to the board data,
separate from ``data.json`` / ``history.json`` and from board backups/exports.

The store never writes board state. Board mutations triggered from an Inbox item
still go through the normal locked board transactions in ``main.py``.
"""

from __future__ import annotations

import copy
import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

STORE_VERSION = 1
STATE_FILE = "state.json"
MAX_AUDIT = 400
MAX_RUNS = 200
MAX_ENRICHMENT = 120
MAX_ITEM_STATES = 400
MAX_RESULTS = 200
STORE_LOCK = threading.RLock()

DEFAULT_SETTINGS = {
    "automation_enabled": False,
    "startup_enabled": False,
    "interval_enabled": False,
    "task_change_enabled": False,
    "agent_result_enabled": False,
    "suggestion_types": ["draft", "split", "today", "follow", "agent", "launch_today", "insights"],
    "project_scope": "all",
    "auto_execution": {},
    "insights_destination": "source",
    "insights_project": "",
    "simplified_configured": False,
    "background_scan_enabled": False,
    "scan_interval_minutes": 15,
    "insights_interval_minutes": 1440,
    "ai_scan_enabled": False,
    "auto_prepare_agent": False,
    "auto_draft_tasks": False,
    "auto_prepare_splits": False,
    "auto_prepare_today_plan": False,
    "auto_launch_ready_today": False,
    "auto_create_insight_tasks": False,
    "auto_apply_safe_drafts": False,
    "insight_project_name": "AI Inbox",
}
SETTINGS_KEYS = set(DEFAULT_SETTINGS)
ITEM_STATES = {"open", "ignored", "snoozed", "done"}
RUN_STATUSES = {"running", "succeeded", "failed", "cancelled"}
RUN_KINDS = {"scan", "draft", "prepare_plan", "apply_draft", "approve_plan", "prepare_today_plan", "prepare_split", "apply_split", "create_task"}
RUN_KINDS.add("apply_today")
RUN_TRIGGERS = {"manual", "background", "auto", "startup", "interval", "changes", "results"}
AUDIT_ACTIONS = {
    "scan_completed", "scan_failed", "ai_scan_enriched", "ai_scan_failed",
    "item_ignored", "item_snoozed", "item_restored",
    "draft_generated", "draft_failed", "draft_discarded", "draft_applied", "draft_apply_failed",
    "plan_prepared", "plan_prepare_failed", "plan_discarded", "plan_approved", "plan_approve_failed",
    "today_plan_prepared", "today_plan_failed", "today_plan_applied",
    "split_prepared", "split_prepare_failed", "split_created", "split_create_failed", "split_discarded",
    "idea_task_created", "idea_task_failed", "run_result_handled",
    "run_cancelled", "settings_updated", "interrupted_recovered",
}
SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]{1,160}$")


class InboxStoreError(Exception):
    """Readable store failure without exposing raw file contents."""


class JobBusy(Exception):
    """Raised when another Inbox job is already running for the same scope."""

    def __init__(self, run):
        super().__init__("Another Inbox job is already running.")
        self.run = run


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="microseconds")


def _clean_text(value, limit=500) -> str:
    if not isinstance(value, str):
        return ""
    text = " ".join(value.split()).strip()
    return text[:limit].rstrip()


def normalize_settings(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    settings = copy.deepcopy(DEFAULT_SETTINGS)
    for key in ("automation_enabled", "startup_enabled", "interval_enabled", "task_change_enabled", "agent_result_enabled", "simplified_configured"):
        if isinstance(raw.get(key), bool):
            settings[key] = raw[key]
    modes = raw.get("suggestion_types")
    if isinstance(modes, list) and all(mode in DEFAULT_SETTINGS["suggestion_types"] for mode in modes):
        settings["suggestion_types"] = list(dict.fromkeys(modes))
    for key in ("project_scope", "insights_project"):
        if isinstance(raw.get(key), str):
            settings[key] = raw[key][:160]
    if raw.get("insights_destination") in ("source", "fixed"):
        settings["insights_destination"] = raw["insights_destination"]
    matrix = raw.get("auto_execution")
    if isinstance(matrix, dict):
        settings["auto_execution"] = {key: list(dict.fromkeys(actions)) for key, actions in matrix.items()
            if isinstance(key, str) and isinstance(actions, list) and all(isinstance(action, str) and action in {"draft", "split", "today", "agent", "launch_today", "insights"} for action in actions)}
    for key in ("background_scan_enabled", "ai_scan_enabled", "auto_prepare_agent",
                "auto_draft_tasks", "auto_prepare_splits", "auto_prepare_today_plan",
                "auto_launch_ready_today", "auto_create_insight_tasks", "auto_apply_safe_drafts"):
        if isinstance(raw.get(key), bool):
            settings[key] = raw[key]
    interval = raw.get("scan_interval_minutes")
    if isinstance(interval, int) and not isinstance(interval, bool) and 1 <= interval <= 1440:
        settings["scan_interval_minutes"] = interval
    insights_interval = raw.get("insights_interval_minutes")
    if isinstance(insights_interval, int) and not isinstance(insights_interval, bool) and 1 <= insights_interval <= 43200:
        settings["insights_interval_minutes"] = insights_interval
    name = raw.get("insight_project_name")
    if isinstance(name, str):
        name = " ".join(name.split()).strip()[:80]
        if name:
            settings["insight_project_name"] = name
    return settings


def validate_settings_update(current: dict, payload) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Inbox settings must be a JSON object.")
    unknown = set(payload) - SETTINGS_KEYS
    if unknown:
        raise ValueError("Inbox settings accept only: " + ", ".join(sorted(SETTINGS_KEYS)))
    next_settings = normalize_settings(current)
    for key in ("automation_enabled", "startup_enabled", "interval_enabled", "task_change_enabled", "agent_result_enabled"):
        if key in payload:
            if not isinstance(payload[key], bool):
                raise ValueError(f"{key} must be true or false.")
            next_settings[key] = payload[key]
            next_settings["simplified_configured"] = True
    for key in ("project_scope", "insights_project"):
        if key in payload:
            if not isinstance(payload[key], str) or len(payload[key]) > 160:
                raise ValueError(f"{key} must be a project ID.")
            next_settings[key] = payload[key]
    if "suggestion_types" in payload:
        modes = payload["suggestion_types"]
        if not isinstance(modes, list) or not all(isinstance(mode, str) and mode in DEFAULT_SETTINGS["suggestion_types"] for mode in modes):
            raise ValueError("Select at least one supported suggestion type.")
        next_settings["suggestion_types"] = list(dict.fromkeys(modes))
    if "auto_execution" in payload:
        matrix = payload["auto_execution"]
        if not isinstance(matrix, dict) or not all(isinstance(key, str) and isinstance(actions, list) and all(isinstance(action, str) and action in {"draft", "split", "today", "agent", "launch_today", "insights"} for action in actions) for key, actions in matrix.items()):
            raise ValueError("Automatic execution must be a project × action matrix.")
        next_settings["auto_execution"] = copy.deepcopy(matrix)
    if "insights_destination" in payload:
        if payload["insights_destination"] not in ("source", "fixed"):
            raise ValueError("Insight destination must be source or fixed.")
        next_settings["insights_destination"] = payload["insights_destination"]
    if next_settings["insights_destination"] == "fixed" and not next_settings["insights_project"]:
        raise ValueError("Choose a collection project for insight tasks.")
    for key in ("background_scan_enabled", "ai_scan_enabled", "auto_prepare_agent",
                "auto_draft_tasks", "auto_prepare_splits", "auto_prepare_today_plan",
                "auto_launch_ready_today", "auto_create_insight_tasks", "auto_apply_safe_drafts"):
        if key in payload:
            if not isinstance(payload[key], bool):
                raise ValueError(f"{key} must be true or false.")
            next_settings[key] = payload[key]
    if "insight_project_name" in payload:
        name = payload["insight_project_name"]
        if not isinstance(name, str):
            raise ValueError("insight_project_name must be text.")
        name = " ".join(name.split()).strip()
        if not name or len(name) > 80:
            raise ValueError("insight_project_name must be 1–80 characters.")
        next_settings["insight_project_name"] = name
    if "scan_interval_minutes" in payload:
        interval = payload["scan_interval_minutes"]
        if isinstance(interval, bool) or not isinstance(interval, int) or not (1 <= interval <= 1440):
            raise ValueError("scan_interval_minutes must be an integer from 1 to 1440.")
        next_settings["scan_interval_minutes"] = interval
    if "insights_interval_minutes" in payload:
        interval = payload["insights_interval_minutes"]
        if isinstance(interval, bool) or not isinstance(interval, int) or not (1 <= interval <= 43200):
            raise ValueError("insights_interval_minutes must be an integer from 1 to 43200.")
        next_settings["insights_interval_minutes"] = interval
    return next_settings


def _safe_idea_id(key: str) -> str:
    import hashlib
    return "idea-" + hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]


def _normalize_error(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    code = raw.get("code") if isinstance(raw.get("code"), str) and raw.get("code") else "inbox_failed"
    message = _clean_text(raw.get("message"), 500) or "The Inbox action could not finish."
    return {"code": _clean_text(code, 60), "message": message}


def _normalize_run(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    run_id = raw.get("id")
    if not isinstance(run_id, str) or not re.fullmatch(r"inboxrun_[0-9a-f]{12}", run_id):
        return None
    kind = raw.get("kind") if raw.get("kind") in RUN_KINDS else "scan"
    status = raw.get("status") if raw.get("status") in RUN_STATUSES else "failed"
    trigger = raw.get("trigger") if raw.get("trigger") in RUN_TRIGGERS else "manual"
    item_key = raw.get("item_key") if isinstance(raw.get("item_key"), str) else None
    item_id = raw.get("item_id") if isinstance(raw.get("item_id"), str) else None
    return {
        "id": run_id,
        "kind": kind,
        "status": status,
        "trigger": trigger,
        "item_key": item_key,
        "item_id": item_id,
        "started_at": raw.get("started_at") if isinstance(raw.get("started_at"), str) else None,
        "finished_at": raw.get("finished_at") if isinstance(raw.get("finished_at"), str) else None,
        "error": _normalize_error(raw.get("error")),
        "message": _clean_text(raw.get("message"), 300),
        "summary": copy.deepcopy(raw.get("summary")) if isinstance(raw.get("summary"), dict) else {},
        "record": copy.deepcopy(raw.get("record")) if isinstance(raw.get("record"), dict) else None,
    }


def _normalize_audit(raw) -> list[dict]:
    rows = []
    if not isinstance(raw, list):
        return rows
    for entry in raw[-MAX_AUDIT:]:
        if not isinstance(entry, dict):
            continue
        action = entry.get("action") if entry.get("action") in AUDIT_ACTIONS else None
        if not action:
            continue
        rows.append({
            "id": entry.get("id") if isinstance(entry.get("id"), str) else "audit_" + uuid.uuid4().hex[:12],
            "at": entry.get("at") if isinstance(entry.get("at"), str) else None,
            "action": action,
            "actor": entry.get("actor") if entry.get("actor") in {"local-user", "background"} else "local-user",
            "trigger": entry.get("trigger") if entry.get("trigger") in RUN_TRIGGERS else None,
            "item_key": entry.get("item_key") if isinstance(entry.get("item_key"), str) else None,
            "run_id": entry.get("run_id") if isinstance(entry.get("run_id"), str) else None,
            "detail": _clean_text(entry.get("detail"), 400),
        })
    return rows


def normalize_state(raw) -> dict:
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise InboxStoreError("Inbox state is invalid. Inspect .kanban-inbox/state.json before retrying.")
    if raw.get("version") not in (None, STORE_VERSION):
        raise InboxStoreError("Inbox state version is not supported. Inspect .kanban-inbox/state.json before retrying.")
    item_states = {}
    raw_states = raw.get("item_states") if isinstance(raw.get("item_states"), dict) else {}
    for key, value in raw_states.items():
        if not isinstance(key, str) or not SAFE_KEY_RE.fullmatch(key) or not isinstance(value, dict):
            continue
        status = value.get("status") if value.get("status") in ITEM_STATES else "open"
        item_states[key] = {
            "status": status,
            "snoozed_until": value.get("snoozed_until") if isinstance(value.get("snoozed_until"), str) else None,
            "updated_at": value.get("updated_at") if isinstance(value.get("updated_at"), str) else None,
            "item": copy.deepcopy(value["item"]) if isinstance(value.get("item"), dict) and value["item"].get("key") == key else None,
            "completion_note": _clean_text(value.get("completion_note"), 240),
        }
    results = {}
    raw_results = raw.get("results") if isinstance(raw.get("results"), dict) else {}
    for key, value in raw_results.items():
        if isinstance(key, str) and SAFE_KEY_RE.fullmatch(key) and isinstance(value, dict):
            results[key] = copy.deepcopy(value)
    enrichment = {}
    raw_enrichment = raw.get("enrichment") if isinstance(raw.get("enrichment"), dict) else {}
    for key, value in raw_enrichment.items():
        if isinstance(key, str) and SAFE_KEY_RE.fullmatch(key) and isinstance(value, dict):
            enrichment[key] = {
                "why_now": _clean_text(value.get("why_now"), 300),
                "next_step": _clean_text(value.get("next_step"), 300),
                "at": value.get("at") if isinstance(value.get("at"), str) else None,
                "prompt_version": _clean_text(value.get("prompt_version"), 60),
                "source_revision": _clean_text(value.get("source_revision"), 80),
            }
    runs = {}
    raw_runs = raw.get("runs") if isinstance(raw.get("runs"), dict) else {}
    for _key, value in raw_runs.items():
        run = _normalize_run(value)
        if run:
            runs[run["id"]] = run
    if len(runs) > MAX_RUNS:
        ordered = sorted(runs.values(), key=lambda item: item.get("started_at") or "", reverse=True)[:MAX_RUNS]
        runs = {item["id"]: item for item in ordered}
    snapshot = raw.get("snapshot") if isinstance(raw.get("snapshot"), dict) else {}
    if not isinstance(snapshot.get("items"), list):
        snapshot = {}
    key_index = {}
    raw_index = raw.get("key_index") if isinstance(raw.get("key_index"), dict) else {}
    for item_id, key in raw_index.items():
        if isinstance(item_id, str) and isinstance(key, str) and SAFE_KEY_RE.fullmatch(key):
            key_index[item_id] = key
    for item in snapshot.get("items", []) if isinstance(snapshot.get("items"), list) else []:
        if isinstance(item, dict) and isinstance(item.get("id"), str) and isinstance(item.get("key"), str):
            key_index[item["id"]] = item["key"]
    ideas = {}
    raw_ideas = raw.get("ideas") if isinstance(raw.get("ideas"), dict) else {}
    for key, value in raw_ideas.items():
        if not isinstance(key, str) or not SAFE_KEY_RE.fullmatch(key) or not isinstance(value, dict):
            continue
        title = _clean_text(value.get("title"), 200)
        if not title:
            continue
        ideas[key] = {
            "key": key,
            "id": _safe_idea_id(key),
            "title": title,
            "description": _clean_text(value.get("description"), 1000),
            "project_id": value.get("project_id") if isinstance(value.get("project_id"), str) else None,
            "project_name": _clean_text(value.get("project_name"), 200),
            "evidence": _clean_text(value.get("evidence"), 240),
            "reason": _clean_text(value.get("reason"), 400),
            "created_at": value.get("created_at") if isinstance(value.get("created_at"), str) else None,
            "source_revision": _clean_text(value.get("source_revision"), 80),
            "task_id": value.get("task_id") if isinstance(value.get("task_id"), str) else None,
            "source_kind": value.get("source_kind") if value.get("source_kind") in {"ai_scan", "run_insight"} else "ai_scan",
            "source_run_id": value.get("source_run_id") if isinstance(value.get("source_run_id"), str) else None,
            "source_task_id": value.get("source_task_id") if isinstance(value.get("source_task_id"), str) else None,
            "target_project_name": _clean_text(value.get("target_project_name"), 80),
            "destination_project_id": value.get("destination_project_id") if isinstance(value.get("destination_project_id"), str) else None,
            "destination_project_name": _clean_text(value.get("destination_project_name"), 200),
            "checks": {key: _clean_text((value.get("checks") or {}).get(key), 4000) for key in ("scope", "deliverable", "criteria")} if isinstance(value.get("checks"), dict) else {},
        }
    today_plan = None
    raw_today = raw.get("today_plan")
    if isinstance(raw_today, dict) and isinstance(raw_today.get("result"), dict):
        today_plan = {
            "result": copy.deepcopy(raw_today["result"]),
            "generated_at": raw_today.get("generated_at") if isinstance(raw_today.get("generated_at"), str) else None,
            "state_revision": raw_today.get("state_revision") if isinstance(raw_today.get("state_revision"), str) else None,
            "stale": bool(raw_today.get("stale")),
            "trigger": raw_today.get("trigger") if raw_today.get("trigger") in RUN_TRIGGERS else None,
            "applied_at": raw_today.get("applied_at") if isinstance(raw_today.get("applied_at"), str) else None,
        }
    return {
        "version": STORE_VERSION,
        "settings": normalize_settings(raw.get("settings")),
        "item_states": item_states,
        "results": results,
        "enrichment": enrichment,
        "snapshot": copy.deepcopy(snapshot),
        "runs": runs,
        "audit": _normalize_audit(raw.get("audit")),
        "key_index": key_index,
        "ideas": ideas,
        "today_plan": today_plan,
        "notifications": copy.deepcopy(raw.get("notifications", []))[-MAX_RESULTS:] if isinstance(raw.get("notifications"), list) else [],
        "last_background_scan_at": raw.get("last_background_scan_at") if isinstance(raw.get("last_background_scan_at"), str) else None,
        "last_insights_at": raw.get("last_insights_at") if isinstance(raw.get("last_insights_at"), str) else None,
    }


def bound_state(state: dict) -> dict:
    """Keep the private store bounded without dropping active drafts/plans."""
    open_keys = {item["key"] for item in state.get("snapshot", {}).get("items", []) if isinstance(item, dict) and item.get("key") and state["item_states"].get(item["key"], {}).get("status", "open") in {"open", "snoozed"}}
    open_keys.update(key for key in state.get("ideas", {}) if state["item_states"].get(key, {}).get("status", "open") in {"open", "snoozed"})
    if len(state["item_states"]) > MAX_ITEM_STATES:
        ordered = sorted(state["item_states"].items(), key=lambda pair: (pair[1].get("updated_at") or "", pair[0]), reverse=True)
        state["item_states"] = dict([pair for pair in ordered if pair[0] in open_keys] + [pair for pair in ordered if pair[0] not in open_keys][:MAX_ITEM_STATES])
    if len(state["results"]) > MAX_RESULTS:
        ordered = sorted(state["results"].items(), key=lambda pair: (json.dumps(pair[1], sort_keys=True)[:80], pair[0]))
        keep = set(open_keys)
        for key, value in ordered:
            if isinstance(value.get("draft"), dict) and value["draft"].get("state") == "pending":
                keep.add(key)
            elif isinstance(value.get("plan"), dict) and value["plan"].get("state") == "prepared":
                keep.add(key)
        for key, _value in ordered:
            if len(keep) >= MAX_RESULTS:
                break
            keep.add(key)
        state["results"] = {key: value for key, value in state["results"].items() if key in keep}
    if len(state["enrichment"]) > MAX_ENRICHMENT:
        ordered = sorted(state["enrichment"].items(), key=lambda pair: (pair[1].get("at") or "", pair[0]), reverse=True)
        state["enrichment"] = dict([pair for pair in ordered if pair[0] in open_keys] + [pair for pair in ordered if pair[0] not in open_keys][:MAX_ENRICHMENT])
    if len(state.get("ideas", {})) > 100:
        ordered = sorted(state["ideas"].items(), key=lambda pair: (pair[1].get("created_at") or "", pair[0]), reverse=True)
        state["ideas"] = dict([pair for pair in ordered if pair[0] in open_keys] + [pair for pair in ordered if pair[0] not in open_keys][:100])
    if len(state["audit"]) > MAX_AUDIT:
        state["audit"] = state["audit"][-MAX_AUDIT:]
    if len(state["runs"]) > MAX_RUNS:
        ordered = sorted(state["runs"].values(), key=lambda item: item.get("started_at") or "", reverse=True)[:MAX_RUNS]
        state["runs"] = {item["id"]: item for item in ordered}
    return state


def atomic_write(path: Path, state: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(path.parent, 0o700)
        except OSError:
            pass
        fd, temporary = tempfile.mkstemp(prefix=".inbox-", suffix=".json", dir=path.parent)
        temp_path = Path(temporary)
        try:
            os.chmod(temp_path, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(state, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, path)
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
        finally:
            if temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    pass
    except OSError as exc:
        raise InboxStoreError("Inbox state could not be saved to .kanban-inbox/state.json.") from exc


class InboxStore:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.path = self.directory / STATE_FILE

    def load(self) -> dict:
        with STORE_LOCK:
            if not self.path.exists():
                return normalize_state(None)
            try:
                raw = self.path.read_text(encoding="utf-8")
            except OSError as exc:
                raise InboxStoreError("Inbox state could not be read from .kanban-inbox/state.json.") from exc
            try:
                value = json.loads(raw)
            except (ValueError, TypeError) as exc:
                raise InboxStoreError("Inbox state is unreadable. Inspect .kanban-inbox/state.json before retrying.") from exc
            return normalize_state(value)

    def save(self, state: dict) -> dict:
        with STORE_LOCK:
            normalized = bound_state(normalize_state(state))
            atomic_write(self.path, normalized)
            return normalized

    def mutate(self, mutator):
        with STORE_LOCK:
            state = self.load()
            result = mutator(state)
            normalized = bound_state(normalize_state(state))
            atomic_write(self.path, normalized)
            if isinstance(result, tuple) and len(result) == 2 and result[0] == "__state__":
                return result[1], normalized
            return result


def new_run_id() -> str:
    return "inboxrun_" + uuid.uuid4().hex[:12]


def new_draft_id() -> str:
    return "inboxdraft_" + uuid.uuid4().hex[:12]


def new_audit_id() -> str:
    return "audit_" + uuid.uuid4().hex[:12]


def append_audit(state: dict, action: str, *, actor="local-user", trigger=None,
                 item_key=None, run_id=None, detail: str = "") -> dict:
    if action not in AUDIT_ACTIONS:
        raise ValueError(f"Unsupported audit action: {action}")
    entry = {
        "id": new_audit_id(),
        "at": now_iso(),
        "action": action,
        "actor": actor if actor in {"local-user", "background"} else "local-user",
        "trigger": trigger if trigger in RUN_TRIGGERS else None,
        "item_key": item_key if isinstance(item_key, str) else None,
        "run_id": run_id if isinstance(run_id, str) else None,
        "detail": _clean_text(detail, 400),
    }
    state["audit"].append(entry)
    return entry


def start_run(state: dict, kind: str, trigger: str = "manual", *, item_key=None, item_id=None) -> dict:
    run = {
        "id": new_run_id(),
        "kind": kind if kind in RUN_KINDS else "scan",
        "status": "running",
        "trigger": trigger if trigger in RUN_TRIGGERS else "manual",
        "item_key": item_key if isinstance(item_key, str) else None,
        "item_id": item_id if isinstance(item_id, str) else None,
        "started_at": now_iso(),
        "finished_at": None,
        "error": None,
        "message": "",
        "summary": {},
    }
    state["runs"][run["id"]] = run
    return run


def finish_run(state: dict, run_id: str, status: str, *, error=None, message: str = "", summary=None) -> dict | None:
    run = state["runs"].get(run_id)
    if not run:
        return None
    if status not in RUN_STATUSES or status == "running":
        raise ValueError("Run must finish as succeeded, failed or cancelled.")
    run["status"] = status
    run["finished_at"] = now_iso()
    run["error"] = _normalize_error(error)
    run["message"] = _clean_text(message, 300)
    if isinstance(summary, dict):
        run["summary"] = copy.deepcopy(summary)
    return run


def running_run_for_item(state: dict, item_key: str | None = None, kind: str | None = None) -> dict | None:
    for run in state["runs"].values():
        if run.get("status") != "running":
            continue
        if item_key is not None and run.get("item_key") != item_key:
            continue
        if kind is not None and run.get("kind") != kind:
            continue
        return run
    return None
