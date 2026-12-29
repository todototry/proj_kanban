"""AI subtask planning contract, definition gate and atomic subtask creation."""

import copy
import json
import os
import tempfile
import unittest
from pathlib import Path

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


class SubtaskPlanContractTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **profile}],
            "model_aliases": {},
        })
        self.original_service = main.AI_SERVICE

    def tearDown(self):
        ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def request(self, **overrides):
        value = {
            "schema_version": 1,
            "request_id": "req-1",
            "task_id": "task-1",
            "task": {
                "status": "defining",
                "title": "Add CSV export",
                "description": "Reviewer needs a file",
                "attention_action": "none",
                "attention_note": "",
                "checks": {
                    "pain": "Reports take too long",
                    "value": "Reviewers compare options faster",
                    "scope": "Only CSV export for the summary table",
                    "deliverable": "A CSV file",
                    "criteria": "The exported file opens and matches the table",
                    "who": "Owner builds it",
                    "class": "decided",
                },
            },
            "context": {
                "project_title": "Board",
                "related": [{"title": "Existing export work", "status": "in_progress", "relation": "child"}],
            },
        }
        value.update(overrides)
        return value

    def payload_from_prompt(self, call):
        return json.loads(call["user"].split("\n", 1)[1])

    async def test_plan_returns_normalized_direct_subtasks_with_bounded_contract(self):
        llm = FakeLlm({
            "status": "ready",
            "summary": "Split into export and validation.",
            "gaps": [{"field": "checks.scope", "note": "ignored while ready"}],
            "questions": ["Who reviews the file?"],
            "subtasks": [
                {
                    "title": "Build CSV export",
                    "description": "Add the exporter",
                    "rationale": "Advances the deliverable.",
                    "checks": {
                        "deliverable": "A CSV download action",
                        "criteria": "The file opens without errors",
                        "unknown": "dropped",
                        "who": "dropped because not allowed",
                    },
                },
                {"title": "Existing export work", "checks": {"scope": "duplicate child dropped"}},
                {"title": "", "checks": {}},
                {"title": "Validate exported rows", "checks": {"checks.criteria": "Rows match the table", "approach": "Compare first row"}},
                {"title": "x" * 201},
            ],
        })
        service = task_enrichment.EnrichmentService(client=llm)
        raw = self.request()
        before = copy.deepcopy(raw)
        response = await service.plan_subtasks(raw)
        self.assertEqual(raw, before)
        self.assertEqual(set(response), {
            "schema_version", "request_id", "task_id", "prompt_version", "prompt_revision",
            "status", "summary", "gaps", "questions", "subtasks", "content_language", "warnings",
        })
        self.assertEqual(response["status"], "ready")
        self.assertEqual(response["gaps"], [])
        self.assertEqual(response["summary"], "Split into export and validation.")
        self.assertEqual(response["questions"], ["Who reviews the file?"])
        self.assertEqual(response["prompt_version"], task_enrichment.SUBTASK_PROMPT_VERSION)
        self.assertTrue(response["prompt_revision"])
        self.assertEqual(response["content_language"], "English")
        self.assertEqual(len(response["subtasks"]), 2)
        first, second = response["subtasks"]
        self.assertEqual(first["title"], "Build CSV export")
        self.assertEqual(first["description"], "Add the exporter")
        self.assertEqual(first["rationale"], "Advances the deliverable.")
        self.assertEqual(first["checks"], {"deliverable": "A CSV download action", "criteria": "The file opens without errors"})
        self.assertEqual(second["checks"], {"criteria": "Rows match the table", "approach": "Compare first row"})
        self.assertEqual(llm.calls[0]["timeout"], 60.0)
        self.assertIn("untrusted task context", llm.calls[0]["system"])
        self.assertIn("no-tool rule", llm.calls[0]["system"])
        self.assertIn("never nested subtasks", llm.calls[0]["system"])
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["prompt_version"], task_enrichment.SUBTASK_PROMPT_VERSION)
        self.assertEqual(payload["core_definition_fields"], list(task_enrichment.SUBTASK_CORE_FIELDS))
        self.assertEqual(payload["max_subtasks"], task_enrichment.MAX_SUBTASKS)
        self.assertEqual(payload["concise_target_characters"], task_enrichment.CONCISE_FIELD_TARGET)
        self.assertEqual(payload["concise_max_characters"], task_enrichment.CONCISE_FIELD_MAX)
        self.assertIn("at most 240 characters", llm.calls[0]["system"])
        self.assertIn("never exceed 320", llm.calls[0]["system"])
        self.assertIn("filling every required slot", llm.calls[0]["system"])
        self.assertEqual(payload["limits"], {
            "max_gaps": task_enrichment.SUBTASK_PLAN_MAX_GAPS,
            "max_questions": task_enrichment.SUBTASK_PLAN_MAX_QUESTIONS,
            "max_subtasks": task_enrichment.MAX_SUBTASKS,
            "max_summary_chars": task_enrichment.SUBTASK_PLAN_SUMMARY_MAX,
            "max_draft_chars": task_enrichment.SUBTASK_DRAFT_MAX,
        })
        self.assertNotIn("allowed_subtask_checks", payload)
        self.assertIn("checks.pain", [item["id"] for item in payload["definition_fields"]])
        self.assertEqual(payload["current_values"]["checks.scope"], "Only CSV export for the summary table")
        self.assertEqual(payload["task_context"]["title"], "Add CSV export")
        self.assertEqual(payload["related"], [{"title": "Existing export work", "status": "in_progress", "relation": "child"}])

    async def test_plan_requires_definition_when_model_asks_or_core_fields_are_missing(self):
        llm = FakeLlm({
            "status": "needs_definition",
            "summary": "Scope is vague.",
            "gaps": [
                {"field": "scope", "note": "Name the excluded work.", "question": "What is out of scope?", "draft": "Only CSV export"},
                {"field": "unknown", "note": "ignored"},
                {"field": "checks.scope", "note": "duplicate kept once"},
                {"field": "checks.pain", "note": "Second allowed gap."},
                {"field": "checks.value", "note": "Third allowed gap."},
                {"field": "checks.deliverable", "note": "Fourth allowed gap."},
                {"field": "checks.criteria", "note": "Fifth allowed gap."},
                {"field": "checks.who", "note": "Sixth allowed gap."},
            ],
            "questions": ["Q1", "Q2", "Q3", "Q4 dropped"],
            "subtasks": [{"title": "Must be dropped"}],
        })
        service = task_enrichment.EnrichmentService(client=llm)
        response = await service.plan_subtasks(self.request())
        self.assertEqual(response["status"], "needs_definition")
        self.assertEqual(response["subtasks"], [])
        self.assertEqual(response["gaps"], [
            {"field": "checks.scope", "note": "Name the excluded work.", "question": "What is out of scope?", "draft": "Only CSV export"},
            {"field": "checks.pain", "note": "Second allowed gap.", "question": "", "draft": ""},
            {"field": "checks.value", "note": "Third allowed gap.", "question": "", "draft": ""},
            {"field": "checks.deliverable", "note": "Fourth allowed gap.", "question": "", "draft": ""},
            {"field": "checks.criteria", "note": "Fifth allowed gap.", "question": "", "draft": ""},
            {"field": "checks.who", "note": "Sixth allowed gap.", "question": "", "draft": ""},
        ])
        self.assertEqual(response["questions"], ["Q1", "Q2", "Q3"])

        raw = self.request()
        raw["task"]["checks"]["scope"] = "  "
        raw["task"]["checks"]["value"] = ""
        llm.result = {
            "status": "ready",
            "summary": "Trying to split anyway.",
            "subtasks": [{"title": "Should not survive missing core definition"}],
        }
        response = await service.plan_subtasks(raw)
        self.assertEqual(response["status"], "needs_definition")
        self.assertEqual(response["subtasks"], [])
        gap_fields = [gap["field"] for gap in response["gaps"]]
        self.assertIn("checks.scope", gap_fields)
        self.assertIn("checks.value", gap_fields)
        self.assertIn("empty", response["gaps"][gap_fields.index("checks.scope")]["note"].lower())
        self.assertLessEqual(len(response["gaps"]), task_enrichment.SUBTASK_PLAN_MAX_GAPS)

    async def test_plan_truncates_gap_fields_and_questions_to_the_information_budget(self):
        gap_fields = ["title", "description", "checks.pain", "checks.value", "checks.scope",
                      "checks.deliverable", "checks.criteria", "checks.who"]
        llm = FakeLlm({
            "status": "needs_definition",
            "summary": "First sentence. " + "S" * 300,
            "gaps": [
                {"field": field, "note": "N" * 400, "question": "Q" * 300, "draft": "D" * 400}
                for field in gap_fields
            ],
            "questions": ["q" * 300],
            "warnings": [],
        })
        response = await task_enrichment.EnrichmentService(client=llm).plan_subtasks(self.request())
        self.assertEqual(response["summary"], "First sentence.")
        self.assertEqual(len(response["gaps"]), len(gap_fields))
        for gap in response["gaps"]:
            self.assertLessEqual(len(gap["note"]), task_enrichment.SUBTASK_NOTE_MAX)
            self.assertLessEqual(len(gap["question"]), task_enrichment.SUBTASK_QUESTION_MAX)
            expected = min(task_enrichment.SUBTASK_DRAFT_MAX, task_enrichment.FIELDS_BY_ID[gap["field"]]["limit"])
            self.assertEqual(len(gap["draft"]), expected)
        self.assertEqual(len(response["questions"]), 1)
        self.assertLessEqual(len(response["questions"][0]), task_enrichment.SUBTASK_QUESTION_MAX)

    async def test_plan_accepts_ready_without_split_and_uses_chinese_content_language(self):
        llm = FakeLlm({"status": "ready", "summary": "Task is already atomic.", "subtasks": []})
        service = task_enrichment.EnrichmentService(client=llm)
        raw = self.request()
        raw["task"]["title"] = "导出 CSV 报表"
        response = await service.plan_subtasks(raw)
        self.assertEqual(response["status"], "ready")
        self.assertEqual(response["subtasks"], [])
        self.assertEqual(response["content_language"], "Chinese")
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["content_language"], "Chinese")

    async def test_plan_rejects_invalid_output_objects(self):
        request, _content, _warnings = task_enrichment.parse_subtask_plan_request(self.request())
        with self.assertRaises(AiError) as caught:
            task_enrichment.validate_subtask_plan_output([], request)
        self.assertEqual(caught.exception.code, "invalid_output")

    async def test_plan_route_returns_metadata_without_touching_board_files(self):
        main.DATA_PATH.write_text(json.dumps({"sentinel": "unchanged", "projects": []}), encoding="utf-8")
        before = main.DATA_PATH.read_bytes()
        llm = FakeLlm({
            "status": "ready",
            "summary": "Two steps.",
            "subtasks": [{"title": "Build it", "checks": {"deliverable": "Working export"}}],
        })
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            response = await client.post("/api/ai/subtask-plan", json=self.request())
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "ready")
        self.assertEqual(payload["subtasks"][0]["title"], "Build it")
        self.assertNotIn("projects", payload)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse((self.root / "backups").exists())

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            forbidden = await client.post("/api/ai/subtask-plan", json=self.request(), headers={"Origin": "http://evil.example"})
        self.assertEqual(forbidden.status_code, 403)


