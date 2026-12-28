#!/usr/bin/env python3
"""Compact API reads and approved, history-verified task reorganization. No board file I/O."""

import argparse
import copy
from datetime import date, timedelta
import hashlib
import json
from pathlib import Path
import re
import sys
import urllib.parse
import urllib.request


CHECKS = {"pain", "value", "who", "scope", "deliverable", "criteria", "ship", "approach",
          "find", "risk", "stuck", "wait", "verify", "fit", "next"}
FIELDS = {"title", "description", "attention_note"} | {"checks." + k for k in CHECKS}
TECHNICAL = {"updated_at", "action_log", "history_summary", "agreement_reference", "agreement_pending",
             "agreement_receipt", "scope_initial", "scope_reference", "scope_pending", "resume_stage"}
STATUSES = {"backlog", "defining", "in_progress", "blocked", "delivering", "archived"}
PARENT_FIELDS = {"parent_id", "Subtask moved in", "Subtask moved out"}
WARNINGS = ["API reads/writes may create normal backups or persist migrations.",
            "Client preflight is NOT atomic; avoid concurrent editing. Multi-step apply is NOT atomic.",
            "Reparent/create may reorder siblings; exact date effects require approval.",
            "Apply requires explicit split history; never migrates, deletes, archives or confirms alignment."]


