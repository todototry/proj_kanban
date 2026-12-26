#!/usr/bin/env python3
"""Read-only, explicit task selection. Never load the app or write board state."""

import argparse
import copy
import hashlib
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT))
import json_store  # Only pure validation; never call loading/recovery/publication helpers.


STATUSES = ("backlog", "defining", "in_progress", "blocked", "delivering", "archived")
ATTENTION = ("none", "clarify", "align", "solve", "follow_up", "at_risk")
STATUS_ALIASES = {"todo": "defining", "doing": "in_progress", "done": "delivering"}
ATTENTION_ALIASES = {"normal": "none", "unclear": "clarify", "challenge": "solve",
                     "挑战性": "solve", "wait": "follow_up", "hindrance": "follow_up",
                     "阻碍性": "follow_up", "at-risk": "at_risk"}
TASK_FIELDS = ("id", "title", "status", "description", "checks", "parent_id", "priority",
               "progress", "started_at", "deadline", "estimate_hours", "ticket_url",
               "attention_action", "attention_note", "stakeholders", "agreement_note",
               "agreement_reference", "agreement_pending", "updated_at")
HISTORY_FIELDS = {"title", "description", "status", "attention_action", "attention_note",
                  "stress_type", "block_reason", "delivery_risk", "stakeholders",
                  "pain", "value", "keep", "class", "who", "scope", "deliverable",
                  "criteria", "finish", "ship", "approach", "find", "risk", "stuck",
                  "wait", "when", "verify", "fit", "next", "agreement_note",
                  "Agreement alignment", "Work agreement confirmation", "Scope confirmation",
                  "Change", "Trade", "Confirm"}


class SelectionError(ValueError):
    pass


def load_snapshot(path):
    """Verify a stable file/pair without creating backups or recovering a journal."""
    path = Path(path).expanduser().resolve()
    if path.name.startswith(".env"):
        raise SelectionError("Environment files are not board snapshots")
    journal = path.parent / ".pending-transaction.json"
    if journal.exists():
        raise SelectionError("Pending transaction exists; let the normal server recover it, then retry")
    raw = path.read_bytes()
    data = json.loads(raw)
    json_store.validate_state(data)
    history, history_raw = None, None
    history_path = path.parent / "history.json"
    if "history_ref" in data:
        history_raw = history_path.read_bytes()
        history = json.loads(history_raw)
        json_store.validate_pair(data, history)
    if (journal.exists() or raw != path.read_bytes()
            or history_raw is not None and history_raw != history_path.read_bytes()):
        raise SelectionError("Snapshot changed during read; retry without repairing files")
    return data, history, hashlib.sha256(raw).hexdigest()


def normalize(data):
    data = copy.deepcopy(data)
    for project in data["projects"]:
        for task in project.get("tasks", []):
            task["status"] = STATUS_ALIASES.get(task.get("status"), task.get("status", "backlog"))
            if task["status"] not in STATUSES or not isinstance(task.get("checks", {}), dict):
                raise SelectionError(f"Invalid status/checks on {task['id']}")
            task.setdefault("checks", {})
            for old, new in (("keep", "value"), ("finish", "criteria")):
                if new not in task["checks"] and old in task["checks"]:
                    task["checks"][new] = task["checks"][old]
            action = task.get("attention_action") if "attention_action" in task else task.get("stress_type", "normal")
            task["attention_action"] = ("at_risk" if task.get("delivery_risk") is True else
                                        action if action in ATTENTION else ATTENTION_ALIASES.get(action, "at_risk"))
            task["attention_note"] = ((task.get("attention_note") or "") if "attention_note" in task
                                      else task.get("block_reason") or "")
    return data


def project_ids(projects, tokens):
    result = set()
    for token in tokens:
        exact = [p for p in projects if p["id"] == token]
        matches = exact or [p for p in projects if p.get("name", "").casefold() == token.casefold()]
        if len(matches) != 1:
            raise SelectionError(f"Unknown or ambiguous project {token!r}; use --list-projects and IDs")
        result.add(matches[0]["id"])
    return result


def today_ids(project):
    plate = project.get("plate") or {}
    if plate.get("closed"):
        return set()
    return {e.get("task_id") for e in plate.get("entries", []) if e.get("active")}


