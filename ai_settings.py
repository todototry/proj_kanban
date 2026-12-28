"""Private local AI connection settings, deliberately outside board state/export.

Only non-secret loopback connection metadata is persisted. Proxy credentials, if
needed, come from the server process environment and never reach the browser.
"""

from __future__ import annotations

import ipaddress
import json
import os
import tempfile
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

CONFIG_PATH = Path(os.environ.get("KANBAN_AI_CONFIG") or (Path.home() / ".config" / "proj-kanban" / "ai.json"))
AUTH_ENV = "KANBAN_AI_API_KEY"
PROTOCOLS = ("anthropic", "openai_responses", "openai_chat")
PROTOCOL_LABELS = {
    "anthropic": "Anthropic Messages",
    "openai_responses": "OpenAI Responses",
    "openai_chat": "OpenAI Chat Completions",
}
MODEL_MAX = 200
BASE_URL_MAX = 2048


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _loopback_host(hostname: str | None) -> bool:
    if not hostname:
        return False
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def normalize_base_url(value) -> str:
    if not isinstance(value, str):
        raise ValueError("Enter a loopback proxy URL such as http://127.0.0.1:15721.")
    text = value.strip()
    if not text or len(text) > BASE_URL_MAX or any(character.isspace() for character in text):
        raise ValueError("Enter a loopback proxy URL such as http://127.0.0.1:15721.")
    try:
        parsed = urlsplit(text)
        port = parsed.port
    except ValueError as exc:
        raise ValueError("Enter a valid loopback proxy URL and port.") from exc
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("The AI proxy URL must use http or https.")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Do not put credentials in the AI proxy URL.")
    if not _loopback_host(parsed.hostname):
        raise ValueError("Only loopback IP addresses such as 127.0.0.1 or ::1 are allowed in this local version.")
    if port is None or not 1 <= port <= 65535:
        raise ValueError("Enter an explicit loopback proxy port between 1 and 65535.")
    if parsed.query or parsed.fragment:
        raise ValueError("The AI proxy URL cannot include a query or fragment.")
    if parsed.path not in {"", "/", "/v1", "/v1/"}:
        raise ValueError("Use the proxy origin, optionally ending in /v1; other base paths are not supported.")
    host = f"[{parsed.hostname}]" if ":" in parsed.hostname else parsed.hostname
    path = "/v1" if parsed.path.rstrip("/") == "/v1" else ""
    return f"{parsed.scheme}://{host}:{port}{path}"


