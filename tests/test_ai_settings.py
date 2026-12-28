"""Private AI settings, loopback validation, origin controls and sanitized projection."""

import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

import ai_settings
import main
import task_enrichment
from llm_client import AiError


class AiSettingsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH.write_text(json.dumps({
            "settings": dict(main.DEFAULT_SETTINGS),
            "projects": [{"id": "p1", "name": "Local board", "tasks": []}],
        }), encoding="utf-8")
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.original_service = main.AI_SERVICE

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH = self.paths
        main.AI_SERVICE = self.original_service
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def profile(self, **overrides):
        value = {
            "protocol": "anthropic",
            "base_url": "http://127.0.0.1:15721",
            "model": "fictional-model",
        }
        value.update(overrides)
        return value

    def client(self):
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app),
            base_url="http://127.0.0.1:12345",
        )

    def test_loopback_urls_require_explicit_port_and_no_unexpected_paths(self):
        self.assertEqual(ai_settings.normalize_base_url("http://127.0.0.1:15721"), "http://127.0.0.1:15721")
        self.assertEqual(ai_settings.normalize_base_url("http://127.0.0.1:15721/v1/"), "http://127.0.0.1:15721/v1")
        self.assertEqual(ai_settings.normalize_base_url("https://[::1]:8443/v1"), "https://[::1]:8443/v1")
        for value in [
            "http://localhost:15721",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:15721/other",
            "http://127.0.0.1:15721/v1/messages",
            "http://user:password@127.0.0.1:15721",
            "http://127.0.0.1:15721/?key=secret",
            "http://127.0.0.1:15721/#frag",
            "ftp://127.0.0.1:15721",
            "http://example.com:15721",
            "not a url",
        ]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                ai_settings.normalize_base_url(value)

    def test_private_config_has_restricted_permissions_and_atomic_replacement(self):
        saved = ai_settings.save_settings(self.profile(base_url="http://127.0.0.1:15721/v1/"))
        self.assertEqual(saved["base_url"], "http://127.0.0.1:15721/v1")
        self.assertEqual(stat.S_IMODE(ai_settings.CONFIG_PATH.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(ai_settings.CONFIG_PATH.parent.stat().st_mode), 0o700)
        document = json.loads(ai_settings.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertNotIn("credential", json.dumps(document))
        self.assertNotIn("api_key", document)
        # Saving another profile replaces one independent file and clears stale verification.
        ai_settings.record_test(saved, True)
        self.assertTrue(ai_settings.public_settings()["verified"])
        ai_settings.save_settings(self.profile(model="other-model"))
        projected = ai_settings.public_settings()
        self.assertFalse(projected["verified"])
        self.assertIsNone(projected["tested_at"])
        self.assertEqual(projected["settings"]["model"], "other-model")

    def test_sanitized_projection_never_exposes_proxy_credentials(self):
        with patch.dict(os.environ, {ai_settings.AUTH_ENV: "super-secret-token"}):
            ai_settings.save_settings(self.profile())
            projected = ai_settings.public_settings()
        self.assertTrue(projected["auth_configured"])
        self.assertEqual(projected["auth_env"], ai_settings.AUTH_ENV)
        self.assertNotIn("super-secret-token", json.dumps(projected))
        self.assertNotIn("token", projected)
        self.assertEqual(projected["settings"], self.profile())

    def test_record_test_only_updates_the_saved_profile(self):
        ai_settings.save_settings(self.profile())
        unsaved = self.profile(model="candidate-not-saved")
        self.assertEqual(ai_settings.record_test(unsaved, True), {})
        self.assertFalse(ai_settings.public_settings()["verified"])
        metadata = ai_settings.record_test(self.profile(), True)
        self.assertTrue(metadata["tested_at"])
        self.assertTrue(ai_settings.public_settings()["verified"])
        ai_settings.record_test(self.profile(), False)
        self.assertFalse(ai_settings.public_settings()["verified"])

    def test_corrupt_private_config_is_reported_safely(self):
        ai_settings.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        ai_settings.CONFIG_PATH.write_text("{not json", encoding="utf-8")
        projected = ai_settings.public_settings()
        self.assertFalse(projected["configured"])
        self.assertIn("invalid", projected["config_error"].lower())

    async def test_ai_settings_routes_sanitize_and_reject_cross_origin_requests(self):
        async with self.client() as client:
            response = await client.get("/api/ai/settings")
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertFalse(payload["configured"])
            self.assertEqual(payload["prompt_version"], task_enrichment.PROMPT_VERSION)
            self.assertTrue(any(item["id"] == "checks.criteria" for item in payload["field_contract"]))
            self.assertEqual(payload["stage_defaults"]["backlog"], ["title", "description", "checks.pain", "checks.value", "checks.verify"])
            self.assertNotIn("modes", payload)
            self.assertTrue(all(item["id"] != "checks.class" for item in payload["field_contract"]))

            saved = await client.put("/api/ai/settings", json=self.profile())
            self.assertEqual(saved.status_code, 200)
            self.assertTrue(saved.json()["configured"])
            self.assertFalse(saved.json()["verified"])

            bad = await client.put("/api/ai/settings", json=self.profile(base_url="http://localhost:15721"))
            self.assertEqual(bad.status_code, 400)
            self.assertEqual(bad.json()["detail"]["code"], "invalid_configuration")

            cross = await client.post("/api/ai/test", json=self.profile(), headers={"Origin": "http://evil.example"})
            self.assertEqual(cross.status_code, 403)
            cross_get = await client.get("/api/ai/settings", headers={"Sec-Fetch-Site": "cross-site"})
            self.assertEqual(cross_get.status_code, 403)

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app),
            base_url="http://evil.example",
        ) as client:
            denied = await client.get("/api/ai/settings")
            self.assertEqual(denied.status_code, 403)

    async def test_test_endpoint_does_not_save_candidate_or_tasks_and_returns_safe_errors(self):
        class FakeService:
            def __init__(self, error=None):
                self.error = error
                self.calls = []

            async def test_connection(self, candidate):
                self.calls.append(candidate)
                if self.error:
                    raise self.error
                return {"ok": True, "tested_at": None, "saved_profile": False}

        service = FakeService()
        main.AI_SERVICE = service
        async with self.client() as client:
            candidate = self.profile(model="candidate-only")
            response = await client.post("/api/ai/test", json=candidate)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(service.calls, [candidate])
            self.assertFalse(ai_settings.public_settings()["configured"])
            self.assertFalse(ai_settings.CONFIG_PATH.exists())

            main.AI_SERVICE = FakeService(AiError("upstream_auth", "The local proxy rejected authentication.", 502))
            failed = await client.post("/api/ai/test", json=candidate)
            self.assertEqual(failed.status_code, 502)
            self.assertEqual(failed.json()["detail"], {"code": "upstream_auth", "message": "The local proxy rejected authentication."})

    async def test_ai_configuration_is_separate_from_board_state_export_and_backup(self):
        async with self.client() as client:
            saved = await client.put("/api/ai/settings", json=self.profile(model="private-sentinel-model"))
            self.assertEqual(saved.status_code, 200)
            state = await client.get("/api/state")
            self.assertNotIn("private-sentinel-model", json.dumps(state.json()))
            exported = await client.get("/api/export")
            self.assertEqual(exported.status_code, 200)
            self.assertNotIn("private-sentinel-model", exported.text)
            self.assertNotIn(str(ai_settings.CONFIG_PATH), exported.text)
            backup = await client.post("/api/backup")
            self.assertEqual(backup.status_code, 200)
            backups = list(main.BACKUP_DIR.rglob("*.json"))
            self.assertTrue(backups)
            self.assertTrue(all("private-sentinel-model" not in path.read_text(encoding="utf-8") for path in backups))


if __name__ == "__main__":
    unittest.main()