def summary(task):
    return {key: task.get(key) for key in ("id", "title", "status", "parent_id")}


def select(data, args):
    projects = data["projects"]
    requested_projects = project_ids(projects, args.project)
    rows = [(p, t) for p in projects for t in p.get("tasks", [])]
    known = {t["id"] for _, t in rows}
    for token in [*args.task, *args.exclude_task]:
        if token not in known:
            raise SelectionError(f"Unknown task ID {token!r}")
    explicit = set(args.task)
    archived_allowed = args.include_archived or "archived" in args.status

    def allowed_archive(task):
        return task["status"] != "archived" or archived_allowed or task["id"] in explicit

    selected = []
    for project, task in rows:
        if (requested_projects and project["id"] not in requested_projects
                or explicit and task["id"] not in explicit
                or args.status and task["status"] not in args.status
                or args.attention and task["attention_action"] not in args.attention
                or args.priority and task.get("priority", 2) not in args.priority
                or args.today and task["id"] not in today_ids(project)
                or args.top_level and task.get("parent_id")
                or not allowed_archive(task)):
            continue
        if args.title and args.title.casefold() not in task.get("title", "").casefold():
            continue
        text = json.dumps({k: task.get(k) for k in ("title", "description", "checks", "attention_note")}, ensure_ascii=False)
        if args.query and args.query.casefold() not in text.casefold():
            continue
        selected.append((project, task))
    base_ids = {t["id"] for _, t in selected}
    if args.children:
        selected = [(p, t) for p, t in rows if t["id"] in base_ids
                    or t.get("parent_id") in base_ids and allowed_archive(t)]
    selected = [(p, t) for p, t in selected if t["id"] not in args.exclude_task]
    if not selected:
        raise SelectionError("No tasks match the requested scope; do not widen it automatically")
    if args.offset >= len(selected):
        raise SelectionError("Offset is outside the selected scope")
    return selected


def relevant_history(task, history):
    if history is not None:
        events = [e for e in history["events"] if e.get("entity_type") == "task" and e.get("entity_id") == task["id"]]
        return [{k: e.get(k) for k in ("id", "sequence", "project_id", "event_type", "occurred_at", "time_text", "payload")}
                for e in events if e.get("event_type") == "alignment_recorded"
                or e.get("payload", {}).get("field") in HISTORY_FIELDS]
    return [{"source": f"action_log/{i}", **row} for i, row in enumerate(task.get("action_log", []))
            if row.get("field_name") in HISTORY_FIELDS]


def history_index(rows):
    """Expose evidence locations/counts, never pretend an index is reviewed evidence."""
    fields = {}
    for row in rows:
        field = row.get("payload", {}).get("field", row.get("field_name", "alignment"))
        fields.setdefault(field, []).append(row.get("id", row.get("source")))
    return {"total": len(rows), "fields": {key: {"count": len(ids), "references": ids}
                                             for key, ids in fields.items()}}


