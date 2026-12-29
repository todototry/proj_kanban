"""Private AI settings: multiple loopback endpoints, default choice, model aliases and projections."""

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

    def endpoint(self, **overrides):
        value = {
            "id": "ep_local",
            "name": "CC Switch",
            "protocol": "anthropic",
            "base_url": "http://127.0.0.1:15721",
            "model": "fictional-model",
        }
        value.update(overrides)
        return value

    def configuration(self, **overrides):
        value = {
            "default_endpoint_id": "ep_local",
            "endpoints": [self.endpoint()],
            "model_aliases": {"fictional": "fictional-model"},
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
        self.assertEqual(ai_settings.normalize_base_url("http://127.0.0.1:6655/openai/v1/"), "http://127.0.0.1:6655/openai/v1")
        self.assertEqual(ai_settings.normalize_base_url("http://127.0.0.1:6655/anthropic/v1"), "http://127.0.0.1:6655/anthropic/v1")
        self.assertEqual(ai_settings.normalize_base_url("http://127.0.0.1:6655/litellm/v1"), "http://127.0.0.1:6655/litellm/v1")
        for value in [
            "http://localhost:15721",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:15721/other",
            "http://127.0.0.1:15721/openai",
            "http://127.0.0.1:15721/other/v1",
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

    def test_prefixed_proxy_base_urls_keep_their_vendor_route(self):
        from llm_client import endpoint_for

        self.assertEqual(
            endpoint_for({"protocol": "openai_chat", "base_url": "http://127.0.0.1:6655/openai/v1"}),
            "http://127.0.0.1:6655/openai/v1/chat/completions",
        )
        self.assertEqual(
            endpoint_for({"protocol": "anthropic", "base_url": "http://127.0.0.1:6655/anthropic/v1"}),
            "http://127.0.0.1:6655/anthropic/v1/messages",
        )

    def test_multiple_endpoints_default_aliases_permissions_and_atomic_replacement(self):
        config = self.configuration(
            endpoints=[
                self.endpoint(id="ep_cc", name="CC Switch", base_url="http://127.0.0.1:15721/v1/"),
                self.endpoint(id="ep_vllm", name="Local vLLM", protocol="openai_chat", base_url="http://127.0.0.1:8000/v1", model="local-model"),
            ],
            default_endpoint_id="ep_vllm",
            model_aliases={"local": "local-model"},
        )
        saved = ai_settings.save_configuration(config)
        self.assertEqual(saved["default_endpoint_id"], "ep_vllm")
        self.assertEqual(saved["endpoints"][0]["base_url"], "http://127.0.0.1:15721/v1")
        self.assertEqual(stat.S_IMODE(ai_settings.CONFIG_PATH.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(ai_settings.CONFIG_PATH.parent.stat().st_mode), 0o700)
        document = json.loads(ai_settings.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertNotIn("credential", json.dumps(document))
        self.assertNotIn("api_key", document)
        self.assertEqual(document["version"], 2)
        self.assertEqual(ai_settings.load_active_profile(), {
            "protocol": "openai_chat",
            "base_url": "http://127.0.0.1:8000/v1",
            "model": "local-model",
        })
        projected = ai_settings.public_settings()
        self.assertTrue(projected["configured"])
        self.assertEqual([item["id"] for item in projected["endpoints"]], ["ep_cc", "ep_vllm"])
        self.assertEqual(projected["default_endpoint_id"], "ep_vllm")
        self.assertTrue(all(not item["is_default"] for item in projected["endpoints"] if item["id"] != "ep_vllm"))
        self.assertNotIn("verified", projected)
        self.assertNotIn("tested_at", projected)

        # Saving another configuration replaces one independent file and preserves tests only for unchanged endpoints.
        ai_settings.record_endpoint_test("ep_cc", config["endpoints"][0], True)
        updated = json.loads(json.dumps(config))
        updated["endpoints"][0]["model"] = "other-model"
        ai_settings.save_configuration(updated)
        projected = ai_settings.public_settings()
        self.assertEqual(projected["endpoints"][0]["model"], "other-model")
        self.assertIsNone(projected["endpoints"][0]["last_test"])
        self.assertEqual(projected["default_endpoint_id"], "ep_vllm")

    def test_model_aliases_resolve_and_invalid_references_are_rejected(self):
        config = self.configuration(
            endpoints=[self.endpoint(model="@sonnet")],
            model_aliases={"sonnet": "claude-sonnet-4-20250514"},
        )
        saved = ai_settings.save_configuration(config)
        self.assertEqual(saved["endpoints"][0]["model"], "@sonnet")
        self.assertEqual(ai_settings.load_active_profile()["model"], "claude-sonnet-4-20250514")
        projected = ai_settings.public_settings()
        self.assertEqual(projected["model_aliases"], {"sonnet": "claude-sonnet-4-20250514"})
        self.assertEqual(projected["endpoints"][0]["model"], "@sonnet")

        for bad in [
            self.configuration(endpoints=[self.endpoint(model="@missing")], model_aliases={}),
            self.configuration(model_aliases={"sonnet": "@another"}),
            self.configuration(model_aliases={"bad name": "model-id"}),
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ai_settings.save_configuration(bad)

        # Exposing the alias is enough; full model ID still appears only in the alias map, not as endpoint model.
        self.assertEqual(projected["endpoints"][0]["model"], "@sonnet")

    def test_new_configuration_offers_model_presets_without_writing_or_overriding_saved_aliases(self):
        presets = ai_settings.public_settings()["model_aliases"]
        self.assertEqual(next(iter(presets)), "gpt-6.1-sol")
        for model in ("gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.3-sol", "gpt-6.1-luna"):
            self.assertEqual(presets[model], model)
        self.assertEqual(presets["deepseek"], "deepseek-v4.1-flash")
        self.assertFalse(ai_settings.CONFIG_PATH.exists())
        presets["deepseek"] = "edited-draft"
        self.assertEqual(ai_settings.DEFAULT_MODEL_ALIASES["deepseek"], "deepseek-v4.1-flash")

        for aliases in ({}, {"deepseek": "existing-model", "custom": "custom-model"}):
            with self.subTest(aliases=aliases):
                ai_settings.save_configuration(self.configuration(model_aliases=aliases))
                before = ai_settings.CONFIG_PATH.read_bytes()
                self.assertEqual(ai_settings.public_settings()["model_aliases"], aliases)
                self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)

        # Old files with implicit presets keep their original resolved model, without migration writes.
        for legacy in [
            {"version": 1, **{key: value for key, value in self.endpoint(model="@deepseek").items() if key in ("protocol", "base_url", "model")}},
            {"version": 2, "default_endpoint_id": "ep_local", "endpoints": [self.endpoint(model="@deepseek")]},
        ]:
            ai_settings.CONFIG_PATH.write_text(json.dumps(legacy), encoding="utf-8")
            before = ai_settings.CONFIG_PATH.read_bytes()
            self.assertEqual(ai_settings.load_active_profile()["model"], "deepseek-chat")
            self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)

    def test_default_endpoint_must_exist_and_legacy_profile_migrates(self):
        with self.assertRaises(ValueError):
            ai_settings.save_configuration(self.configuration(
                endpoints=[self.endpoint(id="ep_a"), self.endpoint(id="ep_b", name="B")],
                default_endpoint_id="ep_missing",
            ))
        single = ai_settings.save_configuration(self.configuration(default_endpoint_id=None))
        self.assertEqual(single["default_endpoint_id"], "ep_local")
        with self.assertRaises(ValueError):
            ai_settings.save_configuration(self.configuration(endpoints=[{"name": "x", "protocol": "anthropic", "base_url": "http://127.0.0.1:15721", "model": "m", "api_key": "secret"}]))

        ai_settings.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        ai_settings.CONFIG_PATH.write_text(json.dumps({
            "version": 1,
            "protocol": "anthropic",
            "base_url": "http://127.0.0.1:15721/v1",
            "model": "legacy-model",
            "tested_at": "2026-12-28T16:00:00+08:00",
            "tested_protocol": "anthropic",
            "tested_base_url": "http://127.0.0.1:15721/v1",
            "tested_model": "legacy-model",
        }), encoding="utf-8")
        projected = ai_settings.public_settings()
        self.assertTrue(projected["configured"])
        self.assertEqual(len(projected["endpoints"]), 1)
        migrated = projected["endpoints"][0]
        self.assertEqual(migrated["id"], "ep_default")
        self.assertEqual(migrated["name"], "Default endpoint")
        self.assertEqual(migrated["model"], "legacy-model")
        self.assertEqual(migrated["last_test"], {"ok": True, "at": "2026-12-28T16:00:00+08:00"})
        self.assertIn("sonnet", projected["model_aliases"])
        self.assertEqual(ai_settings.load_active_profile()["model"], "legacy-model")

    def test_sanitized_projection_never_exposes_proxy_credentials(self):
        with patch.dict(os.environ, {ai_settings.AUTH_ENV: "super-secret-token"}):
            ai_settings.save_configuration(self.configuration())
            projected = ai_settings.public_settings()
        self.assertTrue(projected["auth_configured"])
        self.assertEqual(projected["auth_env"], ai_settings.AUTH_ENV)
        serialized = json.dumps(projected)
        self.assertNotIn("super-secret-token", serialized)
        self.assertNotIn("token", projected)
        self.assertEqual(projected["endpoints"][0]["protocol"], "anthropic")

    def test_record_test_only_updates_matching_saved_endpoint(self):
        config = self.configuration()
        ai_settings.save_configuration(config)
        unsaved = self.endpoint(id="ep_other", model="candidate-not-saved")
        self.assertIsNone(ai_settings.record_endpoint_test("ep_missing", unsaved, True))
        candidate = self.endpoint(model="candidate-not-saved")
        self.assertIsNone(ai_settings.record_endpoint_test("ep_local", candidate, True))
        self.assertIsNone(ai_settings.public_settings()["endpoints"][0]["last_test"])

        entry = ai_settings.record_endpoint_test("ep_local", self.endpoint(), True)
        self.assertTrue(entry["ok"])
        self.assertTrue(entry["at"])
        self.assertEqual(ai_settings.public_settings()["endpoints"][0]["last_test"], entry)
        failed = ai_settings.record_endpoint_test("ep_local", self.endpoint(), False, "Proxy offline")
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["message"], "Proxy offline")
        self.assertEqual(ai_settings.public_settings()["endpoints"][0]["last_test"], failed)

    async def test_corrupt_private_config_is_reported_safely(self):
        ai_settings.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        ai_settings.CONFIG_PATH.write_text("{not json", encoding="utf-8")
        projected = ai_settings.public_settings()
        self.assertFalse(projected["configured"])
        self.assertEqual(projected["endpoints"], [])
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

            saved = await client.put("/api/ai/settings", json=self.configuration(endpoints=[self.endpoint(model="@fictional")]))
            self.assertEqual(saved.status_code, 200)
            self.assertTrue(saved.json()["configured"])
            self.assertEqual(saved.json()["default_endpoint_id"], "ep_local")
            self.assertEqual(saved.json()["endpoints"][0]["model"], "@fictional")
            self.assertEqual(saved.json()["model_aliases"], {"fictional": "fictional-model"})

            bad = await client.put("/api/ai/settings", json=self.configuration(endpoints=[self.endpoint(base_url="http://localhost:15721")]))
            self.assertEqual(bad.status_code, 400)
            self.assertEqual(bad.json()["detail"]["code"], "invalid_configuration")
            with_key = self.configuration()
            with_key["api_key"] = "secret"
            key_response = await client.put("/api/ai/settings", json=with_key)
            self.assertEqual(key_response.status_code, 400)
            self.assertEqual(key_response.json()["detail"]["code"], "invalid_configuration")

            cross = await client.post("/api/ai/test", json={"endpoint_id": "ep_local"}, headers={"Origin": "http://evil.example"})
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

            async def test_connection(self, request):
                self.calls.append(request)
                if self.error:
                    raise self.error
                return {"ok": True, "tested_at": None, "saved_endpoint": False, "endpoint_id": None}

        service = FakeService()
        main.AI_SERVICE = service
        async with self.client() as client:
            candidate = {"endpoint": {"name": "Candidate", "protocol": "anthropic", "base_url": "http://127.0.0.1:15721", "model": "candidate-only"}}
            response = await client.post("/api/ai/test", json=candidate)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(service.calls, [candidate])
            self.assertFalse(ai_settings.public_settings()["configured"])
            self.assertFalse(ai_settings.CONFIG_PATH.exists())

            rejected = await client.post("/api/ai/test", json={"endpoint": {**candidate["endpoint"], "api_key": "secret"}})
            self.assertEqual(rejected.status_code, 400)

            main.AI_SERVICE = FakeService(AiError("upstream_auth", "The local proxy rejected authentication.", 502))
            failed = await client.post("/api/ai/test", json=candidate)
            self.assertEqual(failed.status_code, 502)
            self.assertEqual(failed.json()["detail"], {"code": "upstream_auth", "message": "The local proxy rejected authentication."})

    async def test_scoped_endpoint_save_adds_custom_alias_without_saving_other_drafts(self):
        class FakeLlm:
            async def complete_json_text(self, *args, **kwargs):
                return {"status": "ok"}

        main.AI_SERVICE = task_enrichment.EnrichmentService(client=FakeLlm())
        ai_settings.save_configuration(self.configuration(model_aliases={"custom-model": "existing-target", "other": "old-target"}))
        async with self.client() as client:
            response = await client.post("/api/ai/test", json={
                "save_endpoint": True,
                "endpoint": {key: value for key, value in self.endpoint(id="unused", name="New", model="custom-model").items() if key != "id"},
                "model_aliases": {"other": "unsubmitted-draft", "new-alias": "another-draft"},
            })
            self.assertEqual(response.status_code, 200, response.text)
            saved = response.json()["settings"]
            self.assertEqual(len(saved["endpoints"]), 2)
            self.assertEqual(saved["default_endpoint_id"], "ep_local")
            self.assertEqual(saved["endpoints"][0]["name"], "CC Switch")
            self.assertEqual(saved["model_aliases"], {"custom-model": "existing-target", "custom-model-2": "custom-model", "other": "old-target"})
            new_id = saved["endpoints"][1]["id"]
            self.assertTrue(saved["endpoints"][1]["last_test"]["ok"])
            response = await client.post("/api/ai/test", json={
                "save_endpoint": True,
                "endpoint_id": new_id,
                "endpoint": {key: value for key, value in self.endpoint(name="Renamed", model="custom-model").items() if key != "id"},
                "model_aliases": {},
            })
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(len(response.json()["settings"]["endpoints"]), 2)
            self.assertEqual(response.json()["settings"]["model_aliases"], saved["model_aliases"])

            before = ai_settings.CONFIG_PATH.read_bytes()
            for body in [
                {"endpoint_id": "ep_deleted", "endpoint": {key: value for key, value in self.endpoint().items() if key != "id"}},
                {"endpoint": {key: value for key, value in self.endpoint(base_url="http://example.com:6553").items() if key != "id"}},
                {"endpoint": {key: value for key, value in self.endpoint().items() if key != "id"}, "api_key": "secret"},
            ]:
                response = await client.post("/api/ai/test", json={**body, "save_endpoint": True})
                self.assertEqual(response.status_code, 400, response.text)
                self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
            denied = await client.post("/api/ai/settings/action", json={}, headers={"Origin": "http://evil.example"})
            self.assertEqual(denied.status_code, 403)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_settings_actions_save_independently_preserve_tests_and_reject_stale_aliases(self):
        config = self.configuration(
            endpoints=[self.endpoint(model="@local"), self.endpoint(id="ep_second", name="Second")],
            model_aliases={"local": "original-model"},
        )
        ai_settings.save_configuration(config)
        ai_settings.record_endpoint_test("ep_local", config["endpoints"][0], True)
        main_before = main.DATA_PATH.read_bytes()
        async with self.client() as client:
            async def action(payload, status=200):
                response = await client.post("/api/ai/settings/action", json=payload)
                self.assertEqual(response.status_code, status, response.text)
                return response.json()

            saved = await action({"action": "set_default", "endpoint_id": "ep_second"})
            self.assertEqual(saved["default_endpoint_id"], "ep_second")
            self.assertTrue(saved["endpoints"][0]["last_test"]["ok"])
            saved = await action({"action": "save_alias", "name": "extra", "target": "extra-model"})
            self.assertEqual(saved["model_aliases"]["extra"], "extra-model")
            self.assertTrue(saved["endpoints"][0]["last_test"]["ok"])
            saved = await action({"action": "save_alias", "original_name": "local", "name": "local", "target": "updated-model", "expected_target": "original-model"})
            self.assertIsNone(saved["endpoints"][0]["last_test"])
            self.assertEqual(ai_settings.load_document()["model_aliases"]["local"], "updated-model")
            before = ai_settings.CONFIG_PATH.read_bytes()
            for payload in [
                {"action": "delete_alias", "name": "local", "expected_target": "updated-model"},
                {"action": "save_alias", "name": "local", "target": "duplicate-model"},
                {"action": "save_alias", "original_name": "local", "name": "local", "target": "stale-model", "expected_target": "original-model"},
                {"action": "delete_alias", "name": "extra", "expected_target": "stale-model"},
                {"action": "set_default", "endpoint_id": "ep_missing"},
                {"action": "save_alias", "name": "invalid", "target": "@nested"},
                {"action": "set_default", "endpoint_id": "ep_local", "api_key": "secret"},
                {"action": "save_endpoint", "endpoint": self.endpoint()},
            ]:
                await action(payload, 400)
                self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
            saved = await action({"action": "save_alias", "original_name": "local", "name": "renamed", "target": "updated-model", "expected_target": "updated-model"})
            self.assertEqual(saved["endpoints"][0]["model"], "@renamed")
            self.assertNotIn("local", saved["model_aliases"])
            saved = await action({"action": "delete_alias", "name": "extra", "expected_target": "extra-model"})
            self.assertNotIn("extra", saved["model_aliases"])
            saved = await action({"action": "delete_endpoint", "endpoint_id": "ep_second"})
            self.assertEqual(saved["default_endpoint_id"], "ep_local")
            self.assertEqual(len(saved["endpoints"]), 1)
            before = ai_settings.CONFIG_PATH.read_bytes()
            with patch.object(ai_settings, "_atomic_write", side_effect=OSError("disk unavailable")):
                await action({"action": "delete_endpoint", "endpoint_id": "ep_local"}, 500)
            self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
            denied = await client.post("/api/ai/settings/action", json={"action": "set_default", "endpoint_id": "ep_local"}, headers={"Origin": "http://evil.example"})
            self.assertEqual(denied.status_code, 403)
            untested_save = await client.post("/api/ai/endpoint", json={"endpoint": self.endpoint()})
            self.assertEqual(untested_save.status_code, 404)
        self.assertEqual(main.DATA_PATH.read_bytes(), main_before)
        self.assertFalse(main.BACKUP_DIR.exists())

    def test_custom_alias_names_are_bounded_and_existing_targets_are_reused(self):
        aliases = {"existing": "deepseek-v4.1-flash"}
        ai_settings.add_custom_model_alias("deepseek-v4.1-flash", aliases)
        self.assertEqual(aliases, {"existing": "deepseek-v4.1-flash"})
        for model in ("vendor/model-v1", "x" * 200, "中文模型"):
            ai_settings.add_custom_model_alias(model, aliases)
        self.assertEqual(len(aliases), 4)
        self.assertEqual(ai_settings.normalize_aliases(aliases), aliases)
        aliases = {}
        ai_settings.add_custom_model_alias("new-model", aliases, reserved_names={"new-model"})
        self.assertEqual(aliases, {"new-model-2": "new-model"})

    async def test_ai_configuration_is_separate_from_board_state_export_and_backup(self):
        async with self.client() as client:
            saved = await client.put("/api/ai/settings", json=self.configuration(
                endpoints=[self.endpoint(model="@private-sentinel-alias")],
                model_aliases={"private-sentinel-alias": "private-sentinel-model"},
            ))
            self.assertEqual(saved.status_code, 200)
            state = await client.get("/api/state")
            self.assertNotIn("private-sentinel-model", json.dumps(state.json()))
            self.assertNotIn("private-sentinel-alias", json.dumps(state.json()))
            exported = await client.get("/api/export")
            self.assertEqual(exported.status_code, 200)
            self.assertNotIn("private-sentinel-model", exported.text)
            self.assertNotIn("private-sentinel-alias", exported.text)
            self.assertNotIn(str(ai_settings.CONFIG_PATH), exported.text)
            backup = await client.post("/api/backup")
            self.assertEqual(backup.status_code, 200)
            backups = list(main.BACKUP_DIR.rglob("*.json"))
            self.assertTrue(backups)
            self.assertTrue(all("private-sentinel" not in path.read_text(encoding="utf-8") for path in backups))


if __name__ == "__main__":
    unittest.main()
