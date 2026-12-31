"""Task alias field validation and LLM alias generation contract."""

import copy
import json
import os
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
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

    async def test_alias_generation_avoids_existing_aliases(self):
        llm = FakeLlm({"alias": "task/export-report"})
        service = task_enrichment.EnrichmentService(client=llm)
        result = await service.generate_alias({
            "schema_version": 1, "request_id": "r", "task_id": "t", "title": "Export report",
            "avoid_aliases": ["task/export-report", "task/export-report-2"],
        })
        self.assertEqual(result["alias"], "task/export-report-3")
        payload = json.loads(llm.calls[0]["user"].split("\n", 1)[1])
        self.assertEqual(payload["avoid_aliases"], ["task/export-report", "task/export-report-2"])
        self.assertIn("avoid_aliases", llm.calls[0]["system"])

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

    def test_alias_is_unique_across_unrelated_tasks_but_shared_in_parent_family(self):
        state = main.create_task(main.TaskIn(project_id="p1", title="Root A", alias="task/shared", status="in_progress"))
        root_a = state["projects"][0]["tasks"][-1]
        with self.assertRaises(HTTPException) as caught:
            main.create_task(main.TaskIn(project_id="p1", title="Root B", alias="task/shared"))
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.detail["code"], "alias_conflict")
        state = main.create_task(main.TaskIn(project_id="p1", title="Child A", parent_id=root_a["id"]))
        child_a = state["projects"][0]["tasks"][-1]
        self.assertEqual(child_a["alias"], "task/shared")
        state = main.create_subtasks(root_a["id"], main.SubtasksCreate(subtasks=[
            main.SubtaskDraft(title="Sibling A"),
        ]))
        siblings = [item for item in state["projects"][0]["tasks"] if item.get("parent_id") == root_a["id"]]
        self.assertEqual(len(siblings), 2)
        self.assertTrue(all(item["alias"] == "task/shared" for item in siblings))
        state = main.create_task(main.TaskIn(project_id="p1", title="Root B", alias="task/other", status="in_progress"))
        root_b = state["projects"][0]["tasks"][-1]
        with self.assertRaises(HTTPException):
            main.create_task(main.TaskIn(project_id="p1", title="Child B", parent_id=root_b["id"], alias="task/shared"))
        with self.assertRaises(HTTPException):
            main.patch_task(root_b["id"], main.TaskPatch(alias="task/shared"))
        # A child may own a distinct alias, but it still cannot collide with another family.
        state = main.patch_task(child_a["id"], main.TaskPatch(alias="task/child-a"))
        self.assertEqual(next(item for item in state["projects"][0]["tasks"] if item["id"] == child_a["id"])["alias"], "task/child-a")
        with self.assertRaises(HTTPException):
            main.patch_task(root_b["id"], main.TaskPatch(alias="task/child-a"))
        # A child with its own unique alias can detach; an inheriting child cannot duplicate the old root as a new root.
        state = main.move_task(child_a["id"], "in_progress", parent_id="", index=None, body=main.StageAnswers())
        child_a = next(item for item in state["projects"][0]["tasks"] if item["id"] == child_a["id"])
        self.assertIsNone(child_a["parent_id"])
        self.assertEqual(child_a["alias"], "task/child-a")
        state = main.create_task(main.TaskIn(project_id="p1", title="Inheriting child", parent_id=root_a["id"]))
        inheriting = state["projects"][0]["tasks"][-1]
        self.assertEqual(inheriting["alias"], "task/shared")
        with self.assertRaises(HTTPException):
            main.move_task(inheriting["id"], "in_progress", parent_id="", index=None, body=main.StageAnswers())

    def test_reparenting_keeps_an_existing_distinct_alias_and_detach_requires_family_alias_owner(self):
        state = main.create_task(main.TaskIn(project_id="p1", title="Parent", alias="task/parent-feature", status="in_progress"))
        parent = state["projects"][0]["tasks"][-1]
        state = main.create_task(main.TaskIn(project_id="p1", title="Independent", alias="task/independent-feature", status="in_progress"))
        independent = state["projects"][0]["tasks"][-1]
        state = main.move_task(independent["id"], "in_progress", parent_id=parent["id"], index=None, body=main.StageAnswers())
        moved = next(item for item in state["projects"][0]["tasks"] if item["id"] == independent["id"])
        self.assertEqual(moved["parent_id"], parent["id"])
        self.assertEqual(moved["alias"], "task/independent-feature")
        state = main.move_task(moved["id"], "in_progress", parent_id="", index=None, body=main.StageAnswers())
        detached = next(item for item in state["projects"][0]["tasks"] if item["id"] == independent["id"])
        self.assertIsNone(detached["parent_id"])
        self.assertEqual(detached["alias"], "task/independent-feature")
        state = main.create_task(main.TaskIn(project_id="p1", title="Child", parent_id=parent["id"]))
        inherited = state["projects"][0]["tasks"][-1]
        self.assertEqual(inherited["alias"], "task/parent-feature")
        with self.assertRaises(HTTPException):
            main.move_task(inherited["id"], "in_progress", parent_id="", index=None, body=main.StageAnswers())

    def test_transfer_rejects_alias_collision_in_target_project(self):
        data = main.read_state()
        data["projects"][0]["tasks"].append({
            "id": "legacy", "title": "Task", "alias": "task/shared", "parent_id": None, "status": "in_progress",
            "action_log": [], "checks": {}})
        data["projects"].append({"id": "p2", "name": "Other", "tasks": [
            {"id": "other", "title": "Other task", "alias": "task/shared", "parent_id": None, "status": "in_progress",
             "action_log": [], "checks": {}}]})
        main.DATA_PATH.write_text(json.dumps(data), encoding="utf-8")
        task = {"id": "legacy"}
        with self.assertRaises(HTTPException) as caught:
            main.transfer_task(task["id"], main.TaskTransfer(project_id="p2", expected_project_id="p1"))
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.detail["code"], "alias_conflict")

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