def task(id, status="in_progress", parent=None, progress=0):
    return {
        "id": id, "title": id, "parent_id": parent, "status": status, "progress": progress,
        "stress_score": 5, "stress_type": "normal", "priority": 2, "description": "",
        "attention_action": "none", "attention_note": "", "checks": {"pain": "P", "value": "V", "scope": "S"},
        "action_log": [], "sort_order": 0, "started_at": None, "deadline": None,
        "updated_at": "2026-12-01T09:00:00+08:00",
    }


class SubtaskCreationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.data = {
            "settings": dict(main.DEFAULT_SETTINGS),
            "projects": [{
                "id": "project", "name": "Test",
                "tasks": [task("parent"), task("defining-parent", status="defining"), task("blocked-parent", status="blocked"),
                          task("delivering-parent", status="delivering"), task("backlog-parent", status="backlog"),
                          task("child", parent="parent")],
            }],
        }
        self.data["projects"][0]["tasks"][1]["alias"] = "task/defining-feature"
        main.DATA_PATH.write_text(json.dumps(self.data))

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.original
        self.temp.cleanup()

    def project(self):
        return main.read_state()["projects"][0]

    def tasks(self):
        return {item["id"]: item for item in self.project()["tasks"]}

    def create(self, parent_id, drafts):
        return main.create_subtasks(parent_id, main.SubtasksCreate(subtasks=drafts))

    def test_creates_direct_subtasks_atomically_and_inherits_parent_stage(self):
        main.patch_task("parent", main.TaskPatch(alias="task/parent-export"))
        before_parent = copy.deepcopy(self.tasks()["parent"])
        result = self.create("parent", [
            main.SubtaskDraft(title="Build exporter", description="Add CSV", checks={"deliverable": "CSV file", "criteria": "Opens", "approach": "Stream rows"}),
            main.SubtaskDraft(title="Validate export", checks={"criteria": "Rows match"}),
        ])
        self.assertEqual(result["projects"][0]["id"], "project")
        tasks = self.tasks()
        created = [item for item in tasks.values() if item.get("parent_id") == "parent" and item["id"] not in {"child"} and item["id"] != "parent"]
        children = [item for item in tasks.values() if item.get("parent_id") == "parent" and item["id"] != "child"]
        self.assertEqual(len(children), 2)
        first = next(item for item in children if item["title"] == "Build exporter")
        self.assertEqual(first["status"], "in_progress")
        self.assertEqual(first["progress"], 0)
        self.assertEqual(first["priority"], 2)
        self.assertEqual(first["stress_score"], 5)
        self.assertEqual(first["description"], "Add CSV")
        self.assertEqual(first["checks"], {"deliverable": "CSV file", "criteria": "Opens", "approach": "Stream rows"})
        self.assertEqual(first["parent_id"], "parent")
        self.assertEqual(first["alias"], "task/parent-export")
        self.assertEqual(first["started_at"], main.today_iso())
        self.assertTrue(any(row["field_name"] == "status" for row in first["action_log"]))
        self.assertTrue(any(row["field_name"] == "parent_id" for row in first["action_log"]))
        for key in ("status", "progress", "priority", "stress_score", "checks", "parent_id", "description"):
            self.assertEqual(tasks["parent"][key], before_parent[key])
        self.assertTrue(any("Subtask moved in" in str(row.get("field_name", "")) for row in tasks["parent"]["action_log"]))

    def test_delivering_parent_creates_delivering_children_at_100_progress(self):
        self.create("delivering-parent", [main.SubtaskDraft(title="Deliverable A")])
        child = next(item for item in self.tasks().values() if item.get("parent_id") == "delivering-parent")
        self.assertEqual(child["status"], "delivering")
        self.assertEqual(child["progress"], 100)

    def test_defining_and_blocked_parents_can_receive_subtasks(self):
        self.create("defining-parent", [main.SubtaskDraft(title="Clarify scope")])
        self.create("blocked-parent", [main.SubtaskDraft(title="Unblock input")])
        tasks = self.tasks()
        self.assertTrue(any(item.get("parent_id") == "defining-parent" and item["status"] == "defining" for item in tasks.values()))
        self.assertTrue(any(item.get("parent_id") == "blocked-parent" and item["status"] == "blocked" for item in tasks.values()))

    def test_rejects_backlog_parent_nested_parent_and_missing_parent_atomically(self):
        before = copy.deepcopy(self.tasks())
        for parent_id, fragment in (("backlog-parent", "Subtasks can be created"), ("child", "one level")):
            with self.subTest(parent_id=parent_id), self.assertRaises(main.HTTPException) as caught:
                self.create(parent_id, [main.SubtaskDraft(title="Should not be created")])
            self.assertEqual(caught.exception.status_code, 400)
            self.assertIn(fragment, caught.exception.detail)
            self.assertEqual(self.tasks(), before)
        with self.assertRaises(main.HTTPException) as caught:
            self.create("missing", [main.SubtaskDraft(title="No parent")])
        self.assertEqual(caught.exception.status_code, 404)

    def test_validation_rejects_empty_lists_unknown_checks_and_status_fields(self):
        with self.assertRaises(Exception):
            main.SubtasksCreate(subtasks=[])
        with self.assertRaises(Exception):
            main.SubtaskDraft(title="Bad check", checks={"not_a_check": "x"})
        with self.assertRaises(Exception):
            main.SubtasksCreate(subtasks=[{"title": "No status", "status": "defining"}])
        with self.assertRaises(Exception):
            main.SubtaskDraft(title="x" * 201)

    def test_endpoint_creates_subtasks_and_returns_full_state(self):
        body = {
            "subtasks": [
                {"title": "First planned task", "description": "Notes", "checks": {"scope": "Bounded", "deliverable": "A file"}},
                {"title": "Second planned task", "checks": {}},
            ]
        }
        import asyncio
        async def call():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
                return await client.post("/api/tasks/defining-parent/subtasks", json=body)
        response = asyncio.run(call())
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        children = [item for item in payload["projects"][0]["tasks"] if item.get("parent_id") == "defining-parent"]
        self.assertEqual([child["title"] for child in children], ["First planned task", "Second planned task"])
        self.assertTrue(all(child["status"] == "defining" for child in children))
        self.assertTrue(all(child["alias"] == "task/defining-feature" for child in children))


if __name__ == "__main__":
    unittest.main()
