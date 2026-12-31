"""Ask AI quick mode: streaming protocol adapters, SSE API and private history."""

import asyncio
import copy
import json
import os
import tempfile
import unittest
from contextlib import asynccontextmanager
from pathlib import Path

import httpx

import ai_settings
import ask_ai
import ask_store
import main
from llm_client import AiError, LlmClient, STREAM_MAX_RESPONSE_BYTES, STREAM_MAX_RECEIVED_BYTES


class StreamResponse:
    def __init__(self, chunks, *, status_code=200, headers=None):
        self.chunks = list(chunks)
        self.status_code = status_code
        self.headers = headers if headers is not None else {"content-type": "text/event-stream"}

    async def aiter_bytes(self):
        for chunk in self.chunks:
            if isinstance(chunk, Exception):
                raise chunk
            yield chunk.encode("utf-8") if isinstance(chunk, str) else chunk


class StreamingTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    @asynccontextmanager
    async def stream(self, url, headers, payload, *, timeout):
        self.calls.append({"url": url, "headers": dict(headers), "payload": copy.deepcopy(payload), "timeout": timeout})
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        if isinstance(response, StreamResponse):
            yield response
        else:
            yield StreamResponse(response)


class FakeStreamClient:
    def __init__(self, chunks=("Hello", " world"), error=None, delay=0):
        self.chunks = list(chunks)
        self.error = error
        self.delay = delay
        self.calls = []

    async def stream_text(self, profile, system_prompt, messages, *, timeout):
        self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt,
                           "messages": copy.deepcopy(messages), "timeout": timeout})
        for chunk in self.chunks:
            if self.delay:
                await asyncio.sleep(self.delay)
            yield chunk
        if self.error:
            raise self.error


def anthropic_event(kind, payload):
    return f"event: {kind}\ndata: {json.dumps(payload)}\n\n"


class LlmStreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721", "model": "fictional-model"}
        self.anthropic_chunks = [
            anthropic_event("message_start", {"type": "message_start"}),
            anthropic_event("content_block_delta", {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Hel"}}),
            anthropic_event("content_block_delta", {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "lo"}}),
            anthropic_event("message_stop", {"type": "message_stop"}),
        ]

    async def collect(self, profile, responses, messages=None):
        transport = StreamingTransport(responses)
        output = []
        async for chunk in LlmClient(transport).stream_text(profile, "system prompt", messages or [{"role": "user", "content": "Hi"}], timeout=10.0):
            output.append(chunk)
        return output, transport

    async def test_anthropic_stream_yields_text_deltas_and_payload(self):
        output, transport = await self.collect(self.profile, ["".join(self.anthropic_chunks)])
        self.assertEqual(output, ["Hel", "lo"])
        call = transport.calls[0]
        self.assertTrue(call["payload"]["stream"])
        self.assertEqual(call["payload"]["system"], "system prompt")
        self.assertEqual(call["payload"]["messages"], [{"role": "user", "content": "Hi"}])
        self.assertEqual(call["headers"]["Accept"], "text/event-stream")
        self.assertEqual(call["url"], "http://127.0.0.1:15721/v1/messages")

    async def test_sse_parser_handles_split_frames_utf8_and_crlf(self):
        payload = "".join(self.anthropic_chunks).replace("\n", "\r\n")
        chunks = [payload[:17], payload[17:42], payload[42:80].encode("utf-8"), payload[80:]]
        output, _ = await self.collect(self.profile, [chunks])
        self.assertEqual(output, ["Hel", "lo"])

    async def test_openai_chat_stream_accepts_content_parts_and_done(self):
        profile = {**self.profile, "protocol": "openai_chat"}
        chunks = [
            'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":[{"type":"text","text":" there"}]}}]}\n\n',
            'data: [DONE]\n\n',
        ]
        output, transport = await self.collect(profile, ["".join(chunks)])
        self.assertEqual(output, ["Hi", " there"])
        self.assertEqual(transport.calls[0]["payload"]["messages"][0], {"role": "system", "content": "system prompt"})
        self.assertEqual(transport.calls[0]["payload"]["messages"][1], {"role": "user", "content": "Hi"})
        self.assertNotIn("max_completion_tokens", transport.calls[0]["payload"])
        self.assertNotIn("max_output_tokens", transport.calls[0]["payload"])
        self.assertNotIn("max_tokens", transport.calls[0]["payload"])

    async def test_openai_responses_stream_events(self):
        profile = {**self.profile, "protocol": "openai_responses"}
        chunks = [
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"One"}\n\n',
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":" two"}\n\n',
            'event: response.completed\ndata: {"type":"response.completed"}\n\n',
        ]
        output, transport = await self.collect(profile, [chunks])
        self.assertEqual(output, ["One", " two"])
        self.assertEqual(transport.calls[0]["payload"]["input"], [{"role": "user", "content": "Hi"}])

    async def test_non_stream_json_fallback_returns_whole_text(self):
        output, _ = await self.collect(self.profile, [StreamResponse(
            [json.dumps({"content": [{"type": "text", "text": "Whole answer"}]})],
            headers={"content-type": "application/json"},
        )])
        self.assertEqual(output, ["Whole answer"])

    async def test_stream_errors_and_statuses_are_mapped(self):
        for status, code in [(302, "unsupported_route_model"), (401, "upstream_auth"), (404, "unsupported_route_model"), (429, "busy"), (500, "upstream_error")]:
            with self.subTest(status=status):
                with self.assertRaises(AiError) as caught:
                    await self.collect(self.profile, [StreamResponse([], status_code=status)])
                self.assertEqual(caught.exception.code, code)

        error_event = 'event: error\ndata: {"type":"error","error":{"message":"provider detail"}}\n\n'
        with self.assertRaises(AiError) as caught:
            await self.collect(self.profile, [error_event])
        self.assertEqual(caught.exception.code, "upstream_error")
        self.assertNotIn("provider detail", caught.exception.message)

    async def test_stream_is_incremental_and_releases_active_count_on_close(self):
        first_sent = asyncio.Event()
        release = asyncio.Event()

        class GatedResponse(StreamResponse):
            async def aiter_bytes(self):
                yield b'data: {"choices":[{"delta":{"content":"First"}}]}\n\n'
                first_sent.set()
                await release.wait()
                yield b'data: [DONE]\n\n'

        class GatedTransport:
            @asynccontextmanager
            async def stream(self, url, headers, payload, *, timeout):
                yield GatedResponse([])

        client = LlmClient(GatedTransport())
        profile = {**self.profile, "protocol": "openai_chat"}
        generator = client.stream_text(profile, "s", [{"role": "user", "content": "Hi"}], timeout=5.0)
        self.assertEqual(await asyncio.wait_for(generator.__anext__(), 1.0), "First")
        release.set()
        with self.assertRaises(StopAsyncIteration):
            await generator.__anext__()
        self.assertEqual(client.active_requests, 0)
        self.assertFalse(client.busy)

    async def test_stream_rejects_oversized_response_and_releases_slot(self):
        class HugeResponse(StreamResponse):
            async def aiter_bytes(self):
                yield b"x" * (STREAM_MAX_RECEIVED_BYTES + 1)

        class HugeTransport:
            @asynccontextmanager
            async def stream(self, url, headers, payload, *, timeout):
                yield HugeResponse([])

        client = LlmClient(HugeTransport())
        with self.assertRaises(AiError) as caught:
            async for _ in client.stream_text({**self.profile, "protocol": "openai_chat"}, "s", [{"role": "user", "content": "Hi"}], timeout=5.0):
                pass
        self.assertEqual(caught.exception.code, "invalid_output")
        self.assertEqual(client.active_requests, 0)

    async def test_stream_allows_large_answers_and_many_reasoning_events(self):
        class LargeResponse(StreamResponse):
            async def aiter_bytes(self):
                yield b'data: {"choices":[{"delta":{"content":"' + b"a" * (256 * 1024) + b'"}}]}\n\n'
                # Many ignored reasoning/kuge events must not trip the visible-text limit.
                for _ in range(40):
                    yield b'data: {"choices":[{"delta":{"reasoning":"' + b"r" * 4096 + b'"}}]}\n\n'
                yield b"data: [DONE]\n\n"

        class LargeTransport:
            @asynccontextmanager
            async def stream(self, url, headers, payload, *, timeout):
                yield LargeResponse([])

        output = []
        async for delta in LlmClient(LargeTransport()).stream_text(
                {**self.profile, "protocol": "openai_chat"}, "s", [{"role": "user", "content": "Hi"}], timeout=5.0):
            output.append(delta)
        self.assertEqual(len("".join(output)), 256 * 1024)

    async def test_visible_text_over_stream_limit_is_rejected_clearly(self):
        class HugeTextResponse(StreamResponse):
            async def aiter_bytes(self):
                yield b'data: {"choices":[{"delta":{"content":"' + b"a" * (STREAM_MAX_RESPONSE_BYTES + 1) + b'"}}]}\n\n'

        class HugeTextTransport:
            @asynccontextmanager
            async def stream(self, url, headers, payload, *, timeout):
                yield HugeTextResponse([])

        with self.assertRaises(AiError) as caught:
            async for _ in LlmClient(HugeTextTransport()).stream_text(
                    {**self.profile, "protocol": "openai_chat"}, "s", [{"role": "user", "content": "Hi"}], timeout=5.0):
                pass
        self.assertEqual(caught.exception.code, "invalid_output")
        self.assertIn("too large to display", caught.exception.message)

    async def test_active_concurrency_limit_applies_to_streams(self):
        class SlowTransport:
            @asynccontextmanager
            async def stream(self, url, headers, payload, *, timeout):
                yield StreamResponse(['data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: [DONE]\n\n'])

        client = LlmClient(SlowTransport(), max_concurrency=1)
        generator = client.stream_text({**self.profile, "protocol": "openai_chat"}, "s", [{"role": "user", "content": "Hi"}], timeout=5.0)
        self.assertEqual(await generator.__anext__(), "x")
        with self.assertRaises(AiError) as caught:
            await client.stream_text({**self.profile, "protocol": "openai_chat"}, "s", [{"role": "user", "content": "Hi"}], timeout=5.0).__anext__()
        self.assertEqual(caught.exception.code, "busy")
        await generator.aclose()
        self.assertEqual(client.active_requests, 0)


class AskApiTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.ASK_SERVICE
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })
        self.original_service = main.ASK_SERVICE

    def tearDown(self):
        ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.ASK_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def client(self):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345")

    def parse_events(self, text):
        events = []
        for block in text.strip().split("\n\n"):
            lines = block.splitlines()
            event = next((line[7:] for line in lines if line.startswith("event: ")), "message")
            data = "\n".join(line[6:] for line in lines if line.startswith("data: "))
            events.append((event, json.loads(data) if data else None))
        return events

    async def test_quick_stream_persists_thread_and_returns_sse_events(self):
        fake = FakeStreamClient(["Hel", "lo ", "there"])
        main.ASK_SERVICE = ask_ai.AskService(client=fake)
        async with self.client() as client:
            response = await client.post("/api/ask/quick/stream", json={"question": "  What is up?  "})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIn("text/event-stream", response.headers["content-type"])
            self.assertEqual(response.headers["cache-control"], "no-store")
            events = self.parse_events(response.text)
            self.assertEqual([event for event, _ in events], ["meta", "delta", "delta", "delta", "done"])
            meta = events[0][1]
            self.assertRegex(meta["thread_id"], r"^ask_[0-9a-f]{12}$")
            self.assertEqual(meta["model"], "fictional-model")
            self.assertEqual("".join(payload["text"] for event, payload in events if event == "delta"), "Hello there")
            self.assertEqual(events[-1][1]["status"], "done")

            self.assertFalse(main.DATA_PATH.exists())
            self.assertFalse(main.BACKUP_DIR.exists())
            store_dir = self.root / ".ask_ai"
            self.assertTrue((store_dir / "index.json").is_file())
            thread_file = store_dir / "threads" / f"{meta['thread_id']}.json"
            thread = json.loads(thread_file.read_text())
            self.assertEqual(thread["title"], "What is up?")
            self.assertEqual(thread["messages"][0]["content"], "What is up?")
            self.assertEqual(thread["messages"][1]["content"], "Hello there")
            self.assertEqual(thread["messages"][1]["status"], "done")
            self.assertEqual(fake.calls[0]["profile"]["model"], "fictional-model")
            self.assertIn("Answer the user's question", fake.calls[0]["system"])
            self.assertEqual(fake.calls[0]["messages"], [{"role": "user", "content": "What is up?"}])
            self.assertEqual(fake.calls[0]["timeout"], ask_ai.TIMEOUT_SECONDS)

            listed = await client.get("/api/ask/history")
            self.assertEqual(listed.status_code, 200)
            self.assertEqual(listed.json()["threads"][0]["id"], meta["thread_id"])
            detail = await client.get(f"/api/ask/threads/{meta['thread_id']}")
            self.assertEqual(detail.json()["thread"]["messages"][1]["content"], "Hello there")
            deleted = await client.delete(f"/api/ask/threads/{meta['thread_id']}")
            self.assertEqual(deleted.json(), {"deleted": True, "thread_id": meta["thread_id"]})
            self.assertEqual((await client.get("/api/ask/history")).json()["threads"], [])
            missing = await client.get(f"/api/ask/threads/{meta['thread_id']}")
            self.assertEqual(missing.status_code, 404)
            self.assertEqual((await client.delete(f"/api/ask/threads/{meta['thread_id']}")).status_code, 404)

    async def test_follow_up_sends_completed_history(self):
        fake = FakeStreamClient(["First answer"])
        main.ASK_SERVICE = ask_ai.AskService(client=fake)
        async with self.client() as client:
            first = await client.post("/api/ask/quick/stream", json={"question": "First"})
            thread_id = self.parse_events(first.text)[0][1]["thread_id"]
            fake.chunks = ["Second answer"]
            second = await client.post("/api/ask/quick/stream", json={"question": "Second", "thread_id": thread_id})
            self.assertEqual(second.status_code, 200)
            self.assertEqual(fake.calls[1]["messages"], [
                {"role": "user", "content": "First"},
                {"role": "assistant", "content": "First answer"},
                {"role": "user", "content": "Second"},
            ])
            thread = await client.get(f"/api/ask/threads/{thread_id}")
            self.assertEqual(len(thread.json()["thread"]["messages"]), 4)
            self.assertEqual((await client.get("/api/ask/history")).json()["threads"][0]["title"], "First")

    async def test_stream_failure_keeps_partial_content_and_marks_failed(self):
        fake = FakeStreamClient(["Partial"], error=AiError("timeout", "The AI request timed out. Your draft is still here; try again when the proxy is ready.", 504))
        main.ASK_SERVICE = ask_ai.AskService(client=fake)
        async with self.client() as client:
            response = await client.post("/api/ask/quick/stream", json={"question": "Fail please"})
            self.assertEqual(response.status_code, 200)
            events = self.parse_events(response.text)
            self.assertEqual([event for event, _ in events], ["meta", "delta", "error"])
            self.assertEqual(events[-1][1]["code"], "timeout")
            self.assertIn("timed out", events[-1][1]["message"])
            thread_id = events[0][1]["thread_id"]
            thread = (await client.get(f"/api/ask/threads/{thread_id}")).json()["thread"]
            assistant = thread["messages"][1]
            self.assertEqual(assistant["content"], "Partial")
            self.assertEqual(assistant["status"], "failed")
            self.assertIn("timed out", assistant["error"])

    async def test_unconfigured_ai_returns_json_error_without_creating_history(self):
        ai_settings.save_configuration({"default_endpoint_id": None, "endpoints": [], "model_aliases": {}})
        main.ASK_SERVICE = ask_ai.AskService(client=FakeStreamClient())
        async with self.client() as client:
            response = await client.post("/api/ask/quick/stream", json={"question": "Hello"})
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json()["detail"]["code"], "unconfigured")
            self.assertIn("Settings", response.json()["detail"]["message"])
            self.assertFalse((self.root / ".ask_ai").exists())

    async def test_validation_and_origin_checks(self):
        main.ASK_SERVICE = ask_ai.AskService(client=FakeStreamClient())
        async with self.client() as client:
            empty = await client.post("/api/ask/quick/stream", json={"question": "   "})
            self.assertEqual(empty.status_code, 422)
            too_long = await client.post("/api/ask/quick/stream", json={"question": "x" * (ask_ai.MAX_QUESTION_LENGTH + 1)})
            self.assertEqual(too_long.status_code, 422)
            extra = await client.post("/api/ask/quick/stream", json={"question": "Hi", "mode": "agent"})
            self.assertEqual(extra.status_code, 422)
            cross = await client.post("/api/ask/quick/stream", json={"question": "Hi"}, headers={"Origin": "http://evil.example"})
            self.assertEqual(cross.status_code, 403)
            cross_history = await client.get("/api/ask/history", headers={"Sec-Fetch-Site": "cross-site"})
            self.assertEqual(cross_history.status_code, 403)
            missing_thread = await client.post("/api/ask/quick/stream", json={"question": "Hi", "thread_id": "ask_000000000000"})
            self.assertEqual(missing_thread.status_code, 404)

    async def test_ask_store_is_git_ignored_and_independent_from_board_data(self):
        gitignore = (main.ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        self.assertIn("/.ask_ai/", gitignore)

    async def test_recover_interrupted_runs_at_startup(self):
        store_dir = self.root / ".ask_ai"
        prepared = ask_store.begin_turn(store_dir, "Interrupted")
        ask_store.update_assistant(store_dir, prepared["thread_id"], prepared["message_id"], content="Half", status="streaming")
        asked = ask_store.recover_interrupted(main.ask_directory())
        self.assertEqual(asked, 1)
        self.assertEqual(ask_store.get_thread(store_dir, prepared["thread_id"])["messages"][-1]["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
