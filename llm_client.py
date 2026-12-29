"""Bounded, redacted protocol adapters for an explicitly configured loopback proxy."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass

import ai_settings

MAX_RESPONSE_BYTES = 128 * 1024
CONNECT_TIMEOUT_SECONDS = 5.0
GENERATION_TIMEOUT_SECONDS = 60.0
TEST_TIMEOUT_SECONDS = 15.0
MAX_CONCURRENT_REQUESTS = 5
ALIAS_MAX_CONCURRENT_REQUESTS = 1


class AiError(Exception):
    """Stable public failure: a code and a safe message, never provider details."""

    def __init__(self, code: str, message: str, status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code

    def detail(self) -> dict:
        return {"code": self.code, "message": self.message}


@dataclass
class TransportResponse:
    status_code: int
    content: bytes
    headers: dict | None = None


class HttpxTransport:
    """Real async transport with no redirects and no environment proxy inheritance."""

    async def post(self, url: str, headers: dict, payload: dict, *, timeout: float) -> TransportResponse:
        import httpx

        limits = httpx.Limits(max_connections=1, max_keepalive_connections=0)
        timeout_config = httpx.Timeout(connect=CONNECT_TIMEOUT_SECONDS, read=timeout, write=timeout, pool=CONNECT_TIMEOUT_SECONDS)
        try:
            async with httpx.AsyncClient(
                follow_redirects=False,
                trust_env=False,
                timeout=timeout_config,
                limits=limits,
            ) as client:
                async with client.stream("POST", url, headers=headers, json=payload) as response:
                    chunks = []
                    size = 0
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > MAX_RESPONSE_BYTES:
                            raise AiError("invalid_output", "The AI response was too large to review safely.", 502)
                        chunks.append(chunk)
                    return TransportResponse(response.status_code, b"".join(chunks), dict(response.headers))
        except AiError:
            raise
        except httpx.TimeoutException as exc:
            raise AiError("timeout", "The AI request timed out. Your draft is still here; try again when the proxy is ready.", 504) from exc
        except httpx.RequestError as exc:
            raise AiError("proxy_offline", "The local AI proxy is unavailable. Check that CC Switch and its local proxy are running.", 503) from exc


def endpoint_for(profile: dict) -> str:
    base = profile["base_url"].rstrip("/")
    if base.endswith("/v1"):
        root = base
    else:
        root = base + "/v1"
    protocol = profile["protocol"]
    if protocol == "anthropic":
        return root + "/messages"
    if protocol == "openai_responses":
        return root + "/responses"
    if protocol == "openai_chat":
        return root + "/chat/completions"
    raise AiError("invalid_configuration", "Choose a supported AI protocol.", 400)


def request_for(profile: dict, system_prompt: str, user_prompt: str, token: str | None) -> tuple[str, dict, dict]:
    protocol = profile["protocol"]
    model = profile["model"]
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if protocol == "anthropic":
        headers["anthropic-version"] = "2023-06-01"
        if token:
            headers["x-api-key"] = token
        payload = {
            "model": model,
            "max_tokens": 4096,
            "system": system_prompt,
            "messages": [{"role": "user", "content": user_prompt}],
        }
    elif protocol == "openai_responses":
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = {
            "model": model,
            "instructions": system_prompt,
            "input": user_prompt,
            "max_output_tokens": 4096,
        }
    elif protocol == "openai_chat":
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "max_tokens": 4096,
        }
    else:
        raise AiError("invalid_configuration", "Choose a supported AI protocol.", 400)
    return endpoint_for(profile), headers, payload


def _response_text(protocol: str, envelope) -> str:
    if not isinstance(envelope, dict):
        raise AiError("invalid_output", "The local AI proxy returned an unexpected response.", 502)
    if protocol == "anthropic":
        blocks = envelope.get("content")
        if not isinstance(blocks, list) or not blocks:
            raise AiError("invalid_output", "The local AI proxy returned no reviewable text.", 502)
        pieces = []
        for block in blocks:
            if not isinstance(block, dict) or block.get("type") != "text" or not isinstance(block.get("text"), str):
                raise AiError("invalid_output", "The AI returned unsupported content instead of a task review.", 502)
            pieces.append(block["text"])
        return "".join(pieces)
    if protocol == "openai_responses":
        if isinstance(envelope.get("output_text"), str):
            return envelope["output_text"]
        output = envelope.get("output")
        if not isinstance(output, list) or not output:
            raise AiError("invalid_output", "The local AI proxy returned no reviewable text.", 502)
        pieces = []
        for item in output:
            if not isinstance(item, dict) or item.get("type") != "message":
                raise AiError("invalid_output", "The AI returned unsupported content instead of a task review.", 502)
            content = item.get("content")
            if not isinstance(content, list):
                raise AiError("invalid_output", "The local AI proxy returned unexpected message content.", 502)
            for part in content:
                if not isinstance(part, dict) or part.get("type") not in {"output_text", "text"} or not isinstance(part.get("text"), str):
                    raise AiError("invalid_output", "The AI returned unsupported content instead of a task review.", 502)
                pieces.append(part["text"])
        return "".join(pieces)
    if protocol == "openai_chat":
        choices = envelope.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise AiError("invalid_output", "The local AI proxy returned no reviewable text.", 502)
        message = choices[0].get("message")
        if not isinstance(message, dict) or message.get("tool_calls"):
            raise AiError("invalid_output", "The AI returned unsupported content instead of a task review.", 502)
        content = message.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            pieces = []
            for part in content:
                if not isinstance(part, dict) or part.get("type") not in {"text", "output_text"} or not isinstance(part.get("text"), str):
                    raise AiError("invalid_output", "The AI returned unsupported content instead of a task review.", 502)
                pieces.append(part["text"])
            return "".join(pieces)
        raise AiError("invalid_output", "The local AI proxy returned unexpected message content.", 502)
    raise AiError("invalid_configuration", "Choose a supported AI protocol.", 400)


def _loads_json_object(candidate: str):
    attempts = [candidate]
    repaired = re.sub(r",\s*([}\]])", r"\1", candidate)
    if repaired != candidate:
        attempts.append(repaired)
    for attempt in attempts:
        try:
            value = json.loads(attempt, strict=False)
        except (ValueError, TypeError):
            continue
        if isinstance(value, dict):
            return value
    return None


def strict_json_object(text: str) -> dict:
    """Extract one JSON object even when a model wraps it in prose, code fences or loose JSON."""
    if not isinstance(text, str):
        raise AiError("invalid_output", "The AI did not return a structured task review.", 502)
    stripped = text.strip().lstrip("\ufeff")
    if not stripped:
        raise AiError("invalid_output", "The AI did not return one JSON object. Regenerate and review the next result.", 502)
    for start, character in enumerate(stripped):
        if character != "{":
            continue
        depth = 0
        in_string = False
        escaped = False
        for index in range(start, len(stripped)):
            current = stripped[index]
            if in_string:
                if escaped:
                    escaped = False
                elif current == "\\":
                    escaped = True
                elif current == '"':
                    in_string = False
                continue
            if current == '"':
                in_string = True
            elif current == "{":
                depth += 1
            elif current == "}":
                depth -= 1
                if depth == 0:
                    value = _loads_json_object(stripped[start:index + 1])
                    if value is not None:
                        return value
                    break
    raise AiError("invalid_output", "The AI did not return one JSON object. Regenerate and review the next result.", 502)


class LlmClient:
    def __init__(self, transport=None, max_concurrency: int = MAX_CONCURRENT_REQUESTS):
        if not isinstance(max_concurrency, int) or max_concurrency < 1:
            raise ValueError("max_concurrency must be a positive integer")
        self.transport = transport or HttpxTransport()
        self.max_concurrency = max_concurrency
        self._active = 0

    @property
    def busy(self) -> bool:
        return self._active > 0

    @property
    def active_requests(self) -> int:
        return self._active

    async def complete_json_text(self, profile: dict, system_prompt: str, user_prompt: str, *, timeout: float) -> dict:
        if self._active >= self.max_concurrency:
            raise AiError("busy", "Too many AI requests are still running. Wait for one to finish, then try again.", 429)
        self._active += 1
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        prompt = user_prompt
        try:
            for attempt in range(2):
                remaining = deadline - loop.time()
                if remaining <= 0:
                    raise AiError("timeout", "The AI request timed out. Your draft is still here; try again when the proxy is ready.", 504)
                url, headers, payload = request_for(profile, system_prompt, prompt, ai_settings.auth_token())
                try:
                    response = await asyncio.wait_for(
                        self.transport.post(url, headers, payload, timeout=remaining),
                        timeout=remaining,
                    )
                except AiError:
                    raise
                except asyncio.TimeoutError as exc:
                    raise AiError("timeout", "The AI request timed out. Your draft is still here; try again when the proxy is ready.", 504) from exc
                except Exception as exc:
                    raise AiError("proxy_offline", "The local AI proxy is unavailable. Check that CC Switch and its local proxy are running.", 503) from exc
                status = response.status_code
                if 300 <= status < 400:
                    raise AiError("unsupported_route_model", "The local proxy redirected the AI request. Check the protocol, base URL and model in Settings → AI.", 502)
                if status in {401, 403}:
                    raise AiError("upstream_auth", "The local proxy rejected authentication. Check the proxy profile or set KANBAN_AI_API_KEY for the server.", 502)
                if status == 404:
                    raise AiError("unsupported_route_model", "The selected protocol, route or model is not supported by this proxy.", 502)
                if status == 429:
                    raise AiError("busy", "The AI provider is busy or rate-limited. Wait, then retry explicitly.", 429)
                if 400 <= status < 500:
                    raise AiError("unsupported_route_model", "The local proxy rejected the selected protocol, route or model.", 502)
                if status < 200 or status >= 300:
                    raise AiError("upstream_error", "The local AI proxy could not complete the request. Try again, then check the proxy profile.", 502)
                content = response.content if isinstance(response.content, (bytes, bytearray)) else b""
                if len(content) > MAX_RESPONSE_BYTES:
                    raise AiError("invalid_output", "The AI response was too large to review safely.", 502)
                try:
                    envelope = json.loads(content.decode("utf-8"))
                except (UnicodeDecodeError, ValueError, TypeError) as exc:
                    raise AiError("invalid_output", "The local AI proxy returned an unexpected response.", 502) from exc
                text = _response_text(profile["protocol"], envelope)
                if len(text.encode("utf-8")) > MAX_RESPONSE_BYTES:
                    raise AiError("invalid_output", "The AI response was too large to review safely.", 502)
                try:
                    return strict_json_object(text)
                except AiError as exc:
                    if exc.code != "invalid_output" or attempt == 1:
                        raise
                    prompt = (
                        user_prompt
                        + "\n\nIMPORTANT: Your previous answer was not one valid JSON object. "
                        + "Return only one complete strict JSON object now, with no prose, Markdown or code fences. "
                        + "Keep summary and reasons concise so the JSON is not truncated."
                    )
        finally:
            self._active -= 1
