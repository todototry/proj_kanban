"""Bounded, redacted protocol adapters for an explicitly configured loopback proxy."""

from __future__ import annotations

import asyncio
import codecs
import json
import re
from contextlib import asynccontextmanager
from dataclasses import dataclass

import ai_settings

MAX_RESPONSE_BYTES = 128 * 1024
STREAM_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
STREAM_MAX_RECEIVED_BYTES = 16 * 1024 * 1024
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

    @asynccontextmanager
    async def stream(self, url: str, headers: dict, payload: dict, *, timeout: float):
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
                    yield response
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


def messages_request_for(profile: dict, system_prompt: str, messages: list[dict], token: str | None,
                         *, stream: bool = False, max_tokens: int = 4096) -> tuple[str, dict, dict]:
    protocol = profile["protocol"]
    model = profile["model"]
    clean = [{"role": item["role"], "content": item["content"]} for item in messages
             if isinstance(item, dict) and item.get("role") in {"user", "assistant"}
             and isinstance(item.get("content"), str) and item["content"].strip()]
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream" if stream else "application/json"}
    if protocol == "anthropic":
        headers["anthropic-version"] = "2023-06-01"
        if token:
            headers["x-api-key"] = token
        payload = {
            "model": model,
            "max_tokens": max_tokens,
            "system": system_prompt,
            "messages": clean,
        }
    elif protocol == "openai_responses":
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = {
            "model": model,
            "instructions": system_prompt,
            "input": clean,
            "max_output_tokens": max_tokens,
        }
    elif protocol == "openai_chat":
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = {
            "model": model,
            "messages": [{"role": "system", "content": system_prompt}, *clean],
            "max_tokens": max_tokens,
        }
    else:
        raise AiError("invalid_configuration", "Choose a supported AI protocol.", 400)
    if stream:
        payload["stream"] = True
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


def _parse_sse_block(raw: str) -> dict | None:
    event = "message"
    data_lines = []
    for line in re.split(r"\r?\n", raw):
        if not line or line.startswith(":"):
            continue
        field, separator, value = line.partition(":")
        if separator and value.startswith(" "):
            value = value[1:]
        if field == "event":
            event = value
        elif field == "data":
            data_lines.append(value)
    if not data_lines:
        return None
    return {"event": event, "data": "\n".join(data_lines)}


async def _iter_sse_events(chunks):
    decoder = codecs.getincrementaldecoder("utf-8")()
    buffer = ""
    async for chunk in chunks:
        if not isinstance(chunk, (bytes, bytearray)):
            chunk = str(chunk).encode("utf-8")
        buffer += decoder.decode(bytes(chunk))
        while True:
            match = re.search(r"\r?\n\r?\n", buffer)
            if not match:
                break
            raw = buffer[:match.start()]
            buffer = buffer[match.end():]
            parsed = _parse_sse_block(raw)
            if parsed:
                yield parsed
    buffer += decoder.decode(b"", final=True)
    if buffer.strip():
        parsed = _parse_sse_block(buffer)
        if parsed:
            yield parsed