def normalize_settings(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("AI settings must be a JSON object.")
    protocol = data.get("protocol")
    if not isinstance(protocol, str) or protocol not in PROTOCOLS:
        raise ValueError("Choose a supported AI protocol.")
    model = data.get("model")
    if not isinstance(model, str):
        raise ValueError("Enter a model name.")
    model = model.strip()
    if not model or len(model) > MODEL_MAX or any(character in model for character in "\r\n\t"):
        raise ValueError("Enter a single model name of 200 characters or fewer.")
    return {
        "protocol": protocol,
        "base_url": normalize_base_url(data.get("base_url")),
        "model": model,
    }


def validate_candidate(data) -> dict:
    """Validate a complete connection profile without saving it."""
    return normalize_settings(data)


def _connections_match(stored: dict, candidate: dict) -> bool:
    return all(stored.get(key) == candidate.get(key) for key in ("protocol", "base_url", "model"))


def _read_document() -> dict | None:
    try:
        raw = CONFIG_PATH.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise ValueError("Local AI settings could not be read. Check permissions on the private config file.") from exc
    try:
        document = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError("Local AI settings are invalid. Save a loopback profile again in Settings → AI.") from exc
    if not isinstance(document, dict):
        raise ValueError("Local AI settings are invalid. Save a loopback profile again in Settings → AI.")
    settings = normalize_settings(document)
    metadata = {
        "tested_at": document.get("tested_at") if isinstance(document.get("tested_at"), str) else None,
        "tested_protocol": document.get("tested_protocol") if isinstance(document.get("tested_protocol"), str) else None,
        "tested_base_url": document.get("tested_base_url") if isinstance(document.get("tested_base_url"), str) else None,
        "tested_model": document.get("tested_model") if isinstance(document.get("tested_model"), str) else None,
    }
    return {"version": 1, **settings, **metadata}


def _atomic_write(document: dict) -> None:
    parent = CONFIG_PATH.parent
    parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(parent, 0o700)
    except OSError:
        pass
    descriptor, temporary = tempfile.mkstemp(prefix=".ai-", suffix=".json", dir=parent)
    temporary_path = Path(temporary)
    try:
        os.chmod(temporary_path, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_path, CONFIG_PATH)
        os.chmod(CONFIG_PATH, 0o600)
    finally:
        if temporary_path.exists():
            try:
                temporary_path.unlink()
            except OSError:
                pass


def load_settings() -> dict | None:
    document = _read_document()
    if document is None:
        return None
    return {key: document[key] for key in ("protocol", "base_url", "model")}


def load_metadata() -> dict:
    document = _read_document()
    if document is None:
        return {}
    return {
        key: document[key]
        for key in ("tested_at", "tested_protocol", "tested_base_url", "tested_model")
    }


def save_settings(candidate: dict) -> dict:
    settings = validate_candidate(candidate)
    previous = None
    try:
        previous = _read_document()
    except ValueError:
        previous = None
    metadata = {
        "tested_at": None,
        "tested_protocol": None,
        "tested_base_url": None,
        "tested_model": None,
    }
    if previous and _connections_match(previous, settings):
        metadata = {
            key: previous[key]
            for key in ("tested_at", "tested_protocol", "tested_base_url", "tested_model")
        }
    _atomic_write({"version": 1, **settings, **metadata})
    return settings


def record_test(candidate: dict, ok: bool) -> dict:
    """Record a synthetic test only when it matches the saved profile."""
    settings = validate_candidate(candidate)
    try:
        stored = _read_document()
    except ValueError:
        stored = None
    if not stored or not _connections_match(stored, settings):
        return {}
    if ok:
        document = {
            "version": 1,
            **settings,
            "tested_at": now_iso(),
            "tested_protocol": settings["protocol"],
            "tested_base_url": settings["base_url"],
            "tested_model": settings["model"],
        }
    else:
        document = {
            "version": 1,
            **settings,
            "tested_at": None,
            "tested_protocol": None,
            "tested_base_url": None,
            "tested_model": None,
        }
    _atomic_write(document)
    return metadata_of(document)


def metadata_of(stored: dict | None) -> dict:
    if not stored:
        return {"tested_at": None, "verified": False}
    matches = all(
        stored.get(f"tested_{key}") == stored.get(key)
        for key in ("protocol", "base_url", "model")
    )
    tested_at = stored.get("tested_at") if matches and isinstance(stored.get("tested_at"), str) else None
    return {"tested_at": tested_at, "verified": bool(tested_at)}


def auth_configured() -> bool:
    return bool(os.environ.get(AUTH_ENV, "").strip())


def auth_token() -> str | None:
    value = os.environ.get(AUTH_ENV, "").strip()
    return value or None


def public_settings() -> dict:
    """Sanitized projection for the browser. Never includes credentials."""
    error = None
    try:
        stored = _read_document()
    except ValueError as exc:
        stored = None
        error = str(exc)
    if stored is None:
        return {
            "configured": False,
            "settings": None,
            "auth_configured": auth_configured(),
            "auth_env": AUTH_ENV,
            "tested_at": None,
            "verified": False,
            "config_error": error,
        }
    settings = {key: stored[key] for key in ("protocol", "base_url", "model")}
    metadata = metadata_of(stored)
    return {
        "configured": True,
        "settings": settings,
        "auth_configured": auth_configured(),
        "auth_env": AUTH_ENV,
        "tested_at": metadata["tested_at"],
        "verified": metadata["verified"],
        "config_error": None,
    }


def candidate_for_request(data: dict | None) -> dict:
    """Use an explicit candidate, or the saved profile when no candidate is supplied."""
    if data is not None:
        return validate_candidate(data)
    stored = load_settings()
    if stored is None:
        raise ValueError("AI is not configured. Add a loopback profile in Settings → AI.")
    return stored


def clear_test_metadata() -> None:
    """Test helper: clear recorded test metadata without touching profile fields."""
    stored = _read_document()
    if not stored:
        return
    _atomic_write({
        "version": 1,
        **{key: stored[key] for key in ("protocol", "base_url", "model")},
        "tested_at": None,
        "tested_protocol": None,
        "tested_base_url": None,
        "tested_model": None,
    })
