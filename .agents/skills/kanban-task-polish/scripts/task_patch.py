#!/usr/bin/env python3
"""Preview approved text edits, apply via loopback board API, and verify. No file writes."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request


CHECKS = {"pain", "value", "who", "scope", "deliverable", "criteria", "ship", "approach",
          "find", "risk", "stuck", "wait", "verify", "fit", "next"}
FIELDS = {"title", "description", "attention_note"} | {"checks." + field for field in CHECKS}
EDIT_TYPES = {"表达润色", "内容补强", "证据整理"}
# Read-only compatibility for previously approved version-1 plans/retries.
LEGACY_TYPES = {"A": "表达润色", "B": "内容补强"}
TECHNICAL = {"updated_at", "action_log", "history_summary", "agreement_reference", "agreement_pending",
             "agreement_receipt", "scope_initial", "scope_reference", "scope_pending", "resume_stage"}
WARNINGS = ["API GET/PATCH may create normal backups or persist migrations.",
            "Client-side original-value checks are NOT atomic; avoid concurrent editing.",
            "Modification types are human editorial classifications, not automatically verified semantics.",
            "No direct board/history file writes, state transitions, or alignment confirmation."]


class PatchError(ValueError):
    pass


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def identity(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value):
        raise PatchError("Plan/project/task identities must be nonempty safe IDs (1-100 characters)")
    return value


def validate_plan(plan):
    if not isinstance(plan, dict) or set(plan) != {"version", "plan_id", "tasks"} or type(plan["version"]) is not int or plan["version"] != 1:
        raise PatchError("Expected version 1, plan_id and tasks only")
    identity(plan["plan_id"])
    if not isinstance(plan["tasks"], list) or not 1 <= len(plan["tasks"]) <= 50:
        raise PatchError("Plan must contain 1-50 tasks")
    seen = set()
    for task in plan["tasks"]:
        if not isinstance(task, dict) or set(task) != {"project_id", "task_id", "groups"}:
            raise PatchError("Each task needs project_id, task_id and groups only")
        identity(task["project_id"])
        tid = identity(task["task_id"])
        if tid in seen:
            raise PatchError("Duplicate task ID in plan")
        seen.add(tid)
        groups = task["groups"]
        if not isinstance(groups, dict) or not groups or set(groups) - EDIT_TYPES - set(LEGACY_TYPES):
            raise PatchError("Modification types must be 表达润色, 内容补强 or 证据整理")
        types = [LEGACY_TYPES.get(group, group) for group in groups]
        if len(set(types)) != len(types):
            raise PatchError("Duplicate modification type")
        used = set()
        for changes in groups.values():
            if not isinstance(changes, dict) or not changes:
                raise PatchError("Every group must contain explicit field edits")
            for field, edit in changes.items():
                if field not in FIELDS or field in used:
                    raise PatchError("Unsupported field or duplicate field across groups: " + field)
                used.add(field)
                if not isinstance(edit, dict) or set(edit) != {"before", "after"} or not all(isinstance(v, str) for v in edit.values()):
                    raise PatchError("Each edit must contain exact string before/after values")
                limit = 200 if field == "title" else 500 if field == "attention_note" else 4000
                if len(edit["after"]) > limit or edit["after"] != edit["after"].strip() or field == "title" and not edit["after"]:
                    raise PatchError("Invalid length/whitespace/empty title for " + field)
    return plan


def approved_tasks(plan, approvals, required=False):
    validate_plan(plan)
    if not approvals:
        if required:
            raise PatchError("Apply requires explicit --approve TASK, TASK:表达润色 or TASK:FIELD")
        approvals = [task["task_id"] + ":" + group for task in plan["tasks"] for group in task["groups"]]
    tasks = {task["task_id"]: task for task in plan["tasks"]}
    selected = {}
    for token in approvals:
        tid, separator, selector = token.partition(":")
        if tid not in tasks or separator and not selector:
            raise PatchError("Unknown approval selector: " + token)
        task = tasks[tid]
        all_changes = {field: edit for changes in task["groups"].values() for field, edit in changes.items()}
        groups = {LEGACY_TYPES.get(group, group): changes for group, changes in task["groups"].items()}
        if not separator:
            changes = all_changes
        elif selector in EDIT_TYPES or selector in LEGACY_TYPES or selector == "AB":
            types = ["表达润色", "内容补强"] if selector == "AB" else [LEGACY_TYPES.get(selector, selector)]
            if any(kind not in groups for kind in types):
                raise PatchError("Approved modification type is not present: " + token)
            changes = {field: edit for kind in types for field, edit in groups[kind].items()}
        elif selector in all_changes:
            changes = {selector: all_changes[selector]}
        else:
            raise PatchError("Unknown group/field: " + token)
        selected.setdefault(tid, {}).update(changes)
    return [{"project_id": task["project_id"], "task_id": task["task_id"], "changes": selected[task["task_id"]]}
            for task in plan["tasks"] if task["task_id"] in selected]


def mutation_id(plan_id, task):
    # Deterministic for the SAME exact approved plan/fields; no random ID on retry.
    digest = hashlib.sha256(canonical({"plan_id": plan_id, **task}).encode()).hexdigest()
    return "polish_" + digest


def patch_body(changes):
    body = {"record_log": True}
    for field, edit in changes.items():
        if field.startswith("checks."):
            body.setdefault("checks", {})[field.split(".", 1)[1]] = edit["after"]
        else:
            body[field] = edit["after"]
    return body


def field_value(task, field):
    if field.startswith("checks."):
        return (task.get("checks") or {}).get(field.split(".", 1)[1], "")
    return task.get(field, "")


def locate(state, entry):
    matches = [(p, t) for p in state.get("projects", []) for t in p.get("tasks", []) if t.get("id") == entry["task_id"]]
    if len(matches) != 1 or matches[0][0].get("id") != entry["project_id"]:
        raise PatchError("Task missing, duplicated or transferred: " + entry["task_id"])
    return matches[0]


def check_original(task, changes):
    conflicts = [field for field, edit in changes.items() if field_value(task, field) not in (edit["before"], edit["after"])]
    if conflicts:
        raise PatchError("Approved fields changed; re-confirm: " + ", ".join(conflicts))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class BoardAPI:
    def __init__(self, base):
        url = urllib.parse.urlsplit(base)
        if (url.scheme not in {"http", "https"} or url.hostname not in {"127.0.0.1", "localhost", "::1"}
                or url.username or url.password or url.query or url.fragment or url.path not in {"", "/"}):
            raise PatchError("API must be a credential-free loopback HTTP(S) origin")
        try:
            url.port
        except ValueError as exc:
            raise PatchError("Invalid API port") from exc
        self.base = base.rstrip("/")
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(self, method, path, body=None, request_id=None):
        headers = {"Accept": "application/json"}
        if body is not None:
            headers.update({"Content-Type": "application/json", "X-Mutation-ID": request_id})
        req = urllib.request.Request(self.base + path, data=canonical(body).encode() if body is not None else None,
                                     headers=headers, method=method)
        with self.opener.open(req, timeout=15) as response:
            raw = response.read(16 * 1024 * 1024 + 1)
            if len(raw) > 16 * 1024 * 1024:
                raise PatchError("API response exceeds 16 MiB")
            return json.loads(raw)


def check_schema(api):
    schema = api.request("GET", "/openapi.json")
    endpoint = schema.get("paths", {}).get("/api/tasks/{task_id}", {}).get("patch")
    properties = schema.get("components", {}).get("schemas", {}).get("TaskPatch", {}).get("properties", {})
    if not endpoint or not {"title", "description", "checks", "attention_note", "record_log"}.issubset(properties):
        raise PatchError("Running API does not expose the expected task PATCH contract")


def history_evidence(api, entry, wanted, request_id=None):
    found, receipt, cursor, store_id = set(), False, None, None
    while wanted and len(found) < len(wanted):
        params = {"entity_type": "task", "entity_id": entry["task_id"], "limit": 50}
        if cursor is not None:
            params["before"] = cursor
        page = api.request("GET", "/api/history?" + urllib.parse.urlencode(params))
        if store_id is not None and page.get("store_id") != store_id:
            raise PatchError("History store changed during verification")
        store_id = page.get("store_id")
        for event in page.get("events", []):
            if event.get("entity_type") != "task" or event.get("entity_id") != entry["task_id"]:
                continue
            payload = event.get("payload", {})
            field = payload.get("field")
            key = "checks." + field if isinstance(field, str) and "checks." + field in wanted else field
            if event.get("event_type") == "field_changed" and key in wanted and payload.get("after") == wanted[key]["after"]:
                if payload.get("before", "") == wanted[key]["before"]:
                    event_request = event.get("metadata", {}).get("request_id")
                    if request_id is None or event_request in (None, request_id):
                        found.add(key)
                        receipt = receipt or event_request == request_id
        next_cursor = page.get("next_before")
        if next_cursor is None:
            break
        if not isinstance(next_cursor, int) or cursor is not None and next_cursor >= cursor:
            raise PatchError("History cursor did not advance")
        cursor = next_cursor
    return sorted(found), receipt


def unchanged_fields(before, after, changes):
    changed = [key for key in set(before) | set(after) if key not in TECHNICAL | set(changes) | {"checks"}
               and before.get(key) != after.get(key)]
    approved_checks = {key.split(".", 1)[1] for key in changes if key.startswith("checks.")}
    b, a = before.get("checks") or {}, after.get("checks") or {}
    changed += ["checks." + key for key in set(b) | set(a) if key not in approved_checks and b.get(key) != a.get(key)]
    return sorted(changed)


def plate_value(project):
    """Compare planning content; the server's empty plate defaults are not new plans."""
    plate = dict(project.get("plate") or {})
    plate.pop("closed", None)
    for key, default in (("entries", []), ("reviews", [])):
        plate.setdefault(key, default)
    return plate


