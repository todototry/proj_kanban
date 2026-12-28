#!/usr/bin/env python3
"""Editable private drafts and one-shot approved API creation. Never write board files."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[4]
PRIVATE = ROOT / ".kanban-task-create"
SHARED = ROOT / ".agents/skills/kanban-task-reorg/scripts/task_reorg.py"
spec = importlib.util.spec_from_file_location("task_create_reorg", SHARED)
reorg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reorg)
Error = reorg.ReorgError

LABELS = {"标题": "title", "描述": "description", "Attention note": "attention_note"}
LABELS.update({key.capitalize(): "checks." + key for key in sorted(reorg.CHECKS)})
META = {"草稿 ID", "项目 ID", "初始状态", "原始描述", "补充说明", "待确认问题"}
REQUIRED = {"草稿 ID", "项目 ID", "初始状态", "标题", "待确认问题"}
ORDER = ["草稿 ID", "项目 ID", "初始状态", "标题", "描述", "Pain", "Value", "Who", "Scope",
         "Deliverable", "Criteria", "Approach", "Risk", "Ship", "Find", "Stuck", "Wait",
         "Verify", "Fit", "Next", "Attention note", "原始描述", "补充说明", "待确认问题"]
DEFAULTS = {"priority": 2, "progress": 0, "attention_action": "none", "stress_score": 5,
            "parent_id": None, "started_at": None, "deadline": None, "estimate_hours": None,
            "Today": False, "stakeholders": [], "scene_ids": [], "milestones": []}


def private_path(value, suffix):
    """Constrain all file I/O to the ignored private directory, with no symlinks."""
    path = Path(value)
    if not path.is_absolute():
        path = ROOT / path if path.parts and path.parts[0] == PRIVATE.name else PRIVATE / path
    path = Path(os.path.abspath(path))
    try:
        path.relative_to(PRIVATE)
    except ValueError as exc:
        raise Error("File must stay inside " + str(PRIVATE)) from exc
    if path.suffix != suffix or any(part.startswith(".env") for part in path.parts):
        raise Error("Expected private " + suffix + " file, never .env*")
    for item in [path, *path.parents]:
        if item.is_symlink():
            raise Error("Symbolic links are not allowed for private files")
        if item == ROOT:
            break
    return path


def exclusive_write(path, text):
    path = private_path(path, path.suffix)
    path.parent.mkdir(parents=True, exist_ok=True)
    # If a crash leaves a partial record, later reads fail closed; never remove it automatically.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        stream.write(text)
        stream.flush()
        os.fsync(stream.fileno())
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def template():
    values = {"草稿 ID": "create_" + uuid4().hex, "初始状态": "backlog"}
    return "# 新任务草稿\n\n编辑下面各字段；尚未创建任务。正文小标题用三级。\n\n" + "\n".join(
        "## " + label + "\n" + values.get(label, "") + "\n" for label in ORDER)


def parse_draft(text):
    if len(text.encode("utf-8")) > 256 * 1024:
        raise Error("Draft exceeds 256 KiB")
    sections, current = {}, None
    for line in text.splitlines():
        if line.startswith("## "):
            label = line[3:].strip()
            if label not in META | set(LABELS) or label in sections:
                raise Error("Unknown or duplicate field heading: " + label)
            sections[label], current = [], label
        elif re.match(r"^##(?:\s|$)", line):
            raise Error("Use exact '## field' headings")
        elif current is not None:
            sections[current].append(line)
    if REQUIRED - set(sections):
        raise Error("Missing headings: " + ", ".join(sorted(REQUIRED - set(sections))))
    values = {key: "\n".join(lines).strip() for key, lines in sections.items()}
    pid = reorg.identity(values["项目 ID"])
    plan_id = reorg.identity(values["草稿 ID"])
    body = {"title": values["标题"], "status": values["初始状态"]}
    if "\n" in body["title"]:
        raise Error("Title must be a single line")
    for label, field in LABELS.items():
        value = values.get(label, "")
        if not value or field == "title":
            continue
        if field.startswith("checks."):
            body.setdefault("checks", {})[field.split(".", 1)[1]] = value
        else:
            body[field] = value
    plan = {"version": 1, "plan_id": plan_id, "operations": [
        {"id": "create_task", "kind": "create", "project_id": pid, "body": body}]}
    reorg.validate_plan(plan)
    return plan, values["待确认问题"]


def read_draft(path):
    with path.open("rb") as stream:
        raw = stream.read(256 * 1024 + 1)
    if len(raw) > 256 * 1024:
        raise Error("Draft exceeds 256 KiB")
    text = raw.decode("utf-8")
    plan, questions = parse_draft(text)
    return plan, questions, hashlib.sha256(raw).hexdigest()


def record_path(plan):
    return private_path("attempts/" + plan["plan_id"] + ".json", ".json")


def record_matches(record, plan, digest, origin):
    if (not isinstance(record, dict) or record.get("version") != 1 or record.get("plan") != plan
            or record.get("draft_sha256") != digest or record.get("api_origin") != origin
            or not isinstance(record.get("history_store_id"), str) or not record["history_store_id"]):
        raise Error("Attempt record differs or is damaged; stop and review, never recreate/retry")


class OneShotAPI:
    def __init__(self, api, plan, digest, origin, path, existing, draft):
        self.api, self.plan, self.digest, self.origin = api, plan, digest, origin
        self.path, self.existing, self.store_id = path, existing, None
        self.draft = draft
        self.post_attempted = False

    def request(self, method, path, body=None, request_id=None):
        if method != "GET":
            op = self.plan["operations"][0]
            expected = reorg.mutation(op, {})
            if ((method, path, body) != expected or request_id != reorg.mutation_id(self.plan, op)
                    or self.existing is not None or not self.store_id):
                raise Error("Only one exact approved creation request is allowed")
            private_path(self.draft, ".md")
            if read_draft(self.draft)[2] != self.digest:
                raise Error("Draft changed during preflight; re-confirm before creation")
            record = {"version": 1, "plan": self.plan, "draft_sha256": self.digest,
                      "api_origin": self.origin, "history_store_id": self.store_id,
                      "mutation_id": request_id}
            exclusive_write(self.path, reorg.canonical(record) + "\n")
            self.existing = record
            self.post_attempted = True
            return self.api.request(method, path, body, request_id)
        result = self.api.request(method, path, body, request_id)
        if path == "/api/history/status":
            self.store_id = (result.get("history_ref") or {}).get("store_id")
            if result.get("split") and not self.store_id:
                raise Error("Split history has no store identity")
            if self.existing and self.existing["history_store_id"] != self.store_id:
                raise Error("History store changed; stop rather than create again")
        if path.startswith("/api/history?") and self.store_id and result.get("store_id") != self.store_id:
            raise Error("History store changed during verification")
        if path == "/api/state" and self.store_id and (result.get("history_ref") or {}).get("store_id") != self.store_id:
            raise Error("Board store changed during preflight/verification")
        return result


def run(command, path, approved=None, ack=False, origin="http://127.0.0.1:12345", api=None):
    path = private_path(path, ".md")
    plan, questions, digest = read_draft(path)
    if command == "preview":
        return {"command": command, "draft": str(path), "draft_sha256": digest,
                "ready_for_confirmation": not bool(questions), "pending_questions": questions,
                "payload": {"project_id": plan["operations"][0]["project_id"], **plan["operations"][0]["body"]},
                "defaults": DEFAULTS, "warnings": reorg.WARNINGS,
                "mutation_id": reorg.mutation_id(plan, plan["operations"][0]), "ok": True}
    if command not in {"apply", "verify"}:
        raise Error("Unknown command")
    if command == "apply" and (approved != digest or questions or not ack):
        raise Error("Apply needs approval of this exact draft hash, no pending questions, and side-effect acknowledgement")
    # Validate the origin even for injected test clients. Never follow external URLs.
    client = reorg.BoardAPI(origin)
    origin = client.base
    attempt = record_path(plan)
    exists = attempt.exists()
    existing = json.loads(attempt.read_text(encoding="utf-8")) if exists else None
    if exists:
        record_matches(existing, plan, digest, origin)
    guarded = OneShotAPI(api if api is not None else client, plan, digest, origin, attempt, existing, path)
    effective = "verify" if existing is not None else command
    result = reorg.execute_plan(plan, ["create_task"], effective, guarded, ack)
    for row in result["operations"]:
        row["request_attempted"] = guarded.post_attempted
        if not guarded.post_attempted and row.get("status") == "unknown_after_request":
            row["status"] = "stopped_before_creation_request"
    result.update(draft=str(path), draft_sha256=digest, requested_command=command,
                  existing_attempt_read_only=existing is not None)
    if existing is not None:
        result["note"] = "Existing attempt: GET verification only; never re-POST. Original side effects are not retrospectively verified."
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["init", "preview", "apply", "verify"])
    parser.add_argument("--draft", required=True, help="Markdown filename inside .kanban-task-create")
    parser.add_argument("--approved-sha256", help="Hash of the exact version explicitly approved by the user")
    parser.add_argument("--ack-no-atomic-guard", action="store_true")
    parser.add_argument("--api", default="http://127.0.0.1:12345")
    args = parser.parse_args(argv)
    try:
        path = private_path(args.draft, ".md")
        if args.command == "init":
            exclusive_write(path, template())
            result = {"ok": True, "draft": str(path), "status": "draft_only_no_board_write"}
        else:
            result = run(args.command, path, args.approved_sha256, args.ack_no_atomic_guard, args.api)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 1
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
