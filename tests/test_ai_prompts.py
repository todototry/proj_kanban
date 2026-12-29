"""Git-tracked editable prompt config, prompt preview and prompt settings routes."""

import asyncio
import copy
import json
import os
import tempfile
import unittest
from pathlib import Path

import httpx

import ai_prompts
import ai_settings
import main
import task_enrichment
from llm_client import AiError


class FakeLlm:
    def __init__(self, result=None):
        self.result = result or {"value": "Improved description", "questions": []}
        self.calls = []

    async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
        self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
        return copy.deepcopy(self.result)


class AiPromptsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = ai_prompts.CONFIG_PATH, ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE
        ai_prompts.CONFIG_PATH = self.root / "prompts" / "task-ai-enrichment.json"
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.original_service = main.AI_SERVICE
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })

    def tearDown(self):
        ai_prompts.CONFIG_PATH, ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def request(self, **overrides):
        value = {
            "schema_version": 1,
            "request_id": "req-prompts-1",
            "task_id": "task-1",
            "field": "description",
            "task": {
                "status": "defining",
                "title": "Improve description",
                "description": "Existing notes",
                "attention_action": "none",
                "attention_note": "",
                "checks": {"criteria": "Provide a report"},
            },
            "context": {"project_title": "Board", "related": []},
        }
        value.update(overrides)
        return value

    def task_request(self, **overrides):
        value = {
            "schema_version": 1,
            "request_id": "task-prompts-1",
            "task_id": "task-1",
            "task": {
                "status": "defining",
                "title": "Improve description",
                "description": "Existing notes",
                "attention_action": "none",
                "attention_note": "",
                "checks": {"criteria": "Provide a report"},
            },
            "context": {"project_title": "Board", "related": []},
            "targets": ["description"],
        }
        value.update(overrides)
        return value

    def payload_from_prompt(self, call):
        return json.loads(call["user"].split("\n", 1)[1])

    def test_prompt_config_validates_and_writes_the_git_tracked_file_only(self):
        config = {
            "schema_version": 1,
            "global_instructions": "Prefer concrete evidence.",
            "field_instructions": {"description": "Keep the description short.", "title": "Use an action verb."},
            "field_templates": {
                "description": "Context: [what]; next: [step].",
                "attention_note": {"clarify": "Clarify [question]."},
            },
        }
        saved = ai_prompts.save_config(config)
        self.assertEqual(saved["field_instructions"]["description"], "Keep the description short.")
        self.assertEqual(saved["field_templates"]["attention_note"], {"clarify": "Clarify [question]."})
        on_disk = json.loads(ai_prompts.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(on_disk, saved)
        self.assertEqual(ai_prompts.load_config(), saved)
        self.assertTrue(ai_prompts.revision(saved))
        self.assertNotEqual(ai_prompts.revision(saved), ai_prompts.revision(ai_prompts.default_config()))

        for bad in [
            {"schema_version": 2, "global_instructions": "", "field_instructions": {}, "field_templates": {}},
            {"schema_version": 1, "unknown": "x"},
            {"schema_version": 1, "field_instructions": {"checks.class": "x"}},
            {"schema_version": 1, "field_templates": {"title": "not allowed"}},
            {"schema_version": 1, "global_instructions": "x" * 4001},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ai_prompts.save_config(bad)

        ai_prompts.CONFIG_PATH.unlink()
        self.assertEqual(ai_prompts.load_config(), ai_prompts.default_config())

    async def test_effective_prompts_use_global_and_field_instructions_and_template_overrides(self):
        ai_prompts.save_config({
            "schema_version": 1,
            "global_instructions": "Prefer concrete evidence over broad claims.",
            "field_instructions": {
                "description": "Keep the next small step explicit.",
                "checks.criteria": "Use observable evidence only.",
            },
            "field_templates": {"description": "Context: [what]; next: [step]."},
        })
        llm = FakeLlm()
        response = await task_enrichment.EnrichmentService(client=llm).improve(self.request())
        self.assertEqual(response["prompt_revision"], ai_prompts.revision(ai_prompts.load_config()))
        system = llm.calls[0]["system"]
        self.assertIn("Prefer concrete evidence over broad claims.", system)
        self.assertIn("Description (description): Keep the next small step explicit.", system)
        self.assertNotIn("Use observable evidence only.", system)
        self.assertIn("never override the rules above", system)
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["shadow_comment"], "Context: [what]; next: [step].")
        self.assertEqual(payload["prompt_revision"], response["prompt_revision"])

        whole = FakeLlm({"summary": "ok", "changes": [], "questions": []})
        await task_enrichment.EnrichmentService(client=whole).improve_task(self.task_request(targets=["description", "checks.criteria"]))
        task_system = whole.calls[0]["system"]
        self.assertIn("Keep the next small step explicit.", task_system)
        self.assertIn("Use observable evidence only.", task_system)
        task_payload = self.payload_from_prompt(whole.calls[0])
        shadows = {item["id"]: item["shadow_comment"] for item in task_payload["target_fields"]}
        self.assertEqual(shadows["description"], "Context: [what]; next: [step].")
        self.assertEqual(shadows["checks.criteria"], task_enrichment.SHADOW_COMMENTS["checks.criteria"])

    async def test_prompt_preview_route_returns_rendered_prompt_without_model_call_or_board_write(self):
        ai_prompts.save_config({
            "schema_version": 1,
            "global_instructions": "Global preview instruction.",
            "field_instructions": {"description": "Description preview instruction."},
            "field_templates": {},
        })
        main.DATA_PATH.write_text(json.dumps({"sentinel": "unchanged", "projects": []}), encoding="utf-8")
        before = main.DATA_PATH.read_bytes()
        llm = FakeLlm()
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            response = await client.post("/api/ai/prompt-preview", json={"kind": "field", "request": self.request()})
            task_response = await client.post("/api/ai/prompt-preview", json={"kind": "task", "request": self.task_request()})
            bad = await client.post("/api/ai/prompt-preview", json={"kind": "other", "request": self.request()})
            cross = await client.post("/api/ai/prompt-preview", json={"kind": "field", "request": self.request()}, headers={"Origin": "http://evil.example"})
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["kind"], "field")
        self.assertEqual(payload["prompt_version"], task_enrichment.PROMPT_VERSION)
        self.assertEqual(payload["prompt_revision"], ai_prompts.revision(ai_prompts.load_config()))
        self.assertIn("Global preview instruction.", payload["system_prompt"])
        self.assertIn("Description preview instruction.", payload["system_prompt"])
        self.assertIn("Existing notes", payload["user_prompt"])
        self.assertEqual(payload["endpoint"], self.profile)
        self.assertEqual(payload["content_language"], "English")
        self.assertTrue(payload["prompt_path"])
        self.assertEqual(task_response.status_code, 200)
        self.assertEqual(task_response.json()["kind"], "task")
        self.assertIn("Description preview instruction.", task_response.json()["system_prompt"])
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(cross.status_code, 403)
        self.assertEqual(llm.calls, [])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse((self.root / "backups").exists())

    async def test_prompt_settings_routes_read_save_and_reject_invalid_data(self):
        main.DATA_PATH.write_text(json.dumps({"sentinel": "unchanged", "projects": []}), encoding="utf-8")
        before = main.DATA_PATH.read_bytes()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            initial = await client.get("/api/ai/prompts")
            self.assertEqual(initial.status_code, 200)
            self.assertEqual(initial.json()["config"], ai_prompts.default_config())
            self.assertTrue(initial.json()["path"].endswith("prompts/task-ai-enrichment.json"))
            self.assertIn("JSON output schema and validation", initial.json()["locked_rules"])

            body = {
                "schema_version": 1,
                "global_instructions": "Use shorter sentences.",
                "field_instructions": {"description": "Lead with the concrete next step."},
                "field_templates": {"description": "Next: [step]."},
            }
            saved = await client.put("/api/ai/prompts", json=body)
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(saved.json()["config"], body)
            self.assertEqual(ai_prompts.load_config(), body)
            projected = await client.get("/api/ai/settings")
            self.assertTrue(projected.json()["prompt_config"]["path"].endswith("prompts/task-ai-enrichment.json"))
            self.assertEqual(projected.json()["prompt_config"]["revision"], ai_prompts.revision(body))

            bad = await client.put("/api/ai/prompts", json={**body, "field_templates": {"title": "bad"}})
            self.assertEqual(bad.status_code, 400)
            self.assertEqual(bad.json()["detail"]["code"], "invalid_configuration")
            unknown = await client.put("/api/ai/prompts", json={**body, "extra": "not allowed"})
            self.assertEqual(unknown.status_code, 400)
            cross = await client.get("/api/ai/prompts", headers={"Sec-Fetch-Site": "cross-site"})
            self.assertEqual(cross.status_code, 403)

        self.assertEqual(ai_prompts.load_config(), body)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse((self.root / "backups").exists())

    async def test_invalid_prompt_file_is_reported_and_blocks_generation(self):
        ai_prompts.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        ai_prompts.CONFIG_PATH.write_text("{not json", encoding="utf-8")
        with self.assertRaises(AiError) as caught:
            await task_enrichment.EnrichmentService(client=FakeLlm()).improve(self.request())
        self.assertEqual(caught.exception.code, "invalid_configuration")
        with self.assertRaises(AiError) as preview_error:
            await asyncio.to_thread(task_enrichment.EnrichmentService(client=FakeLlm()).preview_prompt, {"kind": "field", "request": self.request()})
        self.assertEqual(preview_error.exception.code, "invalid_configuration")
        payload = main.prompt_settings_payload()
        self.assertIsNotNone(payload["error"])
        self.assertIn("not valid JSON", payload["error"])


if __name__ == "__main__":
    unittest.main()
