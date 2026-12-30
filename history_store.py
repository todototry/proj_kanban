"""Portable history events. No filesystem access or board mutations in this module."""

from __future__ import annotations

import copy
import hashlib
import json
from datetime import datetime
from uuid import NAMESPACE_URL, uuid4, uuid5

SCHEMA_VERSION = 1
CARES_ENTITY_TYPE = "cares"
CARES_ENTITY_ID = "global"
CARES_PROJECT_ID = "board"
AGREEMENT_FIELDS = {"class", "who", "scope", "deliverable", "criteria", "finish"}
ALIGNMENT_FIELDS = {"Agreement alignment", "Work agreement confirmation", "Scope confirmation"}
AGREEMENT_HISTORY_FIELDS = AGREEMENT_FIELDS | ALIGNMENT_FIELDS | {"Change", "Trade", "Confirm"}
NORMAL_STAGES = {"backlog", "defining", "in_progress", "delivering"}


def resume_stage(task):
    """Infer the latest suspended stage once, retaining the legacy archive fallback."""
    status = task.get("status")
    if status in NORMAL_STAGES:
        return status
    if "resume_stage" in task:
        return task["resume_stage"]
    for row in task.get("action_log", []):
        if isinstance(row, dict) and row.get("field_name") == "status" and row.get("new_state") == status:
            status = row.get("origin_state")
            if status in NORMAL_STAGES:
                return status
    return "delivering" if task.get("status") == "archived" else None


def prepare_operational_state(task):
    """Bounded current facts, not a second history. Called only at split migration."""
    task["resume_stage"] = resume_stage(task)
    rows = [row for row in task.get("action_log", []) if isinstance(row, dict)]
    alignments = [row for row in rows if row.get("field_name") in ALIGNMENT_FIELDS]
    task["history_summary"] = {
        "has_agreement_history": any(row.get("field_name") in AGREEMENT_HISTORY_FIELDS for row in rows),
        "alignment_recorded": bool(alignments),
        "latest_alignment_at": alignments[0].get("timestamp") if alignments else None,
    }
    receipt = next((row for row in alignments if row.get("agreement_id")), None)
    if receipt:
        task["agreement_receipt"] = receipt["agreement_id"]
    pending = task.get("agreement_pending")
    if pending:
        cycle = pending.get("cycle_id", pending["id"])
        pending["logged_values"] = {key: next(row.get("new_state") for row in rows
                                             if row.get("agreement_cycle") == cycle and row.get("field_name") == key)
                                    for key in AGREEMENT_FIELDS
                                    if any(row.get("agreement_cycle") == cycle and row.get("field_name") == key for row in rows)}


def remember_change(task, row):
    if "history_summary" not in task:
        return
    field = row["field_name"]
    summary = task["history_summary"]
    if field in AGREEMENT_HISTORY_FIELDS:
        summary["has_agreement_history"] = True
    if field in ALIGNMENT_FIELDS:
        summary["alignment_recorded"] = True
        summary["latest_alignment_at"] = row.get("timestamp")
    if field == "status":
        old, new = row["origin_state"], row["new_state"]
        if new in NORMAL_STAGES:
            task["resume_stage"] = new
        elif old in NORMAL_STAGES:
            task["resume_stage"] = old
    pending = task.get("agreement_pending")
    if field in AGREEMENT_FIELDS and pending:
        pending.setdefault("logged_values", {})[field] = row["new_state"]


def change_row(field, origin, new, when):
    """Keep the existing net-change/string comparison contract at the legacy seam."""
    before, after = "" if origin is None else str(origin), "" if new is None else str(new)
    if before == after:
        return None
    return {"field_name": field, "origin_state": before, "new_state": after, "timestamp": when}