class ReorgError(ValueError):
    pass


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def identity(value, reference=False):
    text = value[1:] if reference and isinstance(value, str) and value.startswith("$") else value
    if not isinstance(text, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", text):
        raise ReorgError("Expected a safe nonempty ID (or $create_operation reference)")
    return value


def valid_text(field, value):
    limit = 200 if field == "title" else 500 if field == "attention_note" else 4000
    if (not isinstance(value, str) or len(value) > limit or value != value.strip()
            or field == "title" and not value):
        raise ReorgError("Invalid text/length: " + field)


def edits(changes, allowed):
    if not isinstance(changes, dict) or not changes or set(changes) - allowed:
        raise ReorgError("Expected explicit allowed field changes")
    for field, edit in changes.items():
        if not isinstance(edit, dict) or set(edit) != {"before", "after"}:
            raise ReorgError("Each field needs exact before/after")
        if field in FIELDS:
            if not isinstance(edit["before"], str):
                raise ReorgError("Text originals must be exact strings")
            valid_text(field, edit["after"])
        else:
            for value in edit.values():
                if value is not None:
                    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                        raise ReorgError("Date effects must be YYYY-MM-DD or null")


def validate_plan(plan):
    if (not isinstance(plan, dict) or set(plan) != {"version", "plan_id", "operations"}
            or type(plan["version"]) is not int or plan["version"] != 1):
        raise ReorgError("Expected version 1, plan_id, operations only")
    identity(plan["plan_id"])
    if not isinstance(plan["operations"], list) or not 1 <= len(plan["operations"]) <= 50:
        raise ReorgError("Expected 1-50 operations")
    seen, creates = set(), {}
    for op in plan["operations"]:
        if not isinstance(op, dict):
            raise ReorgError("Operation must be an object")
        common = {"id", "kind", "project_id"}
        kind = op.get("kind")
        extra = {"create": {"body"}, "patch": {"task_id", "changes"},
                 "reparent": {"task_id", "before_parent_id", "after_parent_id", "status"}}
        if kind not in extra or set(op) - {"effects"} != common | extra[kind]:
            raise ReorgError("Only exact create/patch/reparent operations are supported")
        oid = identity(op["id"])
        pid = identity(op["project_id"])
        if oid in seen:
            raise ReorgError("Duplicate operation ID")
        if kind != "create":
            identity(op["task_id"], True)
        for ref in [op.get("task_id"), op.get("after_parent_id"),
                    *(effect.get("task_id") for effect in op.get("effects", []) if isinstance(effect, dict))]:
            if ref is None:
                continue
            identity(ref, True)
            if ref.startswith("$") and creates.get(ref[1:]) != pid:
                raise ReorgError("References must name earlier creates in the same project")
        if kind == "create":
            body = op["body"]
            if (not isinstance(body, dict) or not {"title", "status"}.issubset(body)
                    or set(body) - {"title", "status", "description", "attention_note", "checks"}
                    or body["status"] not in {"backlog", "defining"}):
                raise ReorgError("Create requires explicit backlog/defining status, title and supported text only")
            for field in {"title", "description", "attention_note"} & set(body):
                valid_text(field, body[field])
            if not isinstance(body.get("checks", {}), dict) or set(body.get("checks", {})) - CHECKS:
                raise ReorgError("Unsupported create checks")
            for key, value in body.get("checks", {}).items():
                valid_text("checks." + key, value)
            creates[oid] = pid
        elif kind == "patch":
            edits(op["changes"], FIELDS)
        else:
            if op["status"] not in STATUSES:
                raise ReorgError("Reparent needs exact current status")
            if op["before_parent_id"] is not None:
                identity(op["before_parent_id"], True)
                ref = op["before_parent_id"]
                if ref.startswith("$") and creates.get(ref[1:]) != pid:
                    raise ReorgError("Unknown old parent reference")
        effects = op.get("effects", [])
        if not isinstance(effects, list):
            raise ReorgError("effects must be a list")
        effect_ids = set()
        for effect in effects:
            if not isinstance(effect, dict) or set(effect) != {"task_id", "changes"}:
                raise ReorgError("Effects need task_id and exact date changes")
            if effect["task_id"] in effect_ids:
                raise ReorgError("Duplicate effect task")
            effect_ids.add(effect["task_id"])
            edits(effect["changes"], {"started_at", "deadline"})
        seen.add(oid)
    return plan


def selected_operations(plan, approvals, required=False):
    validate_plan(plan)
    if required and not approvals:
        raise ReorgError("Apply requires explicit --approve OPERATION for actual user-approved operations")
    selected = set(approvals or [op["id"] for op in plan["operations"]])
    if selected - {op["id"] for op in plan["operations"]}:
        raise ReorgError("Unknown approval ID")
    result = [op for op in plan["operations"] if op["id"] in selected]
    for op in result:
        refs = [op.get("task_id"), op.get("before_parent_id"), op.get("after_parent_id"),
                *(e["task_id"] for e in op.get("effects", []))]
        if any(isinstance(ref, str) and ref.startswith("$") and ref[1:] not in selected for ref in refs):
            raise ReorgError("Referenced create must also be explicitly approved; approval is never expanded")
    return result


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class BoardAPI:
    def __init__(self, base):
        url = urllib.parse.urlsplit(base)
        if (url.scheme not in {"http", "https"} or url.hostname not in {"127.0.0.1", "localhost", "::1"}
                or url.username or url.password or url.query or url.fragment or url.path not in {"", "/"}):
            raise ReorgError("Expected credential-free loopback HTTP(S) origin")
        try:
            url.port
        except ValueError as exc:
            raise ReorgError("Invalid API port") from exc
        self.base = base.rstrip("/")
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(self, method, path, body=None, request_id=None):
        headers = {"Accept": "application/json"}
        if body is not None:
            headers.update({"Content-Type": "application/json", "X-Mutation-ID": request_id})
        req = urllib.request.Request(self.base + path, method=method, headers=headers,
                                     data=canonical(body).encode() if body is not None else None)
        with self.opener.open(req, timeout=20) as response:
            raw = response.read(32 * 1024 * 1024 + 1)
        if len(raw) > 32 * 1024 * 1024:
            raise ReorgError("API response exceeds 32 MiB")
        return json.loads(raw)


def history(api, params, max_pages=200):
    rows, cursor, marker = [], None, None
    for _ in range(max_pages):
        query = {**params, "limit": 500}
        if cursor is not None:
            query["before"] = cursor
        page = api.request("GET", "/api/history?" + urllib.parse.urlencode(query))
        current = (page["store_id"], page["revision"])
        if marker is not None and marker != current:
            raise ReorgError("History changed during pagination; retry the read")
        marker = current
        rows.extend(page["events"])
        next_cursor = page.get("next_before")
        if next_cursor is None:
            return {"events": rows, "complete": True, "next_before": None, "store_id": marker[0]}
        if type(next_cursor) is not int or next_cursor < 1 or cursor is not None and next_cursor >= cursor:
            raise ReorgError("History cursor did not advance")
        cursor = next_cursor
    return {"events": rows, "complete": False, "next_before": cursor, "store_id": marker[0]}


def request_events(api, op, rid, task_id=None):
    params = {"entity_type": "task", "project_id": op["project_id"]}
    if task_id is not None:
        params["entity_id"] = task_id
    page = history(api, params)
    if not page["complete"]:
        raise ReorgError("History scan limit reached; cannot establish request identity")
    return [e for e in page["events"] if e.get("entity_type") == "task"
            and e.get("project_id") == op["project_id"]
            and (task_id is None or e.get("entity_id") == task_id)
            and e.get("metadata", {}).get("request_id") == rid]


def tasks(state):
    result = {}
    for project in state["projects"]:
        for task in project.get("tasks", []):
            if task["id"] in result:
                raise ReorgError("Duplicate task identity")
            result[task["id"]] = (project, task)
    return result


def locate(state, pid, tid):
    item = tasks(state).get(tid)
    if item is None or item[0]["id"] != pid:
        raise ReorgError("Task missing or transferred: " + tid)
    return item


def resolve(ref, mapping):
    if isinstance(ref, str) and ref.startswith("$"):
        if ref[1:] not in mapping:
            raise ReorgError("Created task identity is unresolved: " + ref)
        return mapping[ref[1:]]
    return ref


def field_value(task, field):
    if field.startswith("checks."):
        return task.get("checks", {}).get(field.split(".", 1)[1], "")
    if field in {"parent_id", "started_at", "deadline"}:
        return task.get(field) or None
    return task.get(field, "")


def set_field(task, field, value):
    if field.startswith("checks."):
        task.setdefault("checks", {})[field.split(".", 1)[1]] = value
    else:
        task[field] = value


def expected_changes(op, mapping):
    if op["kind"] == "patch":
        return op["changes"]
    if op["kind"] == "reparent":
        return {"parent_id": {"before": resolve(op["before_parent_id"], mapping),
                              "after": resolve(op["after_parent_id"], mapping)}}
    return {"title": {"before": "", "after": op["body"]["title"]},
            "status": {"before": "", "after": op["body"]["status"]},
            **{"checks." + k: {"before": "", "after": v} for k, v in op["body"].get("checks", {}).items() if v}}


def effect_changes(op, mapping):
    return {resolve(e["task_id"], mapping): e["changes"] for e in op.get("effects", [])}


def simulate_dates(before, after):
    """Mirror only pure schedule rollups/finish-to-start effects, never import or run the app."""
    old = {t["id"]: t for t in before.get("tasks", [])}
    new = after.get("tasks", [])
    affected = set()
    for task in new:
        previous = old.get(task["id"], {})
        if any(previous.get(k) != task.get(k) for k in ("parent_id", "started_at", "deadline")) or not previous:
            affected.update(filter(None, [task["id"], previous.get("parent_id"), task.get("parent_id")]))

    def rollup(ids, previous_tasks):
        for parent in new:
            children = [t for t in new if t.get("parent_id") == parent["id"]]
            if parent["id"] not in ids or not children:
                continue
            starts = sorted(t["started_at"] for t in children if t.get("started_at"))
            ends = sorted(t["deadline"] for t in children if t.get("deadline"))
            was_dated = any(t.get("parent_id") == parent["id"] and (t.get("started_at") or t.get("deadline")) for t in previous_tasks)
            if starts or ends or was_dated:
                parent.update(started_at=starts[0] if starts else None, deadline=ends[-1] if ends else None)

    rollup(affected, old.values())
    by_id = {t["id"]: t for t in new}
    for _ in range(len(new) + 1):
        iteration_before = copy.deepcopy(new)
        shifted = set()
        for task in new:
            predecessors = [by_id[i] for i in task.get("predecessor_ids", []) if i in by_id and by_id[i].get("deadline")]
            if not predecessors or not task.get("started_at") or not task.get("deadline"):
                continue
            latest = max(date.fromisoformat(t["deadline"]) for t in predecessors)
            begin, end = date.fromisoformat(task["started_at"]), date.fromisoformat(task["deadline"])
            if begin > latest or end < begin:
                continue
            delta = latest + timedelta(days=1) - begin
            for item in [task, *(t for t in new if t.get("parent_id") == task["id"])]:
                for key in ("started_at", "deadline"):
                    if item.get(key):
                        item[key] = (date.fromisoformat(item[key]) + delta).isoformat()
                shifted.add(item["id"])
                if item.get("parent_id"):
                    shifted.add(item["parent_id"])
        rollup(shifted, iteration_before)
        if not shifted:
            break
    else:
        raise ReorgError("Schedule dependency cycle or unstable date effects")
    return {t["id"]: {k: {"before": old.get(t["id"], {}).get(k) or None, "after": t.get(k) or None}
                       for k in ("started_at", "deadline") if (old.get(t["id"], {}).get(k) or None) != (t.get(k) or None)}
            for t in new if any((old.get(t["id"], {}).get(k) or None) != (t.get(k) or None) for k in ("started_at", "deadline"))}


def preflight(state, op, mapping):
    pid, kind = op["project_id"], op["kind"]
    projects = [p for p in state["projects"] if p["id"] == pid]
    if len(projects) != 1:
        raise ReorgError("Unknown/duplicated project")
    project = projects[0]
    old_project = copy.deepcopy(project)
    tid = mapping.get(op["id"]) if kind == "create" else resolve(op["task_id"], mapping)
    if kind == "create":
        if tid is not None:
            _, task = locate(state, pid, tid)
            if not create_matches(task, op):
                raise ReorgError("Previously created task changed; do not create another")
            return state
        tid = "$" + op["id"]
        mapping[op["id"]] = tid
        project.setdefault("tasks", []).append({"id": tid, "parent_id": None, "started_at": None,
                                                "deadline": None, "checks": {}, **copy.deepcopy(op["body"])})
    else:
        _, task = locate(state, pid, tid)
        changes = expected_changes(op, mapping)
        if kind == "reparent" and task.get("status") != op["status"]:
            raise ReorgError("Task status changed; reparent must preserve its exact status")
        for field, edit in changes.items():
            if field_value(task, field) not in (edit["before"], edit["after"]):
                raise ReorgError("Original changed; re-confirm " + tid + ":" + field)
        pending = any(field_value(task, k) != v["after"] for k, v in changes.items())
        if not pending:
            return state
        if task.get("status") == "in_progress" and not task.get("started_at"):
            raise ReorgError("Server would initialize an unapproved Start date")
        if kind == "reparent":
            parent_id = changes["parent_id"]["after"]
            if parent_id:
                _, parent = locate(state, pid, parent_id)
                if parent_id == tid or parent.get("parent_id") or any(t.get("parent_id") == tid for t in project["tasks"]):
                    raise ReorgError("Only one-level same-project nesting; move children off first")
            family = {tid, task.get("parent_id"), parent_id}
            family.update(t["id"] for t in project["tasks"] if t.get("parent_id") in family - {None})
            plate = project.get("plate") or {}
            if not plate.get("closed") and any(e.get("active") and e.get("task_id") in family for e in plate.get("entries", [])):
                raise ReorgError("Related Today entries require separate handling before reparent")
        for field, edit in changes.items():
            set_field(task, field, edit["after"])
    actual_effects = simulate_dates(old_project, project)
    if actual_effects != effect_changes(op, mapping):
        raise ReorgError("Date effects differ from explicit approved effects: " + canonical(actual_effects))
    return state


def create_matches(task, op):
    body = op["body"]
    return (task.get("status") == body["status"] and task.get("priority", 2) == 2 and task.get("progress", 0) == 0
            and all(field_value(task, key) == value for key, value in body.items() if key != "checks")
            and all(task.get("checks", {}).get(k, "") == v for k, v in body.get("checks", {}).items()))


def creation_defaults_match(task, op):
    """New records must not silently acquire unapproved properties at creation."""
    defaults = {"parent_id": None, "started_at": None, "deadline": None, "estimate_hours": None,
                "attention_action": "none", "stress_score": 5, "ticket_url": "", "predecessor_ids": [],
                "stakeholders": [], "scene_ids": [], "description": "", "attention_note": ""}
    return (all(task.get(k, value) == op["body"].get(k, value) for k, value in defaults.items())
            and task.get("checks", {}) == op["body"].get("checks", {}))


def mutation_id(plan, op):
    return "reorg_" + hashlib.sha256(canonical({"plan_id": plan["plan_id"], "operation": op}).encode()).hexdigest()


def mutation(op, mapping):
    kind = op["kind"]
    if kind == "create":
        return "POST", "/api/tasks", {"project_id": op["project_id"], **op["body"]}
    tid = resolve(op["task_id"], mapping)
    if kind == "reparent":
        params = {"new_status": op["status"], "parent_id": resolve(op["after_parent_id"], mapping) or ""}
        return "POST", "/api/tasks/" + tid + "/move?" + urllib.parse.urlencode(params), {"update_subtasks": False}
    body = {"record_log": True}
    for field, edit in op["changes"].items():
        if field.startswith("checks."):
            body.setdefault("checks", {})[field.split(".", 1)[1]] = edit["after"]
        else:
            body[field] = edit["after"]
    return "PATCH", "/api/tasks/" + tid, body


def history_matches(events, changes):
    found = set()
    for event in events:
        payload = event.get("payload", {})
        field = payload.get("field")
        key = "checks." + field if isinstance(field, str) and "checks." + field in changes else field
        if event.get("event_type") != "field_changed" or key not in changes:
            continue
        edit = changes[key]
        # Server's empty parent boundary is the string "", not JSON null.
        normalize = (lambda v: v or None) if key == "parent_id" else (lambda v: v)
        if normalize(payload.get("before")) == normalize(edit["before"]) and normalize(payload.get("after")) == normalize(edit["after"]):
            found.add(key)
    return sorted(found)


def parent_snapshot(event):
    metadata = event.get("metadata", {})
    return metadata.get("parent_change") or (metadata.get("legacy_row") or {}).get("parent_change")


def relationship_report(page):
    """Compact frozen snapshots, including events on old/new or deleted parents."""
    rows, grouped = [], {}
    for event in page["events"]:
        payload = event.get("payload", {})
        change = parent_snapshot(event)
        if payload.get("field") not in PARENT_FIELDS and not change:
            continue
        reference = {"event_id": event.get("id"), "entity_id": event.get("entity_id"),
                     "field": payload.get("field"), "sequence": event.get("sequence")}
        if change and change.get("operation_id"):
            key = change["operation_id"]
            if key in grouped:
                if grouped[key]["parent_change"] != change:
                    raise ReorgError("Conflicting snapshots for one relationship operation")
                grouped[key]["event_references"].append(reference)
                continue
        row = {"occurred_at": event.get("occurred_at"), "time_text": event.get("time_text"),
               "project_id": event.get("project_id"), "snapshot_available": bool(change),
               "parent_change": change, "event_references": [reference]}
        if not change:
            row["legacy_change"] = {"before": payload.get("before"), "after": payload.get("after")}
        rows.append(row)
        if change and change.get("operation_id"):
            grouped[change["operation_id"]] = row
    return {k: v for k, v in page.items() if k != "events"} | {"relationships": rows}


def verify_parent_history(api, op, rid, tid, changes):
    """Require child + old/new parent events with one matching operation snapshot."""
    expected = changes["parent_id"]
    old, new = expected["before"], expected["after"]
    if old == new:
        return {"verified": True, "no_relationship_change": True}
    events = request_events(api, op, rid, tid)
    candidates = [e for e in events if history_matches([e], changes) == ["parent_id"] and parent_snapshot(e)]
    if len(candidates) != 1:
        return {"verified": False, "error": "Expected one request-scoped child relationship snapshot"}
    change = parent_snapshot(candidates[0])
    def snapshot_id(name):
        snapshot = change.get(name)
        return snapshot.get("id") if isinstance(snapshot, dict) else None
    reason = "reparent" if old and new else "attach" if new else "detach"
    if (not change.get("operation_id") or snapshot_id("child") != tid
            or snapshot_id("old_parent") != old or snapshot_id("new_parent") != new
            or snapshot_id("source_project") != op["project_id"]
            or snapshot_id("target_project") != op["project_id"] or change.get("reason") != reason):
        return {"verified": False, "error": "Relationship snapshot differs from approved operation"}
    matched = [tid]
    for parent, field in [(old, "Subtask moved out"), (new, "Subtask moved in")]:
        if parent is None:
            continue
        related = request_events(api, op, rid, parent)
        found = [e for e in related if e.get("event_type") == "field_changed"
                 and e.get("payload", {}).get("field") == field and parent_snapshot(e) == change
                 and (e["payload"].get("before") or None) == old
                 and (e["payload"].get("after") or None) == new]
        if len(found) != 1:
            return {"verified": False, "operation_id": change["operation_id"],
                    "error": "Missing or inconsistent correlated parent history: " + parent}
        matched.append(parent)
    return {"verified": True, "operation_id": change["operation_id"], "entity_ids": matched,
            "parent_change": change}


def recover_created(api, op, rid):
    events = request_events(api, op, rid)
    ids = {e["entity_id"] for e in events if e.get("event_type") == "field_changed"
           and e.get("payload", {}).get("field") == "title"
           and e["payload"].get("before") == "" and e["payload"].get("after") == op["body"]["title"]}
    if len(ids) > 1:
        raise ReorgError("Ambiguous request-level created identity")
    return next(iter(ids), None)


def business_diff(before, after, op, mapping, tid):
    old, new = tasks(before), tasks(after)
    reordered = set()
    if op["kind"] in {"create", "reparent"} and tid in new:
        project, target = new[tid]
        parent_id = target.get("parent_id")
        reordered = {t["id"] for t in project.get("tasks", [])
                     if (t.get("parent_id") == parent_id and parent_id
                         or not parent_id and not t.get("parent_id") and t.get("status") == target.get("status"))}
    allowed = {tid: set(expected_changes(op, mapping)) if op["kind"] != "create" else None}
    for eid, changes in effect_changes(op, mapping).items():
        if eid not in allowed:
            allowed[eid] = set()
        if allowed[eid] is not None:
            allowed[eid].update(changes)
    unexpected = []
    for key in old.keys() | new.keys():
        if key not in old or key not in new:
            if not (op["kind"] == "create" and key == tid and key in new):
                unexpected.append(key + ":existence")
            continue
        bp, bt = old[key]
        ap, at = new[key]
        if bp["id"] != ap["id"]:
            unexpected.append(key + ":project")
        permitted = allowed.get(key, set())
        ignore = TECHNICAL | ({"sort_order"} if key in reordered else set())
        for field in (set(bt) | set(at)) - ignore - {"checks"}:
            if (permitted is None or field in permitted):
                continue
            if bt.get(field) != at.get(field):
                unexpected.append(key + ":" + field)
        for field in set(bt.get("checks", {})) | set(at.get("checks", {})):
            if permitted is not None and "checks." + field not in permitted and field_value(bt, "checks." + field) != field_value(at, "checks." + field):
                unexpected.append(key + ":checks." + field)
    def other(state):
        value = copy.deepcopy(state)
        value.pop("history_ref", None)
        value.pop("mutation_receipt", None)
        for project in value["projects"]:
            project.pop("tasks", None)
        return value
    if other(before) != other(after):
        unexpected.append("project/settings/Today/milestone content")
    return sorted(unexpected)


def check_schema(api, operations):
    schema = api.request("GET", "/openapi.json")
    paths = schema.get("paths", {})
    contracts = {"create": ("/api/tasks", "post", "TaskIn", {"project_id", "title", "status", "checks"}),
                 "patch": ("/api/tasks/{task_id}", "patch", "TaskPatch", {"title", "checks", "record_log"}),
                 "reparent": ("/api/tasks/{task_id}/move", "post", "StageAnswers", {"update_subtasks"})}
    for kind in {op["kind"] for op in operations}:
        path, method, model, fields = contracts[kind]
        properties = schema.get("components", {}).get("schemas", {}).get(model, {}).get("properties", {})
        if not paths.get(path, {}).get(method) or not fields.issubset(properties):
            raise ReorgError("Running API missing expected " + kind + " contract")
    if not paths.get("/api/history", {}).get("get"):
        raise ReorgError("Running API missing history query")


def execute_plan(plan, approvals, command="preview", api=None, ack=False):
    if command not in {"preview", "apply", "verify"}:
        raise ReorgError("Unknown plan command")
    operations = selected_operations(plan, approvals, required=command == "apply")
    result = {"command": command, "plan_id": plan["plan_id"], "warnings": WARNINGS, "ok": True, "operations": []}
    if command == "preview":
        result["operations"] = [{**op, "mutation_id": mutation_id(plan, op), "status": "preview_not_applied"} for op in operations]
        return result
    if command == "apply" and not ack:
        raise ReorgError("Disclose concurrency/side effects first; --ack-no-atomic-guard required")
    if api is None:
        raise ReorgError("API client required")
    check_schema(api, operations)
    if not api.request("GET", "/api/history/status").get("split"):
        raise ReorgError("Apply/verify require explicitly separated history; no automatic migration")
    mapping = {}
    for op in operations:
        if op["kind"] == "create":
            recovered = recover_created(api, op, mutation_id(plan, op))
            if recovered:
                mapping[op["id"]] = recovered
    if command == "apply":
        simulated = copy.deepcopy(api.request("GET", "/api/state"))
        simulated_mapping = dict(mapping)
        for op in operations:
            preflight(simulated, op, simulated_mapping)
    for index, op in enumerate(operations):
        rid = mutation_id(plan, op)
        row = {"id": op["id"], "kind": op["kind"], "mutation_id": rid, "request_attempted": False}
        result["operations"].append(row)
        try:
            before = api.request("GET", "/api/state")
            tid = mapping.get(op["id"]) if op["kind"] == "create" else resolve(op["task_id"], mapping)
            changes = expected_changes(op, mapping)
            pending = tid is None if op["kind"] == "create" else any(field_value(locate(before, op["project_id"], tid)[1], k) != v["after"] for k, v in changes.items())
            if command == "apply":
                preflight(copy.deepcopy(before), op, dict(mapping))
            if command == "apply" and pending:
                method, path, body = mutation(op, mapping)
                row["request_attempted"] = True
                try:
                    api.request(method, path, body, rid)
                except (OSError, ValueError) as exc:
                    row["request_error"] = type(exc).__name__
                # No resend after any failure. Only reads can resolve the outcome.
            after = api.request("GET", "/api/state")
            if op["kind"] == "create":
                tid = recover_created(api, op, rid)
                if tid is None:
                    raise ReorgError("No request-scoped creation history; identity unknown")
                mapping[op["id"]] = tid
            row["task_id"] = tid
            _, task = locate(after, op["project_id"], tid)
            values_match = create_matches(task, op) if op["kind"] == "create" else all(field_value(task, k) == v["after"] for k, v in changes.items())
            if op["kind"] == "create" and row["request_attempted"]:
                values_match = values_match and creation_defaults_match(task, op)
            if op["kind"] == "reparent":
                values_match = values_match and task.get("status") == op["status"]
            changed = {k: v for k, v in changes.items() if v["before"] != v["after"]}
            found = history_matches(request_events(api, op, rid, tid), changed)
            effects_ok, effects_history = True, True
            for eid, expected in effect_changes(op, mapping).items():
                _, affected = locate(after, op["project_id"], eid)
                effects_ok &= all(field_value(affected, k) == v["after"] for k, v in expected.items())
                effects_history &= set(history_matches(request_events(api, op, rid, eid), expected)) == set(expected)
            unexpected = business_diff(before, after, op, mapping, tid)
            history_ok = set(found) == set(changed) and effects_history
            if op["kind"] == "reparent":
                relationship = verify_parent_history(api, op, rid, tid, changes)
                row["relationship_history"] = relationship
                history_ok = history_ok and relationship["verified"]
            row.update(values_match=values_match, history_verified=history_ok, history_fields=found,
                       effects_match=effects_ok, unapproved_changes=unexpected,
                       agreement_pending_not_consent=bool(task.get("agreement_pending")))
            if values_match and effects_ok and history_ok and not unexpected:
                row["status"] = ("verified_read_only" if command == "verify" else
                                 "applied_verified_after_response_loss" if row.get("request_error") else
                                 "applied_verified" if row["request_attempted"] else "already_matches_verified_no_write")
            else:
                row["status"] = "unknown_after_request" if row.get("request_error") else "verification_incomplete"
                result["ok"] = False
        except (OSError, ValueError, KeyError, TypeError) as exc:
            row.update(status="unknown_after_request" if row["request_attempted"] else "stopped_requires_review",
                       error=str(exc)[:1000])
            result["ok"] = False
        if not result["ok"]:
            result["operations"].extend({"id": next_op["id"], "status": "not_attempted"} for next_op in operations[index + 1:])
            break
    result["created_ids"] = mapping
    return result


def select_tasks(state, args):
    projects = state["projects"]
    requested = set()
    for token in args.project:
        exact = [p for p in projects if p["id"] == token]
        matches = exact or [p for p in projects if p.get("name", "").casefold() == token.casefold()]
        if len(matches) != 1:
            raise ReorgError("Unknown/ambiguous project; use --list-projects")
        requested.add(matches[0]["id"])
    known = tasks(state)
    if set(args.task) - set(known):
        raise ReorgError("Unknown task ID")
    chosen = [(p, t) for p, t in known.values() if (not requested or p["id"] in requested)
              and (not args.task or t["id"] in args.task)
              and (args.include_archived or t["id"] in args.task or t.get("status") != "archived")]
    if args.children:
        ids = {t["id"] for _, t in chosen}
        chosen += [(p, t) for p, t in known.values() if t.get("parent_id") in ids and t["id"] not in ids
                   and (args.include_archived or t.get("status") != "archived")]
    if not chosen or args.offset >= len(chosen):
        raise ReorgError("No matching tasks/page; do not widen scope")
    return chosen


def summary(task):
    return {key: task.get(key) for key in ("id", "title", "status", "parent_id")}


def similarity_candidates(rows, limit=40):
    """Cheap lexical recall only; never infer duplication or merge automatically."""
    def tokens(task):
        text = " ".join([task.get("title", ""), *(task.get("checks", {}).get(k, "") for k in ("scope", "deliverable"))]).casefold()
        words = set(re.findall(r"[a-z0-9_-]{2,}", text))
        for run in re.findall(r"[\u3400-\u9fff]+", text):
            words.update(run[i:i + 2] for i in range(len(run) - 1))
        return words
    indexed, postings, pairs = [], {}, set()
    if len(rows) > 2000:
        return {"complete": False, "reason": "More than 2000 selected tasks; narrow scope", "pairs": []}
    for i, (project, task) in enumerate(rows):
        terms = tokens(task)
        indexed.append(terms)
        for term in terms:
            postings.setdefault((project["id"], term), []).append(i)
    for indices in postings.values():
        if len(indices) > 80:
            continue  # Common terms are not useful blocking keys.
        for j, a in enumerate(indices):
            pairs.update((a, b) for b in indices[j + 1:])
            if len(pairs) > 200000:
                return {"complete": False, "reason": "Too many lexical candidates; narrow scope", "pairs": []}
    scores = []
    for a, b in pairs:
        x, y = indexed[a], indexed[b]
        score = len(x & y) / len(x | y) if x | y else 0
        if score >= .25:
            scores.append((score, a, b))
    scores.sort(key=lambda item: (-item[0], item[1], item[2]))
    return {"semantic_judgment": False, "candidate_total": len(scores), "returned": min(limit, len(scores)),
            "complete": len(scores) <= limit, "pairs": [{"score": round(score, 3), "project_id": rows[a][0]["id"],
                                                        "a": summary(rows[a][1]), "b": summary(rows[b][1])}
                                                       for score, a, b in scores[:limit]]}


def read_report(api, args):
    state = api.request("GET", "/api/state")
    if args.list_projects:
        return {"warnings": WARNINGS[:1], "projects": [{"id": p["id"], "name": p.get("name"),
                  "task_count": len(p.get("tasks", []))} for p in state["projects"]]}
    rows = select_tasks(state, args)
    batch = rows[args.offset:args.offset + args.limit]
    known = tasks(state)
    fields = {"id", "title", "status", "description", "checks", "parent_id", "priority", "progress", "started_at",
              "deadline", "predecessor_ids", "attention_note", "stakeholders", "agreement_pending"}
    items = []
    for project, task in batch:
        item = {k: v for k, v in task.items() if k not in {"action_log", "field_log", "agreement_shifts", "scope_shifts"}
                and (args.full or k in fields)}
        item.update(project_id=project["id"], project_name=project.get("name"),
                    parent_context=summary(known[task["parent_id"]][1]) if task.get("parent_id") in known else None,
                    children_context=[summary(t) for t in project.get("tasks", []) if t.get("parent_id") == task["id"]])
        items.append(item)
    report = {"warnings": WARNINGS[:1], "selected_total": len(rows), "returned": len(batch), "offset": args.offset,
              "remaining": max(0, len(rows) - args.offset - len(batch)), "tasks": items}
    if args.candidates:
        report["candidates"] = similarity_candidates(rows)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("read", "history", "preview", "apply", "verify"))
    parser.add_argument("--api", default="http://127.0.0.1:12345")
    parser.add_argument("--project", action="append", default=[])
    parser.add_argument("--task", action="append", default=[])
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--list-projects", action="store_true")
    parser.add_argument("--children", action="store_true")
    parser.add_argument("--include-archived", action="store_true")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--candidates", action="store_true")
    parser.add_argument("--limit", type=int, default=30)
    parser.add_argument("--offset", type=int, default=0)
    parser.add_argument("--field", action="append", default=[])
    parser.add_argument("--relations", action="store_true", help="Compact correlated parent relationship history")
    parser.add_argument("--max-pages", type=int, default=20)
    parser.add_argument("--plan", default="-", help="Private existing plan file or stdin; no files written")
    parser.add_argument("--approve", action="append", default=[])
    parser.add_argument("--ack-no-atomic-guard", action="store_true")
    args = parser.parse_args(argv)
    try:
        if not 1 <= args.limit <= 200 or args.offset < 0 or not 1 <= args.max_pages <= 200:
            raise ReorgError("Invalid pagination limits")
        if args.command in {"preview", "apply", "verify"}:
            if args.plan != "-" and Path(args.plan).name.startswith(".env"):
                raise ReorgError("Do not read environment files")
            if args.plan == "-":
                raw = sys.stdin.read(2 * 1024 * 1024 + 1)
            else:
                with Path(args.plan).open(encoding="utf-8") as stream:
                    raw = stream.read(2 * 1024 * 1024 + 1)
            if len(raw) > 2 * 1024 * 1024:
                raise ReorgError("Plan exceeds 2 MiB")
            plan = json.loads(raw)
            selected_operations(plan, args.approve, required=args.command == "apply")
            if args.command == "apply" and not args.ack_no_atomic_guard:
                raise ReorgError("Apply requires --ack-no-atomic-guard")
            api = None if args.command == "preview" else BoardAPI(args.api)
            result = execute_plan(plan, args.approve, args.command, api, args.ack_no_atomic_guard)
        elif args.command == "read":
            if not (args.project or args.task or args.all or args.list_projects):
                raise ReorgError("Select --project, --task, --all or --list-projects explicitly")
            result = read_report(BoardAPI(args.api), args)
        else:
            if len(args.task) != 1 or args.project or args.all:
                raise ReorgError("History requires exactly one --task ID")
            identity(args.task[0])
            result = history(BoardAPI(args.api), {"entity_type": "task", "entity_id": args.task[0]}, args.max_pages)
            if args.field:
                result["events"] = [e for e in result["events"] if e.get("payload", {}).get("field") in args.field]
            if args.relations:
                result = relationship_report(result)
            result["warnings"] = WARNINGS[:1]
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get("ok", True) else 2
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print("Task reorg refused: " + str(exc)[:2000], file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