def report(data, history, fingerprint, args):
    normalized = normalize(data)
    selected = select(normalized, args)
    batch = selected[args.offset:args.offset + args.limit]
    warnings = ["Read-only file snapshot; no API calls, migrations, backups or writes.",
                "History timestamps are recording evidence, not proof of communication or acceptance."]
    if not args.history and not args.history_field:
        warnings.append("History index only, not reviewed evidence. Use --history-field for targeted complete records or --history for all relevant records.")
    if history is None:
        warnings.append("Legacy snapshot: only embedded action_log is available; other historical sources may be absent.")
    output = {"source_sha256": fingerprint, "read_only": True,
              "history_source": "split" if history is not None else "legacy",
              "scope": {"total": len(selected), "offset": args.offset, "batch_size": len(batch),
                        "remaining": len(selected) - args.offset - len(batch),
                        "next_offset": args.offset + len(batch) if args.offset + len(batch) < len(selected) else None,
                        "filters": {k: getattr(args, k) for k in ("project", "task", "status", "attention", "priority",
                                   "today", "title", "query", "top_level", "children", "include_archived", "exclude_task")},
                        "selected": [{"project_id": p["id"], **summary(t)} for p, t in selected]},
              "warnings": warnings, "tasks": []}
    originals = {t["id"]: t for p in data["projects"] for t in p.get("tasks", [])}
    for project, task in batch:
        relatives = project.get("tasks", [])
        parent = next((t for t in relatives if t["id"] == task.get("parent_id")), None)
        links = {s.get("stakeholder_id") for s in task.get("stakeholders", []) or []}
        fields = TASK_FIELDS if args.full else ("id", "title", "status", "description", "checks", "parent_id",
                                               "priority", "attention_action", "attention_note", "stakeholders")
        record = {"project_id": project["id"], "project_name": project.get("name"),
                  "current": {k: task.get(k) for k in fields if k in task},
                  "context_only": {"parent": ({k: parent.get(k) for k in TASK_FIELDS} if args.full else summary(parent)) if parent else None,
                                   "children": [summary(t) for t in relatives if t.get("parent_id") == task["id"]],
                                   "siblings": [summary(t) for t in relatives if parent and t.get("parent_id") == parent["id"] and t["id"] != task["id"]],
                                   "linked_stakeholders": [{k: s.get(k) for k in ("id", "name", "role", "notes")}
                                                            for s in project.get("stakeholders", []) if s.get("id") in links]}}
        original = originals[task["id"]]
        differences = {k: original.get(k) for k in fields if original.get(k) != task.get(k)}
        if differences:
            record["original_differences"] = differences
        rows = relevant_history(original, history)
        record["history_index"] = history_index(rows)
        if args.history or args.history_field:
            record["history"] = [row for row in rows if not args.history_field
                                 or row.get("payload", {}).get("field", row.get("field_name")) in args.history_field]
            record["history_coverage"] = {"total_relevant": len(rows), "included": len(record["history"]),
                                          "fields": args.history_field or "all_relevant"}
        output["tasks"].append(record)
    return output


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--board", type=Path, default=ROOT / "data.json", help="Existing local board snapshot")
    p.add_argument("--list-projects", action="store_true", help="List project IDs, names and counts only")
    p.add_argument("--all", action="store_true", help="Explicitly select all non-archived tasks, subject to filters")
    p.add_argument("--project", action="append", default=[], help="Exact project ID or unique name; repeatable")
    p.add_argument("--task", action="append", default=[], help="Exact task ID; repeatable")
    p.add_argument("--status", action="append", choices=STATUSES, default=[])
    p.add_argument("--attention", action="append", choices=ATTENTION, default=[])
    p.add_argument("--priority", action="append", type=int, choices=range(4), default=[], help="0 Very high, 1 High, 2 Medium, 3 Low")
    p.add_argument("--today", action="store_true", help="Only active references in open Today Plates")
    p.add_argument("--title", help="Case-insensitive title substring")
    p.add_argument("--query", help="Case-insensitive substring in title, description, checks or Attention note")
    p.add_argument("--top-level", action="store_true", help="Filter base selection to parentless tasks")
    p.add_argument("--children", action="store_true", help="Expand filtered selection to direct children before exclusions")
    p.add_argument("--include-archived", action="store_true")
    p.add_argument("--exclude-task", action="append", default=[])
    p.add_argument("--history", action="store_true", help="Include all relevant available field/alignment history for the batch")
    p.add_argument("--history-field", action="append", choices=sorted(HISTORY_FIELDS), default=[],
                   help="Include ALL available records for this field; repeat for aliases (no latest-N truncation)")
    p.add_argument("--full", action="store_true", help="Include operational details and full parent context; default is compact")
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--limit", type=int, default=20, help="Read batch size, not a mandatory chat page size; manifest remains complete (1-50)")
    return p


def main(argv=None):
    p = parser()
    args = p.parse_args(argv)
    if args.offset < 0 or not 1 <= args.limit <= 50:
        p.error("--offset must be nonnegative; --limit must be 1-50")
    if not (args.list_projects or args.all or args.project or args.task or args.status or args.attention
            or args.priority or args.today or args.title or args.query):
        p.error("Provide an explicit scope, --all or --list-projects")
    try:
        data, history, fingerprint = load_snapshot(args.board)
        if args.list_projects:
            result = {"read_only": True, "projects": [{"id": p["id"], "name": p.get("name"),
                      "task_count": len(p.get("tasks", []))} for p in data["projects"]]}
        else:
            result = report(data, history, fingerprint, args)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print(f"Task selection refused: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
