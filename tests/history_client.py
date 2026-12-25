"""Dependency-free ASGI requests, matching the project's isolated test-client pattern."""
import asyncio
import json as json_module
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit

import main


class HistoryClient:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        pass

    def request(self, method, path, json=None, headers=None, params=None):
        if params:
            path += "?" + urlencode(params)
        url = urlsplit(path)
        async def run():
            messages, received = [], False
            body = json_module.dumps(json).encode() if json is not None else b""
            async def receive():
                nonlocal received
                if not received:
                    received = True
                    return {"type": "http.request", "body": body, "more_body": False}
                await asyncio.Event().wait()
            async def send(message):
                messages.append(message)
            await main.app({"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                            "method": method, "scheme": "http", "path": url.path, "raw_path": url.path.encode(),
                            "root_path": "", "query_string": url.query.encode(),
                            "headers": [(b"content-type", b"application/json"), *[(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()]],
                            "client": ("127.0.0.1", 1), "server": ("test", 80)}, receive, send)
            start = next(message for message in messages if message["type"] == "http.response.start")
            payload = b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body")
            def raise_for_status():
                if start["status"] >= 400:
                    raise AssertionError(f"HTTP {start['status']}: {payload.decode()}")
            return SimpleNamespace(status_code=start["status"], json=lambda: json_module.loads(payload),
                                   headers={key.decode().title(): value.decode() for key, value in start["headers"]},
                                   raise_for_status=raise_for_status)
        return asyncio.run(run())

    def get(self, path, **options):
        return self.request("GET", path, **options)

    def post(self, path, **options):
        return self.request("POST", path, **options)

    def patch(self, path, **options):
        return self.request("PATCH", path, **options)

    def delete(self, path, **options):
        return self.request("DELETE", path, **options)
