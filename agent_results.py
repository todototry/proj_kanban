"""Strict ``kanban.result.v2`` contract (with read-only v1 compatibility) and task field helpers.

A run's final assistant message may end with a single JSON code block containing
the shared result contract. Only that explicit block can be adopted. Ordinary
prose, partial output and legacy ``KANBAN_RESULT_V1`` blocks remain readable as a
plain report and are never guessed into field content.
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re

RESULT_SCHEMA = "kanban.result.v2"
LEGACY_RESULT_SCHEMA = "kanban.result.v1"
TEXT_CHECKS = {
    "pain", "value", "scope", "deliverable", "criteria", "who", "ship",
    "approach", "find", "risk", "stuck", "wait", "when", "verify", "fit", "next",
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
    "wait": "Real dependencies and required external input",
    "when": "Follow-up date for the dependency owner",
    "verify": "Observed verification and unverified items",
    "fit": "How well the output matches the goal",
    "next": "Next step that needs a human decision",
}
ARTIFACT_KINDS = (
    "commit", "file", "test_result", "benchmark", "dataset", "report",
    "metric", "command", "note", "link", "other",
)
MAX_MESSAGE_BYTES = 100_000
MAX_TEXT = 16_000
MAX_TITLE = 200
MAX_FOOTER = 4000


def agent_record(existing, content, run_id, when):
    """Prepend a dated Agent result record to a task description, newest first."""
    header = f"### Agent result · {when} · {run_id}"
    entry = f"{header}\n{content.strip()}"
    old = existing if isinstance(existing, str) else ""
    return entry + ("\n\n" + old if old.strip() else "")


def field_value(task, field):
    if not isinstance(task, dict):
        return ""
    if field == "dependency":
        field = "wait"
    if field in TEXT_CHECKS:
        checks = task.get("checks") if isinstance(task.get("checks"), dict) else {}
        value = checks.get(field, "")
        if field == "wait" and (value is None or value == ""):
            value = checks.get("dependency", "")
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


def _strings(values, label, max_items=40, max_len=4000):
    if not isinstance(values, list) or len(values) > max_items:
        raise ValueError(f"{label} must be a list of at most {max_items} strings")
    return [_text(value, f"{label} entry", max_len) for value in values]


def _finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def normalize_artifact(raw):
    """Validate one artifact and normalize unknown/missing kinds to ``other``."""
    if not isinstance(raw, dict):
        raise ValueError("artifact must be an object")
    raw_kind = raw.get("kind")
    kind_value = raw_kind.strip() if isinstance(raw_kind, str) else ""
    if kind_value in ARTIFACT_KINDS:
        kind, normalized_raw_kind = kind_value, None
    else:
        kind = "other"
        normalized_raw_kind = None
        if isinstance(raw_kind, str) and raw_kind.strip():
            normalized_raw_kind = raw_kind.strip()[:40]
        elif raw_kind is not None and not isinstance(raw_kind, str):
            normalized_raw_kind = str(raw_kind)[:40]

    subtype_value = raw.get("subtype", "")
    if subtype_value is None:
        subtype_value = ""
    if not isinstance(subtype_value, str) or "\0" in subtype_value:
        raise ValueError("artifact subtype must be text")
    subtype = subtype_value.strip()
    if len(subtype) > 60:
        raise ValueError("artifact subtype exceeds 60 characters")

    location_value = raw.get("location", "")
    if location_value is None:
        location_value = ""
    if not isinstance(location_value, str) or "\0" in location_value:
        raise ValueError("artifact location must be text")
    if len(location_value) > 1000:
        raise ValueError("artifact location exceeds 1000 characters")

    summary_value = raw.get("summary", "")
    if summary_value is None:
        summary_value = ""
    if not isinstance(summary_value, str) or "\0" in summary_value:
        raise ValueError("artifact summary must be text")
    if len(summary_value) > 1000:
        raise ValueError("artifact summary exceeds 1000 characters")

    label_value = raw.get("label")
    if label_value is None or (isinstance(label_value, str) and not label_value.strip()):
        label_value = location_value if location_value.strip() else kind
    if not isinstance(label_value, str) or "\0" in label_value:
        raise ValueError("artifact label must be text")
    label = label_value.strip()
    if not label:
        raise ValueError("artifact label must not be empty")
    if len(label) > 200:
        raise ValueError("artifact label exceeds 200 characters")

    metrics_raw = raw.get("metrics", [])
    if metrics_raw is None:
        metrics_raw = []
    if not isinstance(metrics_raw, list) or len(metrics_raw) > 20:
        raise ValueError("artifact metrics must be a list of at most 20 items")
    metrics = []
    for index, item in enumerate(metrics_raw, 1):
        if not isinstance(item, dict):
            raise ValueError(f"artifact metrics[{index}] must be an object")
        name = _text(item.get("name"), f"artifact metrics[{index}].name", 80)
        value = item.get("value")
        if isinstance(value, bool) or value is None:
            raise ValueError(f"artifact metrics[{index}].value must be a finite number or text")
        if isinstance(value, (int, float)):
            if not _finite_number(value):
                raise ValueError(f"artifact metrics[{index}].value must be finite")
        elif isinstance(value, str):
            value = _text(value, f"artifact metrics[{index}].value", 200, allow_empty=True)
        else:
            raise ValueError(f"artifact metrics[{index}].value must be a finite number or text")
        unit_value = item.get("unit", "")
        if unit_value is None:
            unit_value = ""
        if not isinstance(unit_value, str) or "\0" in unit_value:
            raise ValueError(f"artifact metrics[{index}].unit must be text")
        if len(unit_value) > 40:
            raise ValueError(f"artifact metrics[{index}].unit exceeds 40 characters")
        metrics.append({"name": name, "value": value, "unit": unit_value})

    tags = _strings(raw.get("tags", []) if raw.get("tags") is not None else [], "artifact tags", 10, 60)
    attrs_raw = raw.get("attrs", {})
    if attrs_raw is None:
        attrs_raw = {}
    if not isinstance(attrs_raw, dict) or len(attrs_raw) > 20:
        raise ValueError("artifact attrs must be an object with at most 20 entries")
    attrs = {}
    for key, value in attrs_raw.items():
        if not isinstance(key, str) or "\0" in key:
            raise ValueError("artifact attrs keys must be text")
        if value is None or isinstance(value, (str, bool)):
            attrs[key] = value
        elif isinstance(value, (int, float)):
            if not _finite_number(value):
                raise ValueError("artifact attrs numbers must be finite")
            attrs[key] = value
        else:
            raise ValueError("artifact attrs values must be string, number, boolean or null")

    return {
        "kind": kind,
        "subtype": subtype,
        "label": label,
        "location": location_value,
        "summary": summary_value,
        "metrics": metrics,
        "tags": tags,
        "attrs": attrs,
        "raw_kind": normalized_raw_kind,
    }


def parse_result_v2(raw):
    """Parse and validate a decoded ``kanban.result.v2`` object."""
    try:
        if not isinstance(raw, dict):
            raise ValueError("Result must be a JSON object")
        if raw.get("schema") != RESULT_SCHEMA:
            raise ValueError(f"schema must be {RESULT_SCHEMA}")
        summary = _text(raw.get("summary"), "summary", 4000)
        evidence = _strings(raw.get("evidence", []) if raw.get("evidence") is not None else [], "evidence")
        open_questions = _strings(raw.get("open_questions", []) if raw.get("open_questions") is not None else [], "open_questions")
        proposals_raw = raw.get("field_proposals", [])
        if not isinstance(proposals_raw, list):
            raise ValueError("field_proposals must be a list")
        if len(proposals_raw) > 30:
            raise ValueError("field_proposals may contain at most 30 items")
        proposals = []
        seen = set()
        for index, item in enumerate(proposals_raw, 1):
            if not isinstance(item, dict):
                raise ValueError(f"field_proposals[{index}] must be an object")
            field = item.get("field")
            if field == "class":
                raise ValueError("field 'class' is human-only")
            if field == "dependency":
                raise ValueError("field 'dependency' is not supported in kanban.result.v2; use 'wait'")
            if not isinstance(field, str) or field not in FIELDS:
                raise ValueError(f"field_proposals[{index}].field is not a supported task field")
            if field in seen:
                raise ValueError(f"duplicate field_proposals field '{field}'; deduplicate proposals")
            seen.add(field)
            limit = MAX_TITLE if field == "title" else MAX_TEXT
            content = _text(item.get("content"), f"field_proposals[{index}].content", limit)
            reason = _text(item.get("reason"), f"field_proposals[{index}].reason", 2000)
            item_evidence = _strings(item.get("evidence", []) if item.get("evidence") is not None else [],
                                     f"field_proposals[{index}].evidence")
            proposals.append({
                "field": field,
                "content": content,
                "reason": reason,
                "evidence": item_evidence,
            })
        artifacts_raw = raw.get("artifacts", [])
        if not isinstance(artifacts_raw, list):
            raise ValueError("artifacts must be a list")
        if len(artifacts_raw) > 30:
            raise ValueError("artifacts may contain at most 30 items")
        artifacts = []
        for index, item in enumerate(artifacts_raw, 1):
            try:
                artifacts.append(normalize_artifact(item))
            except (ValueError, TypeError, KeyError) as exc:
                raise ValueError(f"artifacts[{index}]: {exc}") from exc
        if not proposals and not artifacts:
            raise ValueError("at least one field proposal or artifact is required")
        return {
            "schema": RESULT_SCHEMA,
            "summary": summary,
            "field_proposals": proposals,
            "artifacts": artifacts,
            "evidence": evidence,
            "open_questions": open_questions,
        }, None
    except (ValueError, TypeError, KeyError) as exc:
        return None, f"Invalid kanban.result.v2 result: {exc}. Saved as an ordinary report and not adoptable."


def parse_result_v1(raw):
    """Parse a legacy ``kanban.result.v1`` object into the unified internal shape."""
    try:
        if not isinstance(raw, dict):
            raise ValueError("Result must be a JSON object")
        if raw.get("schema") != LEGACY_RESULT_SCHEMA:
            raise ValueError(f"schema must be {LEGACY_RESULT_SCHEMA}")
        target_field = raw.get("target_field")
        if target_field == "class":
            raise ValueError("field 'class' is human-only")
        if target_field == "dependency":
            target_field = "wait"
        if not isinstance(target_field, str) or target_field not in FIELDS:
            raise ValueError("target_field is not a supported task text field")
        limit = MAX_TITLE if target_field == "title" else (MAX_MESSAGE_BYTES if target_field == "description" else MAX_TEXT)
        summary = _text(raw.get("summary"), "summary", 4000)
        content = _text(raw.get("content"), "content", limit)
        evidence = _strings(raw.get("evidence", []) if raw.get("evidence") is not None else [], "evidence")
        open_questions = _strings(raw.get("open_questions", []) if raw.get("open_questions") is not None else [], "open_questions")
        return {
            "schema": LEGACY_RESULT_SCHEMA,
            "summary": summary,
            "field_proposals": [{
                "field": target_field,
                "content": content,
                "reason": "",
                "evidence": copy.deepcopy(evidence),
            }],
            "artifacts": [],
            "evidence": evidence,
            "open_questions": open_questions,
        }, None
    except (ValueError, TypeError, KeyError) as exc:
        return None, f"Invalid kanban.result.v1 result: {exc}. Saved as an ordinary report and not adoptable."


def parse_result(message, state):
    """Parse a trailing v2 (or legacy v1) JSON block from a finished run.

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
        return None, "No trailing kanban.result.v2 (or legacy v1) JSON block; saved as an ordinary report and not adoptable."
    try:
        raw = json.loads(match.group(1))
    except ValueError as exc:
        return None, f"Invalid result JSON: {exc}. Saved as an ordinary report and not adoptable."
    if not isinstance(raw, dict):
        return None, "Invalid kanban.result.v2 result: Result must be a JSON object. Saved as an ordinary report and not adoptable."
    schema = raw.get("schema")
    if schema == LEGACY_RESULT_SCHEMA:
        return parse_result_v1(raw)
    if schema != RESULT_SCHEMA:
        return None, (f"Invalid kanban.result.v2 result: schema must be {RESULT_SCHEMA} "
                      f"(legacy {LEGACY_RESULT_SCHEMA} is also readable). Saved as an ordinary report and not adoptable.")
    return parse_result_v2(raw)


