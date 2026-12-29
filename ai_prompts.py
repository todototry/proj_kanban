"""Git-tracked editable prompt configuration for AI task enrichment.

The repository file stores only the user-editable instruction layer. The hard
output contracts, field allowlist and safety rules stay in task_enrichment.py
so edits cannot silently replace the structured JSON contract.
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

PROMPT_CONFIG_ENV = "KANBAN_AI_PROMPTS_PATH"
ROOT = Path(__file__).resolve().parent
DEFAULT_PROMPT_PATH = ROOT / "prompts" / "task-ai-enrichment.json"
CONFIG_PATH = Path(os.environ.get(PROMPT_CONFIG_ENV) or DEFAULT_PROMPT_PATH)
SCHEMA_VERSION = 1
MAX_INSTRUCTION_LENGTH = 4000
MAX_TEMPLATE_LENGTH = 4000
ALLOWED_KEYS = {"schema_version", "global_instructions", "field_instructions", "field_templates"}


def default_config() -> dict:
    return {
        "schema_version": SCHEMA_VERSION,
        "global_instructions": "",
        "field_instructions": {},
        "field_templates": {},
    }


def _field_ids() -> set[str]:
    import task_enrichment

    return set(task_enrichment.FIELDS_BY_ID)


def _attention_actions() -> set[str]:
    import task_enrichment

    return set(task_enrichment.ATTENTION_ACTIONS)


def _clean_text(value, label: str, limit: int) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{label} must be text.")
    text = value.strip()
    if len(text) > limit:
        raise ValueError(f"{label} must be {limit:,} characters or fewer.")
    return text


def normalize_config(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("Prompt settings must be a JSON object.")
    unknown = set(data) - ALLOWED_KEYS
    if unknown:
        raise ValueError("Prompt settings accept schema_version, global_instructions, field_instructions and field_templates only.")
    if data.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("Prompt settings schema_version must be 1.")
    global_instructions = _clean_text(data.get("global_instructions", ""), "Global instructions", MAX_INSTRUCTION_LENGTH)

    raw_instructions = data.get("field_instructions", {})
    if raw_instructions is None:
        raw_instructions = {}
    if not isinstance(raw_instructions, dict):
        raise ValueError("field_instructions must be a JSON object mapping field IDs to instructions.")
    allowed_fields = _field_ids()
    field_instructions = {}
    for field, raw in raw_instructions.items():
        if not isinstance(field, str) or field not in allowed_fields:
            raise ValueError("field_instructions contains an unknown field ID.")
        text = _clean_text(raw, f"Instructions for {field}", MAX_INSTRUCTION_LENGTH)
        if text:
            field_instructions[field] = text

    raw_templates = data.get("field_templates", {})
    if raw_templates is None:
        raw_templates = {}
    if not isinstance(raw_templates, dict):
        raise ValueError("field_templates must be a JSON object mapping field IDs to templates.")
    attention_actions = _attention_actions()
    field_templates = {}
    for field, raw in raw_templates.items():
        if not isinstance(field, str) or field not in allowed_fields:
            raise ValueError("field_templates contains an unknown field ID.")
        if field == "title":
            raise ValueError("Title has no bracket template; edit its field instructions instead.")
        if field == "attention_note" and isinstance(raw, dict):
            cleaned = {}
            unknown_actions = set(raw) - attention_actions
            if unknown_actions:
                raise ValueError("attention_note templates may only use known Attention categories.")
            for action, value in raw.items():
                text = _clean_text(value, f"Attention note template for {action}", MAX_TEMPLATE_LENGTH)
                if text:
                    cleaned[action] = text
            if cleaned:
                field_templates[field] = cleaned
        else:
            text = _clean_text(raw, f"Template for {field}", MAX_TEMPLATE_LENGTH)
            if text:
                field_templates[field] = text

    return {
        "schema_version": SCHEMA_VERSION,
        "global_instructions": global_instructions,
        "field_instructions": field_instructions,
        "field_templates": field_templates,
    }


def load_config() -> dict:
    try:
        raw = CONFIG_PATH.read_text(encoding="utf-8")
    except FileNotFoundError:
        return default_config()
    except OSError as exc:
        raise ValueError("Prompt settings could not be read from the configured prompt file.") from exc
    try:
        data = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError("Prompt settings file is not valid JSON.") from exc
    return normalize_config(data)


def _atomic_write(document: dict) -> None:
    parent = CONFIG_PATH.parent
    parent.mkdir(parents=True, exist_ok=True)
    mode = CONFIG_PATH.stat().st_mode & 0o777 if CONFIG_PATH.exists() else 0o644
    descriptor, temporary = tempfile.mkstemp(prefix=".prompts-", suffix=".json", dir=parent)
    temporary_path = Path(temporary)
    try:
        os.chmod(temporary_path, mode)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_path, CONFIG_PATH)
    finally:
        if temporary_path.exists():
            try:
                temporary_path.unlink()
            except OSError:
                pass


def save_config(payload: dict) -> dict:
    document = normalize_config(payload)
    _atomic_write(document)
    return document


def revision(config: dict | None = None) -> str:
    document = config if config is not None else load_config()
    canonical = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]


def display_path(path: Path | None = None) -> str:
    target = Path(path or CONFIG_PATH)
    try:
        return str(target.resolve().relative_to(ROOT))
    except ValueError:
        return str(target)
