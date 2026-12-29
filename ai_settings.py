"""Private local AI connection settings, deliberately outside board state/export.

Only non-secret loopback connection metadata is persisted. Multiple named
endpoints and editable model aliases are stored in one private file; one
endpoint is selected as the default. Credentials stay in CC Switch or the
server process environment and never reach the browser.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import threading
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

CONFIG_PATH = Path(os.environ.get("KANBAN_AI_CONFIG") or (Path.home() / ".config" / "proj-kanban" / "ai.json"))
CONFIG_LOCK = threading.RLock()
AUTH_ENV = "KANBAN_AI_API_KEY"
PROTOCOLS = ("anthropic", "openai_responses", "openai_chat")
PROTOCOL_LABELS = {
    "anthropic": "Anthropic Messages",
    "openai_responses": "OpenAI Responses",
    "openai_chat": "OpenAI Chat Completions",
}
MODEL_MAX = 200
BASE_URL_MAX = 2048
NAME_MAX = 120
ENDPOINTS_MAX = 20
ALIASES_MAX = 100
ALIAS_NAME_MAX = 40
ALIAS_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
ENDPOINT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,64}$")
LEGACY_MODEL_ALIASES = {
    "claude": "claude-sonnet-4-20250514",
    "sonnet": "claude-sonnet-4-20250514",
    "opus": "claude-opus-4-1",
    "gpt": "gpt-5",
    "gpt-mini": "gpt-5-mini",
    "gemini": "gemini-2.5-pro",
    "deepseek": "deepseek-chat",
    "qwen": "qwen2.5-32b",
}
DEFAULT_MODEL_ALIASES = {
    "gpt-6.1-sol": "gpt-6.1-sol",
    "gpt-6.2-sol": "gpt-6.2-sol",
    "gpt-6.3-sol": "gpt-6.3-sol",
    "gpt-6.1-luna": "gpt-6.1-luna",
    **LEGACY_MODEL_ALIASES,
    "deepseek": "deepseek-v4.1-flash",
}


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
    path = parsed.path.rstrip("/")
    if path not in {"", "/v1", "/openai/v1", "/anthropic/v1", "/litellm/v1"}:
        raise ValueError("Use the proxy origin, optionally ending in /v1, /openai/v1, /anthropic/v1 or /litellm/v1; other base paths are not supported.")
    host = f"[{parsed.hostname}]" if ":" in parsed.hostname else parsed.hostname
    return f"{parsed.scheme}://{host}:{port}{path}"


def normalize_model_name(value, *, field_label="model") -> str:
    if not isinstance(value, str):
        raise ValueError("Enter a model name or @alias.")
    model = value.strip()
    if not model or len(model) > MODEL_MAX or any(character in model for character in "\r\n\t"):
        raise ValueError("Enter a single model name of 200 characters or fewer.")
    if model.startswith("@"):
        alias = model[1:]
        if not alias or len(alias) > ALIAS_NAME_MAX or not ALIAS_NAME_RE.fullmatch(alias):
            raise ValueError("Model aliases must start with @ followed by letters, digits, dots, underscores or dashes.")
        return "@" + alias
    return model


def normalize_settings(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("AI settings must be a JSON object.")
    protocol = data.get("protocol")
    if not isinstance(protocol, str) or protocol not in PROTOCOLS:
        raise ValueError("Choose a supported AI protocol.")
    return {
        "protocol": protocol,
        "base_url": normalize_base_url(data.get("base_url")),
        "model": normalize_model_name(data.get("model")),
    }


def validate_candidate(data) -> dict:
    """Validate a complete connection profile without saving it."""
    return normalize_settings(data)


def normalize_aliases(data) -> dict:
    if data is None:
        return dict(DEFAULT_MODEL_ALIASES)
    if not isinstance(data, dict):
        raise ValueError("Model aliases must be a JSON object mapping alias names to model IDs.")
    if len(data) > ALIASES_MAX:
        raise ValueError(f"Keep at most {ALIASES_MAX} model aliases.")
    aliases = {}
    for raw_name, raw_target in data.items():
        if not isinstance(raw_name, str):
            raise ValueError("Each model alias name must be text without the @ prefix.")
        name = raw_name.strip().lstrip("@")
        if not name or len(name) > ALIAS_NAME_MAX or not ALIAS_NAME_RE.fullmatch(name):
            raise ValueError("Model aliases may contain letters, digits, dots, underscores and dashes after an optional @ prefix.")
        target = normalize_model_name(raw_target)
        if target.startswith("@"):
            raise ValueError("A model alias must point to a full model ID, not another alias.")
        if name in aliases:
            raise ValueError(f"Model alias @{name} is defined more than once.")
        aliases[name] = target
    return aliases


def resolve_model(model: str, aliases: dict) -> str:
    if not model.startswith("@"):
        return model
    name = model[1:]
    target = aliases.get(name)
    if not target:
        raise ValueError(f"Model alias @{name} is not defined in AI settings.")
    return target


def normalize_endpoint(data, *, existing_id=None) -> dict:
    if not isinstance(data, dict):
        raise ValueError("Each AI endpoint must be a JSON object.")
    allowed = {"id", "name", "protocol", "base_url", "model"}
    unknown = set(data) - allowed
    if unknown:
        raise ValueError("Endpoints accept id, name, protocol, base_url and model only. Keys are not stored here.")
    name = data.get("name")
    if not isinstance(name, str):
        raise ValueError("Enter an endpoint name.")
    name = name.strip()
    if not name or len(name) > NAME_MAX or any(character in name for character in "\r\n\t"):
        raise ValueError(f"Enter one endpoint name of {NAME_MAX} characters or fewer.")
    endpoint_id = data.get("id") if data.get("id") is not None else existing_id
    if endpoint_id is None:
        endpoint_id = "ep_" + uuid.uuid4().hex[:12]
    if not isinstance(endpoint_id, str) or not ENDPOINT_ID_RE.fullmatch(endpoint_id):
        raise ValueError("Endpoint IDs may contain letters, digits, underscores and dashes.")
    settings = normalize_settings(data)
    return {"id": endpoint_id, "name": name, **settings}


def normalize_document(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("AI settings must be a JSON object.")
    version = data.get("version")
    if version == 2:
        raw_endpoints = data.get("endpoints")
        if not isinstance(raw_endpoints, list):
            raise ValueError("AI settings endpoints must be a JSON list.")
        if len(raw_endpoints) > ENDPOINTS_MAX:
            raise ValueError(f"Keep at most {ENDPOINTS_MAX} AI endpoints.")
        aliases = normalize_aliases(data.get("model_aliases") if "model_aliases" in data else None)
        endpoints = []
        seen = set()
        for item in raw_endpoints:
            endpoint = normalize_endpoint(item)
            if endpoint["id"] in seen:
                raise ValueError("Each AI endpoint needs a unique ID.")
            seen.add(endpoint["id"])
            model = endpoint["model"]
            if model.startswith("@"):
                resolve_model(model, aliases)
            endpoints.append(endpoint)
        default_id = data.get("default_endpoint_id")
        if endpoints:
            if not isinstance(default_id, str) or default_id not in seen:
                if len(endpoints) == 1 and default_id is None:
                    default_id = endpoints[0]["id"]
                else:
                    raise ValueError("Choose one existing endpoint as the default.")
        else:
            default_id = None
        return {
            "version": 2,
            "default_endpoint_id": default_id,
            "model_aliases": aliases,
            "endpoints": endpoints,
        }
    if version in (1, None) and {"protocol", "base_url", "model"} <= set(data):
        settings = normalize_settings(data)
        tested_at = data.get("tested_at") if isinstance(data.get("tested_at"), str) else None
        matches = all(
            data.get(f"tested_{key}") == settings[key]
            for key in ("protocol", "base_url", "model")
        )
        last_test = {"ok": True, "at": tested_at} if tested_at and matches else None
        endpoint = {"id": "ep_default", "name": "Default endpoint", **settings}
        return {
            "version": 2,
            "default_endpoint_id": "ep_default",
            "model_aliases": dict(LEGACY_MODEL_ALIASES),
            "endpoints": [endpoint],
            "_last_test": {"ep_default": last_test},
        }
    raise ValueError("Local AI settings are invalid. Save a loopback endpoint again in Settings → AI.")


def _strip_internal(document: dict) -> dict:
    if "_last_test" not in document:
        return document
    document = {key: value for key, value in document.items() if key != "_last_test"}
    return document


def _normalize_with_tests(data) -> dict:
    """Validate a document and attach per-endpoint last_test metadata."""
    version = data.get("version") if isinstance(data, dict) else None
    if version in (1, None) and isinstance(data, dict) and {"protocol", "base_url", "model"} <= set(data):
        return normalize_document(data)
    # Documents written before alias presets existed must retain their implicit mapping.
    if isinstance(data, dict) and "model_aliases" not in data:
        data = {**data, "model_aliases": dict(LEGACY_MODEL_ALIASES)}
    tests = {}
    cleaned = data
    if isinstance(data, dict):
        raw_endpoints = data.get("endpoints")
        if isinstance(raw_endpoints, list):
            cleaned_endpoints = []
            for item in raw_endpoints:
                if isinstance(item, dict):
                    test = item.get("last_test")
                    endpoint_id = item.get("id")
                    if isinstance(endpoint_id, str):
                        if isinstance(test, dict) and isinstance(test.get("ok"), bool) and isinstance(test.get("at"), str):
                            entry = {"ok": test["ok"], "at": test["at"]}
                            if test["ok"] is False and isinstance(test.get("message"), str):
                                entry["message"] = test["message"][:300]
                            tests[endpoint_id] = entry
                        else:
                            tests[endpoint_id] = None
                    cleaned_endpoints.append({key: value for key, value in item.items() if key != "last_test"})
                else:
                    cleaned_endpoints.append(item)
            cleaned = {**data, "endpoints": cleaned_endpoints}
    document = normalize_document(cleaned)
    for endpoint in document["endpoints"]:
        endpoint["last_test"] = tests.get(endpoint["id"])
    return document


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
    try:
        normalized = _normalize_with_tests(document)
    except ValueError as exc:
        raise ValueError(str(exc)) from exc
    if "_last_test" in normalized:
        pending = normalized.pop("_last_test")
        for endpoint in normalized["endpoints"]:
            endpoint["last_test"] = pending.get(endpoint["id"])
    return normalized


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


def default_endpoint(document: dict | None) -> dict | None:
    if not document:
        return None
    target = document.get("default_endpoint_id")
    for endpoint in document.get("endpoints", []):
        if endpoint.get("id") == target:
            return endpoint
    return None


def endpoint_by_id(document: dict | None, endpoint_id: str | None) -> dict | None:
    if not document or not endpoint_id:
        return None
    for endpoint in document.get("endpoints", []):
        if endpoint.get("id") == endpoint_id:
            return endpoint
    return None


def profile_for_endpoint(endpoint: dict, aliases: dict) -> dict:
    return {
        "protocol": endpoint["protocol"],
        "base_url": endpoint["base_url"],
        "model": resolve_model(endpoint["model"], aliases),
    }


def load_active_profile() -> dict | None:
    document = _read_document()
    endpoint = default_endpoint(document)
    if endpoint is None:
        return None
    return profile_for_endpoint(endpoint, document.get("model_aliases", {}))


def load_settings() -> dict | None:
    """Return the resolved default endpoint profile, or None when unconfigured."""
    return load_active_profile()


def load_document() -> dict | None:
    return _read_document()


def save_configuration(payload: dict) -> dict:
    with CONFIG_LOCK:
        return _save_configuration(payload)


def _save_configuration(payload: dict) -> dict:
    """Validate and atomically replace the whole private configuration."""
    if not isinstance(payload, dict):
        raise ValueError("AI settings must be a JSON object.")
    unknown = set(payload) - {"default_endpoint_id", "endpoints", "model_aliases"}
    if unknown:
        raise ValueError("Provide default_endpoint_id, endpoints and model_aliases only. Keys stay in CC Switch or the server environment.")
    if "endpoints" not in payload:
        raise ValueError("Provide the endpoints list.")
    candidate = normalize_document({
        "version": 2,
        "default_endpoint_id": payload.get("default_endpoint_id"),
        "model_aliases": payload.get("model_aliases"),
        "endpoints": payload.get("endpoints"),
    })
    previous = None
    try:
        previous = _read_document()
    except ValueError:
        previous = None
    _preserve_tests(candidate, previous)
    _atomic_write(candidate)
    return candidate


def _preserve_tests(candidate: dict, previous: dict | None) -> None:
    previous_by_id = {item["id"]: item for item in (previous or {}).get("endpoints", [])}
    previous_aliases = (previous or {}).get("model_aliases", {})
    for endpoint in candidate["endpoints"]:
        old = previous_by_id.get(endpoint["id"])
        same = bool(old) and all(old.get(key) == endpoint.get(key) for key in ("protocol", "base_url", "model"))
        if same:
            try:
                same = resolve_model(old.get("model", ""), previous_aliases) == resolve_model(endpoint["model"], candidate["model_aliases"])
            except ValueError:
                same = False
        endpoint["last_test"] = old.get("last_test") if same else None


def record_endpoint_test(endpoint_id: str | None, candidate: dict, ok: bool, message: str | None = None, *, tested_profile: dict | None = None) -> dict | None:
    with CONFIG_LOCK:
        return _record_endpoint_test(endpoint_id, candidate, ok, message, tested_profile=tested_profile)


def _record_endpoint_test(endpoint_id: str | None, candidate: dict, ok: bool, message: str | None = None, *, tested_profile: dict | None = None) -> dict | None:
    """Record a test only when the candidate matches a saved endpoint."""
    if not endpoint_id:
        return None
    try:
        document = _read_document()
    except ValueError:
        return None
    stored = endpoint_by_id(document, endpoint_id)
    if stored is None:
        return None
    normalized = normalize_endpoint(candidate, existing_id=endpoint_id)
    if any(stored.get(key) != normalized.get(key) for key in ("protocol", "base_url", "model")):
        return None
    # Recheck the resolved model after the request: aliases may change in another tab.
    if tested_profile is not None and profile_for_endpoint(stored, document.get("model_aliases", {})) != tested_profile:
        return None
    entry = {"ok": bool(ok), "at": now_iso()}
    if not ok and isinstance(message, str) and message.strip():
        entry["message"] = message.strip()[:300]
    stored["last_test"] = entry
    _atomic_write(document)
    return entry


def add_custom_model_alias(model: str, aliases: dict, *, reserved_names=()) -> None:
    """Add one discoverable alias without changing existing names or targets."""
    if model.startswith("@") or model in aliases.values():
        return
    base = re.sub(r"[^A-Za-z0-9._-]+", "-", model).strip("._-")[:ALIAS_NAME_MAX] or "model"
    name = base
    counter = 2
    while name in aliases or name in reserved_names:
        suffix = f"-{counter}"
        name = base[:ALIAS_NAME_MAX - len(suffix)] + suffix
        counter += 1
    aliases[name] = model


def prepare_endpoint_save(payload: dict) -> dict:
    """Prepare a scoped endpoint operation; no private configuration writes yet."""
    if not isinstance(payload, dict) or set(payload) - {"endpoint_id", "endpoint", "model_aliases"}:
        raise ValueError("Provide endpoint_id, endpoint and model_aliases only.")
    raw = payload.get("endpoint")
    if not isinstance(raw, dict) or set(raw) != {"name", "protocol", "base_url", "model"}:
        raise ValueError("Provide a complete endpoint with name, protocol, base_url and model only.")
    with CONFIG_LOCK:
        previous = _read_document()
        target = resolve_test_target(payload)
        endpoint = target["candidate"]
        aliases = dict((previous or {}).get("model_aliases", DEFAULT_MODEL_ALIASES))
        if endpoint["model"].startswith("@"):
            name = endpoint["model"][1:]
            aliases[name] = target["profile"]["model"]
        else:
            draft_aliases = normalize_aliases(payload["model_aliases"]) if "model_aliases" in payload else {}
            reserved = {name for name, model in draft_aliases.items() if name not in aliases and model != endpoint["model"]}
            add_custom_model_alias(endpoint["model"], aliases, reserved_names=reserved)
        endpoints = [
            {key: item[key] for key in ("id", "name", "protocol", "base_url", "model")}
            for item in (previous or {}).get("endpoints", []) if item["id"] != endpoint["id"]
        ]
        # Keep the original row position when editing an existing endpoint.
        index = next((index for index, item in enumerate((previous or {}).get("endpoints", [])) if item["id"] == endpoint["id"]), len(endpoints))
        endpoints.insert(index, endpoint)
        document = normalize_document({
            "version": 2, "endpoints": endpoints, "model_aliases": aliases,
            "default_endpoint_id": (previous or {}).get("default_endpoint_id") or endpoint["id"],
        })
        _preserve_tests(document, previous)
        return {"previous": previous, "document": document, "candidate": endpoint, "profile": target["profile"]}


def commit_endpoint_save(prepared: dict) -> dict:
    """Atomically save only the prepared endpoint, refusing concurrent configuration changes."""
    with CONFIG_LOCK:
        if _read_document() != prepared["previous"]:
            raise ValueError("AI settings changed during this operation. Refresh and try again; nothing was saved.")
        document = prepared["document"]
        endpoint = endpoint_by_id(document, prepared["candidate"]["id"])
        endpoint["last_test"] = {"ok": True, "at": now_iso()}
        _atomic_write(document)
        return endpoint


def apply_settings_action(payload: dict) -> None:
    """Apply one explicit management action, never an endpoint connection edit."""
    if not isinstance(payload, dict):
        raise ValueError("Provide one AI settings action.")
    action = payload.get("action")
    allowed = {
        "set_default": {"action", "endpoint_id"},
        "delete_endpoint": {"action", "endpoint_id"},
        "save_alias": {"action", "name", "target", "original_name", "expected_target"},
        "delete_alias": {"action", "name", "expected_target"},
    }
    if not isinstance(action, str) or action not in allowed or set(payload) - allowed[action]:
        raise ValueError("Choose one supported AI settings action with its fields only.")
    with CONFIG_LOCK:
        previous = _read_document()
        endpoints = [{key: item[key] for key in ("id", "name", "protocol", "base_url", "model")} for item in (previous or {}).get("endpoints", [])]
        aliases = dict((previous or {}).get("model_aliases", DEFAULT_MODEL_ALIASES))
        default_id = (previous or {}).get("default_endpoint_id")
        if action in {"set_default", "delete_endpoint"}:
            endpoint_id = payload.get("endpoint_id")
            if not isinstance(endpoint_id, str) or endpoint_by_id(previous, endpoint_id) is None:
                raise ValueError("That endpoint is no longer saved. Refresh and try again.")
            if action == "set_default":
                default_id = endpoint_id
            else:
                endpoints = [item for item in endpoints if item["id"] != endpoint_id]
                if default_id == endpoint_id:
                    default_id = endpoints[0]["id"] if endpoints else None
        else:
            raw_name = payload.get("name")
            name = next(iter(normalize_aliases({raw_name: payload.get("target") if action == "save_alias" else "placeholder"})))
            original = payload.get("original_name") if action == "save_alias" else name
            if original is not None:
                if not isinstance(original, str) or original not in aliases or payload.get("expected_target") != aliases[original]:
                    raise ValueError("That model alias changed or was deleted. Refresh and try again; nothing was saved.")
            if action == "delete_alias":
                if any(item["model"] == f"@{name}" for item in endpoints):
                    raise ValueError(f"Model alias @{name} is in use. Change those endpoints first.")
                del aliases[name]
            else:
                if name != original and name in aliases:
                    raise ValueError(f"Model alias @{name} already exists.")
                target = normalize_aliases({name: payload.get("target")})[name]
                if original is not None and original != name:
                    del aliases[original]
                    for item in endpoints:
                        if item["model"] == f"@{original}":
                            item["model"] = f"@{name}"
                aliases[name] = target
        document = normalize_document({"version": 2, "endpoints": endpoints, "model_aliases": aliases, "default_endpoint_id": default_id})
        _preserve_tests(document, previous)
        _atomic_write(document)


def resolve_test_target(payload: dict | None) -> dict:
    """Resolve POST /api/ai/test body into a profile plus optional record target."""
    if payload is None:
        payload = {}
    if not isinstance(payload, dict):
        raise ValueError("The connection test body must be a JSON object.")
    unknown = set(payload) - {"endpoint_id", "endpoint", "model_aliases"}
    if unknown:
        raise ValueError("Provide endpoint_id, endpoint and/or model_aliases only.")
    endpoint_id = payload.get("endpoint_id")
    candidate_data = payload.get("endpoint")
    document = _read_document()
    saved = None
    if endpoint_id is not None:
        if not isinstance(endpoint_id, str):
            raise ValueError("The endpoint ID must be text.")
        saved = endpoint_by_id(document, endpoint_id)
        if saved is None:
            raise ValueError("That endpoint is no longer saved. Save the endpoint, then test again.")
    if candidate_data is not None:
        if not isinstance(candidate_data, dict):
            raise ValueError("The endpoint candidate must be a JSON object.")
        base = ({
            key: saved[key] for key in ("id", "name", "protocol", "base_url", "model")
        } if saved else {"name": "Test candidate", "protocol": "anthropic", "base_url": "http://127.0.0.1:1", "model": "placeholder"})
        merged = {**base, **candidate_data}
        candidate = normalize_endpoint(merged, existing_id=saved["id"] if saved else None)
        record_id = saved["id"] if saved else None
    else:
        if saved is None:
            saved = default_endpoint(document)
        if saved is None:
            raise ValueError("AI is not configured. Add a loopback endpoint in Settings → AI.")
        candidate = {key: saved[key] for key in ("id", "name", "protocol", "base_url", "model")}
        record_id = saved["id"]
    aliases = (document or {}).get("model_aliases", {})
    if "model_aliases" in payload:
        if not isinstance(payload["model_aliases"], dict):
            raise ValueError("Model aliases must be a JSON object mapping alias names to model IDs.")
        aliases = normalize_aliases(payload["model_aliases"])
    profile = profile_for_endpoint(candidate, aliases)
    matches_saved = bool(saved) and all(saved.get(key) == candidate.get(key) for key in ("protocol", "base_url", "model"))
    matches_saved = matches_saved and profile_for_endpoint(saved, (document or {}).get("model_aliases", {})) == profile
    return {
        "profile": profile,
        "candidate": candidate,
        "endpoint_id": saved["id"] if matches_saved else None,
        "saved_endpoint_id": record_id if matches_saved else None,
    }


def metadata_of(endpoint_or_document: dict | None) -> dict:
    if not endpoint_or_document:
        return {"ok": None, "at": None}
    test = endpoint_or_document.get("last_test")
    if isinstance(test, dict):
        return dict(test)
    return {"ok": None, "at": None}


def auth_configured() -> bool:
    return bool(os.environ.get(AUTH_ENV, "").strip())


def auth_token() -> str | None:
    value = os.environ.get(AUTH_ENV, "").strip()
    return value or None


def public_settings() -> dict:
    """Sanitized projection for the browser. Never includes credentials."""
    error = None
    try:
        document = _read_document()
    except ValueError as exc:
        document = None
        error = str(exc)
    if document is None:
        return {
            "configured": False,
            "default_endpoint_id": None,
            "endpoints": [],
            "model_aliases": dict(DEFAULT_MODEL_ALIASES),
            "auth_configured": auth_configured(),
            "auth_env": AUTH_ENV,
            "config_error": error,
        }
    endpoints = []
    for endpoint in document["endpoints"]:
        endpoints.append({
            "id": endpoint["id"],
            "name": endpoint["name"],
            "protocol": endpoint["protocol"],
            "base_url": endpoint["base_url"],
            "model": endpoint["model"],
            "is_default": endpoint["id"] == document["default_endpoint_id"],
            "last_test": endpoint.get("last_test"),
        })
    return {
        "configured": bool(endpoints),
        "default_endpoint_id": document["default_endpoint_id"],
        "endpoints": endpoints,
        "model_aliases": document["model_aliases"],
        "auth_configured": auth_configured(),
        "auth_env": AUTH_ENV,
        "config_error": None,
    }


def candidate_for_request(data: dict | None) -> dict:
    """Resolve a test request or the saved default into a request-ready profile."""
    target = resolve_test_target(data)
    return target["profile"]


def clear_test_metadata() -> None:
    """Test helper: clear recorded test metadata without touching profiles."""
    try:
        document = _read_document()
    except ValueError:
        return
    if not document:
        return
    for endpoint in document["endpoints"]:
        endpoint["last_test"] = None
    _atomic_write(document)
