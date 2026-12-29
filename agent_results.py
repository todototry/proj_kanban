"""Strict ``kanban.result.v1`` result contract and task field helpers.

A run's final assistant message may end with a single JSON code block containing
the shared result contract. Only that explicit block can be adopted. Ordinary
prose, partial output and legacy ``KANBAN_RESULT_V1`` blocks remain readable as a
plain report and are never guessed into field content.
"""

from __future__ import annotations

import copy
import hashlib
import json
import re

RESULT_SCHEMA = "kanban.result.v1"
TEXT_CHECKS = {
    "pain", "value", "scope", "deliverable", "criteria", "who", "ship",
    "approach", "find", "risk", "stuck", "dependency", "verify", "fit", "next",
}
FIELDS = {"title", "description", "attention_note"} | TEXT_CHECKS
TARGET_FIELDS = tuple(sorted(FIELDS))
FIELD_GUIDANCE = {
    "title": "Task goal and object",
    "description": "Background, known facts, key unknowns and next steps",
    "attention_note": "Current concern, required action and open items",
    "pain": "Who hits which problem in what situation, and the impact",
    "value": "The value created by solving the problem",
    "scope": "Work included and excluded in this round",
    "deliverable": "A concrete usable output",
    "criteria": "Observable, verifiable acceptance conditions",
    "who": "Explicit responsibility and collaboration; ask when unknown",
    "ship": "Delivery target and implementation intent",
    "approach": "Proposed method and smallest implementation steps",
    "find": "Confirmed findings and actual evidence",
    "risk": "Risks, assumptions and verification gaps",
    "stuck": "Blocker and actions already tried",
    "dependency": "Real dependencies and required external input",
    "verify": "Observed verification and unverified items",
    "fit": "How well the output matches the goal",
    "next": "Next step that needs a human decision",
}
MAX_MESSAGE_BYTES = 100_000
MAX_TEXT = 16_000
MAX_TITLE = 200


def agent_record(existing, content, run_id, when):
    """Prepend a dated Agent result record to a task description, newest first."""
    header = f"### Agent result · {when} · {run_id}"
    entry = f"{header}\n{content.strip()}"
    old = existing if isinstance(existing, str) else ""
    return entry + ("\n\n" + old if old.strip() else "")


def field_value(task, field):
    if not isinstance(task, dict):
        return ""
    if field in TEXT_CHECKS:
        value = (task.get("checks") or {}).get(field, "")
    else:
        value = task.get(field, "")
    return value if value is not None else ""


def result_digest(result):
    canonical = json.dumps(result, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _text(value, label, limit=MAX_TEXT, allow_empty=False):
    if not isinstance(value, str) or "\0" in value:
        raise ValueError(f"{label} must be text")
    if not allow_empty and not value.strip():
        raise ValueError(f"{label} must not be empty")
    if len(value) > limit:
        raise ValueError(f"{label} exceeds {limit} characters")
    return value


def _strings(values, label):
    if not isinstance(values, list) or len(values) > 40:
        raise ValueError(f"{label} must be a list of at most 40 strings")
    return [_text(value, f"{label} entry", 4000) for value in values]


def parse_result(message, state):
    """Parse a trailing ``kanban.result.v1`` JSON block.

    Returns ``(result, None)`` on success or ``(None, issue)`` otherwise. The
    caller keeps the original message as an ordinary report in both cases.
    """
    if state != "done":
        return None, "Only an ended (done) run's final result can be adopted."
    if not isinstance(message, str) or not message.strip():
        return None, "No final output available; saved as an ordinary report and not adoptable."
    if len(message.encode("utf-8")) > MAX_MESSAGE_BYTES:
        return None, "Final output is too large to parse; saved as an ordinary report and not adoptable."
    match = re.search(r"```json[ \t]*\r?\n(.*?)\r?\n```\s*$", message, re.S | re.I)
    if not match:
        return None, "No trailing kanban.result.v1 JSON block; saved as an ordinary report and not adoptable."
    try:
        raw = json.loads(match.group(1))
        if not isinstance(raw, dict):
            raise ValueError("Result must be a JSON object")
        if raw.get("schema") != RESULT_SCHEMA:
            raise ValueError(f"schema must be {RESULT_SCHEMA}")
        target_field = raw.get("target_field")
        if not isinstance(target_field, str) or target_field not in FIELDS:
            raise ValueError("target_field is not a supported task text field")
        limit = MAX_TITLE if target_field == "title" else (MAX_MESSAGE_BYTES if target_field == "description" else MAX_TEXT)
        result = {
            "schema": RESULT_SCHEMA,
            "target_field": target_field,
            "summary": _text(raw.get("summary"), "summary", 4000),
            "content": _text(raw.get("content"), "content", limit),
            "evidence": _strings(raw.get("evidence"), "evidence"),
            "open_questions": _strings(raw.get("open_questions"), "open_questions"),
        }
        return result, None
    except (ValueError, TypeError, KeyError) as exc:
        return None, f"Invalid kanban.result.v1 result: {exc}. Saved as an ordinary report and not adoptable."


def adoption_index(tasks, events=()):
    """Read adoption provenance for run lists from normal history records.

    Old runs recorded human adoption under ``agent_phase``/``agent_operation``;
    new runs record ``agent_template_id`` and ``human_action: adopt_result``.
    Only explicit field change rows count; review-only rows are ignored.
    """
    index = {}
    rows = []
    for event in events:
        if event.get("entity_type") != "task":
            continue
        metadata = event.get("metadata") or {}
        legacy = metadata.get("legacy_row") or {}
        merged = {**legacy, **{key: value for key, value in metadata.items() if key != "legacy_row"}}
        payload = event.get("payload") or {}
        rows.append({
            "run_id": merged.get("agent_run_id"),
            "metadata": merged,
            "field": payload.get("field"),
            "time": event.get("time_text") or event.get("occurred_at"),
        })
    for task in tasks:
        for row in task.get("action_log", []):
            merged = dict(row)
            legacy = row.get("legacy_row")
            if isinstance(legacy, dict):
                merged.update(legacy)
            rows.append({
                "run_id": merged.get("agent_run_id"),
                "metadata": merged,
                "field": row.get("field_name"),
                "time": row.get("timestamp"),
            })
    for row in rows:
        run_id = row.get("run_id")
        field = row.get("field")
        metadata = row.get("metadata") or {}
        if not run_id or not field or field in {"Agent result review"} or field in {"status", "progress"}:
            continue
        action = metadata.get("human_action")
        if action not in {"adopt_fields", "adopt_result"} and metadata.get("source") != "agent_result":
            continue
        entry = index.setdefault(run_id, {"adopted_fields": [], "template_id": None, "adopted_at": None})
        if field not in entry["adopted_fields"]:
            entry["adopted_fields"].append(field)
        if metadata.get("agent_template_id"):
            entry["template_id"] = metadata["agent_template_id"]
        if row.get("time"):
            entry["adopted_at"] = row["time"]
    return index


def copy_result(result):
    return copy.deepcopy(result)