def agreement_effect(before, after, changes):
    agreement = {"checks.who", "checks.scope", "checks.deliverable", "checks.criteria"} & set(changes)
    if not agreement:
        return "not_edited"
    if after.get("agreement_pending"):
        return "awaiting_alignment_not_consent"
    if any(not field_value(before, key) and field_value(after, key) for key in agreement):
        return "first_definition_baseline_not_consent"
    return "no_pending_not_proof_of_consent"


def execute_plan(plan, approvals, command="preview", api=None, ack=False):
    if command not in {"preview", "apply", "verify"}:
        raise PatchError("Unknown command")
    selected = approved_tasks(plan, approvals, required=command == "apply")
    result = {"command": command, "plan_id": plan["plan_id"], "warnings": WARNINGS,
              "ok": True, "tasks": []}
    if command == "preview":
        result["tasks"] = [{**task, "mutation_id": mutation_id(plan["plan_id"], task),
                            "patch": patch_body(task["changes"]), "status": "preview_not_applied"} for task in selected]
        return result
    if command == "apply" and not ack:
        raise PatchError("Apply requires --ack-no-atomic-guard after disclosing the concurrency limitation")
    if api is None:
        raise PatchError("API client required")
    if command == "apply":
        check_schema(api)
    state = api.request("GET", "/api/state")
    # Preflight ALL approved tasks before any mutation; re-check each immediately before PATCH.
    if command == "apply":
        for entry in selected:
            _, task = locate(state, entry)
            check_original(task, entry["changes"])
            if (task.get("status") == "in_progress" and not task.get("started_at")
                    and any(field_value(task, key) != edit["after"] for key, edit in entry["changes"].items())):
                raise PatchError("Server would initialize an unapproved Start date; resolve separately: " + entry["task_id"])
    for entry in selected:
        tid, changes = entry["task_id"], entry["changes"]
        rid = mutation_id(plan["plan_id"], entry)
        record = {"task_id": tid, "project_id": entry["project_id"], "mutation_id": rid,
                  "approved_fields": sorted(changes), "patch_attempted": False}
        result["tasks"].append(record)
        try:
            state = api.request("GET", "/api/state")
            project, before = locate(state, entry)
            pending = {key: {"before": field_value(before, key), "after": edit["after"]}
                       for key, edit in changes.items() if field_value(before, key) != edit["after"]}
            if command == "apply":
                check_original(before, changes)
                if pending and before.get("status") == "in_progress" and not before.get("started_at"):
                    raise PatchError("Server would initialize an unapproved Start date")
            lost_response = False
            if command == "apply" and pending:
                record["patch_attempted"] = True
                try:
                    api.request("PATCH", "/api/tasks/" + tid, patch_body(changes), rid)
                except (OSError, ValueError, urllib.error.URLError) as exc:
                    # Never resend blindly, including HTTP errors which can occur after journal commit.
                    lost_response = True
                    record["request_error"] = type(exc).__name__
            after_state = api.request("GET", "/api/state")
            after_project, after = locate(after_state, entry)
            mismatched = [key for key, edit in changes.items() if field_value(after, key) != edit["after"]]
            matches = not mismatched
            history_wanted = pending if command == "apply" and pending else changes
            evidence, receipt = history_evidence(api, entry, history_wanted, rid if command == "apply" and pending else None) if matches else ([], False)
            unexpected = unchanged_fields(before, after, changes)
            today_same = plate_value(project) == plate_value(after_project)
            record.update({"fields_match": matches, "mismatched_fields": mismatched, "history_fields": evidence,
                           "history_verified": set(evidence) == set(history_wanted),
                           "request_receipt_verified": receipt or (after_state.get("mutation_receipt") or {}).get("id") == rid,
                           "unapproved_fields_changed": unexpected, "today_unchanged": today_same,
                           "agreement_effect": agreement_effect(before, after, changes)})
            if matches and not unexpected and today_same and command == "apply" and not pending:
                record["status"] = "already_matches_no_write"
            elif (not matches or unexpected or not today_same or not record["history_verified"]
                  or lost_response and not record["request_receipt_verified"]):
                record["status"] = "unknown_after_request" if lost_response else "verification_incomplete"
                result["ok"] = False
            elif command == "verify":
                record["status"] = "verified_read_only"
            else:
                record["status"] = "applied_verified_after_response_loss" if lost_response else "applied_verified"
        except (OSError, ValueError, urllib.error.URLError) as exc:
            record.update(status="unknown_after_request" if record["patch_attempted"] else "stopped_requires_review", error=str(exc)[:300])
            result["ok"] = False
        if not result["ok"]:
            done = {row["task_id"] for row in result["tasks"]}
            result["tasks"].extend({"task_id": item["task_id"], "status": "not_attempted"}
                                   for item in selected if item["task_id"] not in done)
            break
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("preview", "apply", "verify"))
    parser.add_argument("--plan", default="-", help="Existing private plan file, or - for stdin; never writes files")
    parser.add_argument("--approve", action="append", default=[], help="Task ID, TASK:表达润色, TASK:内容补强, TASK:证据整理 or TASK:checks.criteria")
    parser.add_argument("--api", default="http://127.0.0.1:12345")
    parser.add_argument("--ack-no-atomic-guard", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.plan != "-" and Path(args.plan).name.startswith(".env"):
            raise PatchError("Do not read environment files as plans")
        if args.plan == "-":
            raw = sys.stdin.read(2 * 1024 * 1024 + 1)
        else:
            with Path(args.plan).open(encoding="utf-8") as stream:
                raw = stream.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise PatchError("Plan exceeds 2 MiB")
        plan = json.loads(raw)
        approved_tasks(plan, args.approve, required=args.command == "apply")
        if args.command == "apply" and not args.ack_no_atomic_guard:
            raise PatchError("Apply requires --ack-no-atomic-guard")
        api = None if args.command == "preview" else BoardAPI(args.api)
        result = execute_plan(plan, args.approve, args.command, api, args.ack_no_atomic_guard)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 2
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print("Task patch refused: " + str(exc)[:300], file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