def occurred_at(value):
    """Only normalize dates that already carry a timezone; never invent one."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
        return parsed.isoformat() if parsed.tzinfo else None
    except ValueError:
        return None


def empty_history(store_id=None):
    return {"schema_version": SCHEMA_VERSION, "store_id": store_id or f"board_{uuid4().hex}",
            "revision": 0, "events": []}


def event(history, *, entity_type, entity_id, project_id, event_type, payload,
          when=None, metadata=None, event_id=None, entity_title=None):
    return {"id": event_id or f"event_{uuid4().hex}", "sequence": len(history["events"]) + 1,
            "entity_type": entity_type, "entity_id": entity_id, "project_id": project_id,
            "entity_title": entity_title, "event_type": event_type,
            "occurred_at": occurred_at(when), "time_text": when,
            "payload": copy.deepcopy(payload), "metadata": copy.deepcopy(metadata or {})}


def append_event(history, **values):
    row = event(history, **values)
    if any(existing["id"] == row["id"] for existing in history["events"]):
        raise ValueError("Duplicate history event identity")
    history["events"].append(row)
    return row


def legacy_event(history, row, *, entity_type, entity_id, project_id, source, entity_title=None):
    """Every source position is distinct, even for identical same-minute records."""
    raw = json.dumps(row, ensure_ascii=False, sort_keys=True, allow_nan=False)
    identity = f'{history["store_id"]}/{source}/{hashlib.sha256(raw.encode()).hexdigest()}'
    field = row.get("field_name")
    metadata = {"legacy_source": source, "legacy_row": copy.deepcopy(row)}
    if "parent_change" in row:
        metadata["parent_change"] = copy.deepcopy(row["parent_change"])
    return event(history, entity_type=entity_type, entity_id=entity_id, project_id=project_id,
                 entity_title=entity_title, event_type="alignment_recorded" if field in ALIGNMENT_FIELDS else "field_changed",
                 payload={"field": field, "before": row.get("origin_state", ""), "after": row.get("new_state", "")},
                 when=row.get("timestamp"), metadata=metadata,
                 event_id=f"event_{uuid5(NAMESPACE_URL, identity).hex}")


def legacy_row(item):
    if "legacy_row" in item["metadata"]:
        return copy.deepcopy(item["metadata"]["legacy_row"])
    payload = item["payload"]
    row = change_row(payload.get("field", item["event_type"]), payload.get("before"),
                     payload.get("after"), item.get("time_text") or item.get("occurred_at") or "Unknown date")
    return {**(row or {"field_name": payload.get("field", item["event_type"]),
                      "origin_state": "", "new_state": "", "timestamp": item.get("time_text")}),
            **item["metadata"], "sequence": item["sequence"]}


def query(history, *, entity_type=None, entity_id=None, project_id=None, before=None, limit=100):
    matches = [item for item in reversed(history["events"])
               if (entity_type is None or item["entity_type"] == entity_type)
               and (entity_id is None or item["entity_id"] == entity_id)
               and (project_id is None or item["project_id"] == project_id)
               and (before is None or item["sequence"] < before)]
    page = matches[:limit]
    return {"events": copy.deepcopy(page), "next_before": page[-1]["sequence"] if len(matches) > limit else None}


def migrate_legacy_cares(history):
    """Rename legacy focus-note events to cares naming while keeping event identities."""
    changed = False
    for item in history["events"]:
        if item.get("entity_type") == "focus":
            item["entity_type"] = CARES_ENTITY_TYPE
            changed = True
        if item.get("entity_title") == "Global focus note":
            item["entity_title"] = "Global cares note"
            changed = True
        if item.get("event_type") == "focus_changed":
            item["event_type"] = "cares_changed"
            changed = True
        payload = item.get("payload")
        if isinstance(payload, dict) and payload.get("field") == "Focus note":
            payload["field"] = "Cares"
            changed = True
        metadata = item.get("metadata")
        if isinstance(metadata, dict) and "focus_cleared" in metadata:
            metadata["cares_cleared"] = metadata.pop("focus_cleared")
            changed = True
    return changed


def validate_history(history):
    if not isinstance(history, dict) or history.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("Unsupported history schema version")
    if not isinstance(history.get("store_id"), str) or not history["store_id"]:
        raise ValueError("Missing history store identity")
    if type(history.get("revision")) is not int or history["revision"] < 0:
        raise ValueError("Invalid history revision")
    if not isinstance(history.get("events"), list):
        raise ValueError("History events must be a list")
    ids = set()
    for index, item in enumerate(history["events"], 1):
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"] or item["id"] in ids:
            raise ValueError("Missing or duplicate event identity")
        ids.add(item["id"])
        if type(item.get("sequence")) is not int or item["sequence"] != index:
            raise ValueError("History sequence must be contiguous and ordered")
        for key in ("entity_type", "entity_id", "project_id", "event_type"):
            if not isinstance(item.get(key), str) or not item[key]:
                raise ValueError(f"Invalid event {key}")
        if not isinstance(item.get("payload"), dict) or not isinstance(item.get("metadata"), dict):
            raise ValueError("Invalid event payload or metadata")
        if item.get("occurred_at") is not None and occurred_at(item["occurred_at"]) is None:
            raise ValueError("Event time must carry its original timezone")
    json.dumps(history, ensure_ascii=False, allow_nan=False)
    return history