def normalize_decision(decision, result=None):
    """Return a v2-shaped decision read model, normalizing legacy v1 decisions."""
    if not isinstance(decision, dict) or not decision:
        return None
    normalized = copy.deepcopy(decision)
    status = normalized.get("status")
    if isinstance(normalized.get("fields"), dict) or isinstance(normalized.get("artifacts"), dict):
        normalized["status"] = status or "pending"
        if not isinstance(normalized.get("fields"), dict):
            normalized["fields"] = {}
        if not isinstance(normalized.get("artifacts"), dict):
            normalized["artifacts"] = {}
        return normalized
    field = normalized.get("field") or normalized.get("target_field")
    fields = {}
    artifacts = {}
    if status == "adopted" and field:
        fields[field] = {
            "status": "adopted",
            "at": normalized.get("at"),
            "result_hash": normalized.get("result_hash"),
        }
    elif status not in {"adopted", "dismissed", "partially_adopted", "pending"}:
        if field:
            status = "adopted"
            fields[field] = {"status": "adopted", "at": normalized.get("at"),
                             "result_hash": normalized.get("result_hash")}
        else:
            status = "dismissed" if status == "dismissed" else status or "pending"
    if not status:
        status = "adopted" if field else "pending"
    normalized["status"] = status
    normalized["fields"] = fields
    normalized["artifacts"] = artifacts
    normalized.pop("field", None)
    normalized.pop("target_field", None)
    normalized.pop("template_id", None)
    normalized.pop("template_label", None)
    normalized.pop("result_schema", None)
    if normalized.get("schema") is None and result:
        normalized["schema"] = result.get("schema")
    return normalized


def decision_adopted_fields(decision):
    decision = normalize_decision(decision)
    if not decision:
        return []
    fields = decision.get("fields") or {}
    return [field for field, entry in fields.items()
            if isinstance(entry, dict) and entry.get("status") == "adopted"]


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
            if row.get("_history_event") == "artifact_adopted":
                continue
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
