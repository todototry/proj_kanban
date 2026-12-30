"""Private Ask AI conversation history under the board's ignored .ask_ai directory.

The store is deliberately separate from board data/history/export. It keeps one
small index plus one JSON file per conversation so streaming updates never
rewrite the entire chat history.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime
from pathlib import Path

STORE_VERSION = 1
INDEX_FILE = "index.json"
THREADS_DIR = "threads"
THREAD_ID_RE = re.compile(r"^ask_[0-9a-f]{12}$")
MESSAGE_ID_RE = re.compile(r"^msg_[0-9a-f]{12}$")
TITLE_LIMIT = 80
PREVIEW_LIMIT = 140
MESSAGE_LIMIT = 40
STORE_LOCK = threading.RLock()


class AskStoreError(Exception):
    """Readable store failure without exposing local file contents."""


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def clean_text(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def title_for(question: str) -> str:
    title = clean_text(question)
    if not title:
        return "Untitled"
    if len(title) <= TITLE_LIMIT:
        return title
    return title[: TITLE_LIMIT - 3].rstrip() + "..."


def _ensure_directory(directory: Path) -> Path:
    directory = Path(directory)
    try:
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(directory, 0o700)
        threads = directory / THREADS_DIR
        threads.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(threads, 0o700)
    except OSError as exc:
        raise AskStoreError("Ask AI history directory could not be prepared.") from exc
    return directory


def _atomic_write(path: Path, document: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor, temporary = tempfile.mkstemp(prefix=".ask-", suffix=".json", dir=path.parent)
        temporary_path = Path(temporary)
        try:
            os.chmod(temporary_path, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(document, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary_path, path)
            os.chmod(path, 0o600)
        finally:
            if temporary_path.exists():
                try:
                    temporary_path.unlink()
                except OSError:
                    pass
    except OSError as exc:
        raise AskStoreError("Ask AI history could not be saved.") from exc


def _read_json(path: Path) -> dict | None:
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise AskStoreError("Ask AI history could not be read.") from exc
    try:
        value = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise AskStoreError("Ask AI history is unreadable. Inspect .ask_ai before retrying.") from exc
    if not isinstance(value, dict):
        raise AskStoreError("Ask AI history is unreadable. Inspect .ask_ai before retrying.")
    return value


def _thread_path(directory: Path, thread_id: str) -> Path:
    return Path(directory) / THREADS_DIR / (thread_id + ".json")


def _valid_thread_id(thread_id) -> bool:
    return isinstance(thread_id, str) and bool(THREAD_ID_RE.fullmatch(thread_id))


def _empty_index() -> dict:
    return {"version": STORE_VERSION, "threads": []}


def _normalize_index(document: dict | None) -> dict:
    if document is None:
        return _empty_index()
    if (not isinstance(document.get("version"), int)
            or not isinstance(document.get("threads"), list)):
        raise AskStoreError("Ask AI history index is invalid. Inspect .ask_ai before retrying.")
    threads = []
    seen = set()
    for entry in document["threads"]:
        if not isinstance(entry, dict) or not _valid_thread_id(entry.get("id")):
            continue
        if entry["id"] in seen:
            continue
        seen.add(entry["id"])
        threads.append({
            "id": entry["id"],
            "title": str(entry.get("title") or "Untitled"),
            "created_at": entry.get("created_at") if isinstance(entry.get("created_at"), str) else None,
            "updated_at": entry.get("updated_at") if isinstance(entry.get("updated_at"), str) else None,
            "preview": str(entry.get("preview") or ""),
        })
    return {"version": STORE_VERSION, "threads": threads}


def _normalize_thread(document: dict | None, thread_id: str) -> dict | None:
    if document is None:
        return None
    if not isinstance(document, dict) or document.get("id") != thread_id:
        raise AskStoreError("Ask AI conversation is invalid. Inspect .ask_ai before retrying.")
    messages = document.get("messages")
    if not isinstance(messages, list):
        raise AskStoreError("Ask AI conversation is invalid. Inspect .ask_ai before retrying.")
    normalized = {
        "id": thread_id,
        "title": str(document.get("title") or "Untitled"),
        "created_at": document.get("created_at") if isinstance(document.get("created_at"), str) else now_iso(),
        "updated_at": document.get("updated_at") if isinstance(document.get("updated_at"), str) else now_iso(),
        "messages": [],
    }
    for message in messages:
        if not isinstance(message, dict) or message.get("role") not in {"user", "assistant"}:
            continue
        item = {
            "id": message.get("id") if isinstance(message.get("id"), str) else "msg_" + uuid.uuid4().hex[:12],
            "role": message["role"],
            "content": message.get("content") if isinstance(message.get("content"), str) else "",
            "at": message.get("at") if isinstance(message.get("at"), str) else normalized["created_at"],
        }
        if message.get("status") in {"streaming", "done", "cancelled", "failed"}:
            item["status"] = message["status"]
        if isinstance(message.get("error"), str) and message["error"]:
            item["error"] = message["error"]
        normalized["messages"].append(item)
    return normalized


def _load_index(directory: Path) -> dict:
    return _normalize_index(_read_json(Path(directory) / INDEX_FILE))


def _summary(thread: dict) -> dict:
    preview = ""
    for message in reversed(thread.get("messages", [])):
        content = clean_text(message.get("content"))
        if content:
            preview = content[:PREVIEW_LIMIT]
            if len(content) > PREVIEW_LIMIT:
                preview = preview.rstrip() + "..."
            break
    return {
        "id": thread["id"],
        "title": thread["title"],
        "created_at": thread["created_at"],
        "updated_at": thread["updated_at"],
        "preview": preview,
    }


def _save_index(directory: Path, index: dict) -> None:
    index["threads"] = sorted(index["threads"], key=lambda item: (item.get("updated_at") or "", item.get("id") or ""), reverse=True)
    _atomic_write(Path(directory) / INDEX_FILE, index)


def _upsert_index(directory: Path, thread: dict, index: dict | None = None) -> None:
    index = index if index is not None else _load_index(directory)
    summary = _summary(thread)
    replaced = False
    for position, entry in enumerate(index["threads"]):
        if entry.get("id") == thread["id"]:
            index["threads"][position] = summary
            replaced = True
            break
    if not replaced:
        index["threads"].append(summary)
    _save_index(directory, index)


def list_threads(directory: Path) -> list[dict]:
    with STORE_LOCK:
        index = _load_index(Path(directory))
        threads = sorted(index["threads"], key=lambda item: (item.get("updated_at") or "", item.get("id") or ""), reverse=True)
        return [dict(entry) for entry in threads]


def get_thread(directory: Path, thread_id: str) -> dict | None:
    if not _valid_thread_id(thread_id):
        return None
    with STORE_LOCK:
        document = _read_json(_thread_path(Path(directory), thread_id))
        return _normalize_thread(document, thread_id)


def _conversation_messages(thread: dict, question: str) -> list[dict]:
    history = []
    for message in thread.get("messages", []):
        content = message.get("content", "")
        if not isinstance(content, str) or not content.strip():
            continue
        if message.get("role") == "assistant" and message.get("status", "done") != "done":
            continue
        history.append({"role": message["role"], "content": content})
    history.append({"role": "user", "content": question})
    return history[-MESSAGE_LIMIT:]


def begin_turn(directory: Path, question: str, thread_id: str | None = None) -> dict:
    question = question.strip() if isinstance(question, str) else ""
    if not question:
        raise ValueError("Enter a question before sending.")
    if thread_id is not None and not _valid_thread_id(thread_id):
        raise ValueError("Conversation ID is invalid.")
    with STORE_LOCK:
        directory = _ensure_directory(Path(directory))
        if thread_id is None:
            stamp = now_iso()
            thread = {
                "id": "ask_" + uuid.uuid4().hex[:12],
                "title": title_for(question),
                "created_at": stamp,
                "updated_at": stamp,
                "messages": [],
            }
        else:
            thread = _normalize_thread(_read_json(_thread_path(directory, thread_id)), thread_id)
            if thread is None:
                raise LookupError("Conversation not found.")
        messages_for_llm = _conversation_messages(thread, question)
        stamp = now_iso()
        user_message = {
            "id": "msg_" + uuid.uuid4().hex[:12],
            "role": "user",
            "content": question,
            "at": stamp,
        }
        assistant_message = {
            "id": "msg_" + uuid.uuid4().hex[:12],
            "role": "assistant",
            "content": "",
            "at": stamp,
            "status": "streaming",
        }
        thread["messages"].extend([user_message, assistant_message])
        thread["updated_at"] = stamp
        _atomic_write(_thread_path(directory, thread_id or thread["id"]), thread)
        _upsert_index(directory, thread)
        return {
            "thread": thread,
            "thread_id": thread["id"],
            "message_id": assistant_message["id"],
            "messages": messages_for_llm,
        }


def update_assistant(directory: Path, thread_id: str, message_id: str, *, content: str | None = None,
                     status: str | None = None, error: str | None = None) -> dict:
    if not _valid_thread_id(thread_id) or not isinstance(message_id, str) or not MESSAGE_ID_RE.fullmatch(message_id):
        raise AskStoreError("Ask AI message identity is invalid.")
    with STORE_LOCK:
        directory = Path(directory)
        thread = _normalize_thread(_read_json(_thread_path(directory, thread_id)), thread_id)
        if thread is None:
            raise AskStoreError("Conversation not found while saving the response.")
        target = next((message for message in thread["messages"]
                       if message.get("id") == message_id and message.get("role") == "assistant"), None)
        if target is None:
            raise AskStoreError("Response message not found while saving.")
        if content is not None:
            target["content"] = content
        if status is not None:
            target["status"] = status
        if error is not None:
            target["error"] = error
        elif "error" in target and status in {"streaming", "done"}:
            target.pop("error", None)
        thread["updated_at"] = now_iso()
        _atomic_write(_thread_path(directory, thread_id), thread)
        _upsert_index(directory, thread)
        return thread


def delete_thread(directory: Path, thread_id: str) -> bool:
    if not _valid_thread_id(thread_id):
        return False
    with STORE_LOCK:
        directory = Path(directory)
        path = _thread_path(directory, thread_id)
        existed = path.exists()
        if existed:
            try:
                path.unlink()
            except OSError as exc:
                raise AskStoreError("Ask AI conversation could not be deleted.") from exc
        index = _load_index(directory)
        remaining = [entry for entry in index["threads"] if entry.get("id") != thread_id]
        if len(remaining) != len(index["threads"]) or existed:
            index["threads"] = remaining
            _save_index(directory, index)
        return existed


def recover_interrupted(directory: Path) -> int:
    """Mark leftover streaming messages as cancelled after a server restart."""
    with STORE_LOCK:
        directory = Path(directory)
        if not (directory / INDEX_FILE).exists() and not (directory / THREADS_DIR).is_dir():
            return 0
        index = _load_index(directory)
        changed = 0
        for entry in index["threads"]:
            thread_id = entry.get("id")
            if not _valid_thread_id(thread_id):
                continue
            path = _thread_path(directory, thread_id)
            document = _read_json(path)
            if document is None:
                continue
            thread = _normalize_thread(document, thread_id)
            if thread is None:
                continue
            updated = False
            for message in thread["messages"]:
                if message.get("role") == "assistant" and message.get("status") == "streaming":
                    message["status"] = "cancelled"
                    message["error"] = "The response was interrupted."
                    updated = True
                    changed += 1
            if updated:
                thread["updated_at"] = now_iso()
                _atomic_write(path, thread)
                entry.update(_summary(thread))
        if changed:
            _save_index(directory, index)
        return changed