def _content_parts(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if not isinstance(value, list):
        return []
    parts = []
    for item in value:
        if isinstance(item, dict) and item.get("type") in {"text", "output_text"} and isinstance(item.get("text"), str):
            parts.append(item["text"])
    return parts


def _stream_event_delta(protocol: str, event: dict) -> tuple[str | None, bool]:
    """Return (text delta, finished) for one provider SSE event."""
    name = event.get("event") or "message"
    data = event.get("data") or ""
    stripped = data.strip()
    if stripped == "[DONE]":
        return None, True
    try:
        payload = json.loads(stripped) if stripped else {}
    except (ValueError, TypeError) as exc:
        raise AiError("invalid_output", "The local AI proxy returned an unexpected stream event.", 502) from exc
    if not isinstance(payload, dict):
        raise AiError("invalid_output", "The local AI proxy returned an unexpected stream event.", 502)
    if protocol == "anthropic":
        kind = payload.get("type") or name
        if kind == "error":
            raise AiError("upstream_error", "The local AI proxy could not complete the request. Try again, then check the proxy profile.", 502)
        if kind == "content_block_delta":
            delta = payload.get("delta")
            if isinstance(delta, dict) and delta.get("type") == "text_delta" and isinstance(delta.get("text"), str):
                return delta["text"], False
        if kind == "content_block_start":
            block = payload.get("content_block")
            if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
                return block["text"], False
        if kind == "message_stop":
            return None, True
        return None, False
    if protocol == "openai_chat":
        if isinstance(payload.get("error"), (dict, str)):
            raise AiError("upstream_error", "The local AI proxy could not complete the request. Try again, then check the proxy profile.", 502)
        choices = payload.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            return None, False
        choice = choices[0]
        delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
        text = "".join(_content_parts(delta.get("content")))
        if text:
            return text, False
        message = choice.get("message") if isinstance(choice.get("message"), dict) else {}
        text = "".join(_content_parts(message.get("content")))
        return (text or None), False
    if protocol == "openai_responses":
        kind = payload.get("type") or name
        if kind in {"error", "response.failed"} or isinstance(payload.get("error"), (dict, str)):
            raise AiError("upstream_error", "The local AI proxy could not complete the request. Try again, then check the proxy profile.", 502)
        if kind == "response.output_text.delta":
            delta = payload.get("delta")
            if isinstance(delta, str):
                return delta, False
        if kind == "response.completed":
            return None, True
        return None, False
    raise AiError("invalid_configuration", "Choose a supported AI protocol.", 400)


def _status_error(status: int) -> None:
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

    async def stream_text(self, profile: dict, system_prompt: str, messages: list[dict], *, timeout: float,
                          max_response_bytes: int = STREAM_MAX_RESPONSE_BYTES,
                          max_received_bytes: int = STREAM_MAX_RECEIVED_BYTES):
        """Yield free-form text deltas from the configured local AI endpoint."""
        if self._active >= self.max_concurrency:
            raise AiError("busy", "Too many AI requests are still running. Wait for one to finish, then try again.", 429)
        self._active += 1
        try:
            url, headers, payload = messages_request_for(profile, system_prompt, messages, ai_settings.auth_token(), stream=True)
            stream_method = getattr(self.transport, "stream", None)
            if stream_method is None:
                response = await self.transport.post(url, {**headers, "Accept": "application/json"},
                                                     {**payload, "stream": False}, timeout=timeout)
                _status_error(response.status_code)
                content = response.content if isinstance(response.content, (bytes, bytearray)) else b""
                if len(content) > max_received_bytes:
                    raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                try:
                    envelope = json.loads(content.decode("utf-8"))
                except (UnicodeDecodeError, ValueError, TypeError) as exc:
                    raise AiError("invalid_output", "The local AI proxy returned an unexpected response.", 502) from exc
                text = _response_text(profile["protocol"], envelope)
                if len(text.encode("utf-8")) > max_response_bytes:
                    raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                if text:
                    yield text
                return
            async with stream_method(url, headers, payload, timeout=timeout) as response:
                _status_error(response.status_code)
                response_headers = {str(key).lower(): str(value) for key, value in dict(response.headers or {}).items()}
                content_type = response_headers.get("content-type", "").lower()
                if "text/event-stream" not in content_type:
                    chunks, size = [], 0
                    async for chunk in response.aiter_bytes():
                        data = bytes(chunk)
                        size += len(data)
                        if size > max_received_bytes:
                            raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                        chunks.append(data)
                    try:
                        envelope = json.loads(b"".join(chunks).decode("utf-8"))
                    except (UnicodeDecodeError, ValueError, TypeError) as exc:
                        raise AiError("invalid_output", "The local AI proxy returned an unexpected response.", 502) from exc
                    text = _response_text(profile["protocol"], envelope)
                    if len(text.encode("utf-8")) > max_response_bytes:
                        raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                    if text:
                        yield text
                    return
                received = 0
                emitted = 0

                async def checked_chunks():
                    nonlocal received
                    async for chunk in response.aiter_bytes():
                        data = bytes(chunk)
                        received += len(data)
                        if received > max_received_bytes:
                            raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                        yield data

                async for event in _iter_sse_events(checked_chunks()):
                    delta, finished = _stream_event_delta(profile["protocol"], event)
                    if delta:
                        emitted += len(delta.encode("utf-8"))
                        if emitted > max_response_bytes:
                            raise AiError("invalid_output", "The AI response was too large to display. Try a narrower question.", 502)
                        yield delta
                    if finished:
                        break
        finally:
            self._active -= 1
