"""Task alias field validation and LLM alias generation contract."""

import copy
import json
import os
import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError

import httpx

import ai_settings
import main
import task_enrichment
from llm_client import AiError


class FakeLlm:
    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls = []

    async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
        self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
        if self.error:
            raise self.error
        return copy.deepcopy(self.result)


class TaskAliasTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [{"id": "p1", "name": "Board", "tasks": []}]}), encoding="utf-8")
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })
        self.original_service = main.AI_SERVICE

    def tearDown(self):
        ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    async def test_alias_generation_returns_normalized_short_branch_name(self):
        llm = FakeLlm({"alias": "task/cps-export-review"})
        service = task_enrichment.EnrichmentService(client=llm)
        request = {
            "schema_version": 1, "request_id": "alias-1", "task_id": "task-1",
            "title": "优化导出报告的对比流程", "description": "Compare CSV export options for review.",
        }
        result = await service.generate_alias(request)
        self.assertEqual(result["alias"], "task/cps-export-review")
        self.assertEqual(result["request_id"], "alias-1")
        self.assertEqual(result["task_id"], "task-1")
        self.assertEqual(result["prompt_version"], task_enrichment.PROMPT_VERSION)
        self.assertIn("task/", llm.calls[0]["system"])
        payload = json.loads(llm.calls[0]["user"].split("\n", 1)[1])
        self.assertEqual(payload["title"], request["title"])
        self.assertEqual(payload["description"], request["description"])
        self.assertEqual(llm.calls[0]["timeout"], 30.0)

    async def test_alias_generation_normalizes_prefix_and_rejects_invalid_output(self):
        for raw, expected in (
            ({"alias": "CPS Export Review"}, "task/cps-export-review"),
            ({"alias": "task/  Improve_Report  "}, "task/improve-report"),
        ):
            service = task_enrichment.EnrichmentService(client=FakeLlm(raw))
            result = await service.generate_alias({"schema_version": 1, "request_id": "r", "task_id": "t", "title": "T"})
            self.assertEqual(result["alias"], expected)
        for bad in (
            {"alias": ""}, {"alias": "task/"}, {"alias": "task/" + "x" * 60},
            {"alias": "task/ok", "extra": 1}, {"value": "task/ok"}, {"alias": 123},
        ):
            service = task_enrichment.EnrichmentService(client=FakeLlm(bad))
            with self.assertRaises(AiError) as caught:
                await service.generate_alias({"schema_version": 1, "request_id": "r", "task_id": "t", "title": "T"})
            self.assertEqual(caught.exception.code, "invalid_output")
        with self.assertRaises(AiError) as caught:
            await task_enrichment.EnrichmentService(client=FakeLlm({"alias": "task/ok"})).generate_alias(
                {"schema_version": 1, "request_id": "r", "task_id": "t", "title": "T", "unknown": 1})
        self.assertEqual(caught.exception.code, "invalid_request")

    async def test_alias_route_returns_metadata_without_touching_board_files(self):
        before = main.DATA_PATH.read_bytes()
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=FakeLlm({"alias": "task/route-alias"}))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            response = await client.post("/api/ai/task-alias", json={
                "schema_version": 1, "request_id": "alias-route", "task_id": "task-1", "title": "Add export", "description": "Notes",
            })
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["alias"], "task/route-alias")
        self.assertEqual(payload["request_id"], "alias-route")
        self.assertNotIn("projects", payload)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_task_alias_field_is_normalized_and_persisted(self):
        self.assertEqual(main.TaskIn(project_id="p1", title="T", alias="cps-export").alias, "task/cps-export")
        self.assertEqual(main.TaskIn(project_id="p1", title="T", alias="task/CPS-EXPORT").alias, "task/cps-export")
        with self.assertRaises(ValidationError):
            main.TaskIn(project_id="p1", title="T", alias="task/bad_alias")
        state = main.create_task(main.TaskIn(project_id="p1", title="Task", alias="export-review"))
        task = state["projects"][0]["tasks"][0]
        self.assertEqual(task["alias"], "task/export-review")
        state = main.patch_task(task["id"], main.TaskPatch(alias="task/short-name"))
        updated = state["projects"][0]["tasks"][0]
        self.assertEqual(updated["alias"], "task/short-name")
        state = main.patch_task(task["id"], main.TaskPatch(alias="task/history-alias", record_log=True))
        logged = state["projects"][0]["tasks"][0]
        self.assertEqual(logged["alias"], "task/history-alias")
        alias_rows = [row for row in logged["action_log"] if row.get("field_name") == "alias"]
        self.assertTrue(alias_rows, "Alias changes are recorded in task history")
        self.assertEqual(alias_rows[0]["new_state"], "task/history-alias")
        # A later detail commit with the same alias and stale log_origin does not duplicate history.
        state = main.patch_task(task["id"], main.TaskPatch(alias="task/history-alias", record_log=True, log_origin={"alias": "task/short-name"}))
        logged = state["projects"][0]["tasks"][0]
        self.assertEqual(len([row for row in logged["action_log"] if row.get("field_name") == "alias"]), len(alias_rows))
        state = main.patch_task(task["id"], main.TaskPatch(alias=""))
        self.assertEqual(state["projects"][0]["tasks"][0]["alias"], "")
        self.assertIsNone(main.TaskPatch().alias)


if __name__ == "__main__":
    unittest.main()
