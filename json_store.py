"""A readable two-file store with a checksummed, recoverable publication journal.

Callers hold the board's LOCK. This is a single-process store, not a multi-worker DB.
The journal is the commit decision: recovery rolls forward, never silently rolls back.
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

import history_store


class StoreError(ValueError):
    pass


def encode(document):
    return (json.dumps(document, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_bytes(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
        sync_directory(path.parent)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def validate_state(data):
    if not isinstance(data, dict) or not isinstance(data.get("projects"), list):
        raise StoreError("Invalid board state")
    seen = set()
    for project in data["projects"]:
        if not isinstance(project, dict) or not isinstance(project.get("id"), str) or not project["id"]:
            raise StoreError("Invalid project identity")
        for item in [project, *project.get("tasks", []), *project.get("milestones", [])]:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"] or item["id"] in seen:
                raise StoreError("Missing or duplicate board identity")
            seen.add(item["id"])
    return data


def history_reference(history):
    return {"schema_version": 1, "store_id": history["store_id"], "revision": history["revision"],
            "sha256": document_digest(history)}


def document_digest(document):
    """Stable across JSON readers: 1.0 and 1 carry the same JSON numeric value."""
    def normalized(value):
        if isinstance(value, dict):
            return {key: normalized(item) for key, item in value.items()}
        if isinstance(value, list):
            return [normalized(item) for item in value]
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return value
    return digest(json.dumps(normalized(document), ensure_ascii=False, sort_keys=True,
                             separators=(",", ":"), allow_nan=False).encode("utf-8"))


def validate_pair(data, history):
    validate_state(data)
    if "focus_history" in data or "cares_history" in data:
        raise StoreError("Split state must not contain historical arrays")
    history_store.validate_history(history)
    if data.get("history_ref") != history_reference(history):
        raise StoreError("State and history do not belong to the same saved revision")
    for project in data["projects"]:
        for task in project.get("tasks", []):
            summary = task.get("history_summary")
            if (not isinstance(summary, dict) or any(type(summary.get(key)) is not bool for key in ("has_agreement_history", "alignment_recorded"))
                    or "resume_stage" not in task or task["resume_stage"] is not None and task["resume_stage"] not in history_store.NORMAL_STAGES):
                raise StoreError("Split tasks require valid operational history summaries")
        for item in [*project.get("tasks", []), *project.get("milestones", [])]:
            if any(key in item for key in ("action_log", "agreement_shifts", "scope_shifts")):
                raise StoreError("Split state must not contain historical arrays")
        plate = project.get("plate") or {}
        if plate.get("reviews") or any(not entry.get("active") or "bandwidth_log" in entry for entry in plate.get("entries", [])):
            raise StoreError("Split Today state must contain only current entries")
    entry_ids = [entry.get("id") for project in data["projects"] for entry in (project.get("plate") or {}).get("entries", [])]
    if any(not isinstance(identity, str) or not identity for identity in entry_ids) or len(set(entry_ids)) != len(entry_ids):
        raise StoreError("Current Today entries require unique identities")
    return data, history


def validate_backup(target):
    target = Path(target)
    manifest = json.loads((target / "manifest.json").read_bytes())
    if manifest.get("schema_version") != 1 or digest((target / "data.json").read_bytes()) != manifest.get("data_sha256"):
        raise StoreError("Backup state checksum is invalid")
    if "history_sha256" in manifest:
        if digest((target / "history.json").read_bytes()) != manifest["history_sha256"]:
            raise StoreError("Backup history checksum is invalid")
        validate_pair(json.loads((target / "data.json").read_bytes()), json.loads((target / "history.json").read_bytes()))
    if "ledger_sha256" in manifest:
        ledger_path = target / "ledger.sqlite3"
        if not ledger_path.is_file() or digest(ledger_path.read_bytes()) != manifest["ledger_sha256"]:
            raise StoreError("Backup dispatch ledger checksum is invalid")
    return manifest


class JsonStore:
    def __init__(self, data_path):
        self.data_path = Path(data_path)
        self.history_path = self.data_path.with_name("history.json")
        self.journal_path = self.data_path.with_name(".pending-transaction.json")

    def recover(self):
        if not self.journal_path.exists():
            return False
        try:
            journal = json.loads(self.journal_path.read_bytes())
            content = journal["transaction"]
            if journal.get("schema_version") != 1 or journal["sha256"] != digest(encode(content)):
                raise StoreError("Transaction journal checksum or version is invalid")
            data, history = content["data"], content["history"]
            validate_pair(data, history)
            # Refuse stale/foreign journals rather than overwriting newer or edited files.
            for key, path, document in [("data", self.data_path, data), ("history", self.history_path, history)]:
                current = digest(path.read_bytes()) if path.exists() else None
                if current not in (content["base"][key], digest(encode(document))):
                    raise StoreError("Pending transaction conflicts with current files; restore a complete backup")
            atomic_bytes(self.history_path, encode(history))
            atomic_bytes(self.data_path, encode(data))
            self.journal_path.unlink()
            sync_directory(self.data_path.parent)
            return True
        except (KeyError, TypeError, ValueError, OSError) as exc:
            raise StoreError(f"History transaction recovery failed: {exc}") from exc

    def load(self):
        self.recover()
        try:
            data = json.loads(self.data_path.read_bytes())
            if "history_ref" not in data:
                if self.history_path.exists():
                    raise StoreError("Unpaired history file exists; use a complete backup or explicit import")
                return validate_state(data), None
            if not self.history_path.is_file():
                raise StoreError("history.json is missing; restore it with its matching data.json")
            return validate_pair(data, json.loads(self.history_path.read_bytes()))
        except (ValueError, OSError, TypeError) as exc:
            raise StoreError(f"Could not read the board/history store: {exc}") from exc

    def commit(self, data, history):
        self.recover()
        validate_pair(data, history)
        content = {"base": {"data": digest(self.data_path.read_bytes()) if self.data_path.exists() else None,
                            "history": digest(self.history_path.read_bytes()) if self.history_path.exists() else None},
                   "data": data, "history": history}
        journal = {"schema_version": 1, "sha256": digest(encode(content)), "transaction": content}
        atomic_bytes(self.journal_path, encode(journal))
        self.recover()

    def backup(self, target, extra_files=None):
        """An immutable directory; manifest is published last as its completion marker."""
        data, history = self.load()
        target = Path(target)
        if target.exists():
            raise StoreError("Backup target already exists; it will not be overwritten")
        target.mkdir(parents=True)
        state_bytes = self.data_path.read_bytes()
        atomic_bytes(target / "data.json", state_bytes)
        manifest = {"schema_version": 1, "data_sha256": digest(state_bytes)}
        if history is not None:
            history_bytes = self.history_path.read_bytes()
            atomic_bytes(target / "history.json", history_bytes)
            manifest.update(history_sha256=digest(history_bytes), store_id=history["store_id"], revision=history["revision"])
        if extra_files is not None:
            extra = extra_files(target)
            if isinstance(extra, dict):
                manifest.update(extra)
        atomic_bytes(target / "manifest.json", encode(manifest))
        return manifest
