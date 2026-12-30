"""Cares note, deterministic Today planning scan, AI plan contract and atomic apply."""

import copy
import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import httpx

import ai_settings
import history_store
import json_store
import main
import task_enrichment
import today_planner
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


def iso(days_ago=0, hour=9):
    base = datetime(2026, 1, 10, hour, 0, 0, tzinfo=timezone(timedelta(hours=8)))
    return (base - timedelta(days=days_ago)).isoformat()


def board():
    return {
        "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
        "projects": [
            {
                "id": "p1", "name": "Migration", "milestones": [],
                "plate": {"closed": False, "entries": [
                    {"id": "e1", "task_id": "today1", "active": True, "bandwidth": 1.5},
                ]},
                "tasks": [
                    {"id": "today1", "title": "Already planned", "status": "in_progress", "priority": 0,
                     "deadline": "2026-01-08", "updated_at": iso(1), "created_at": iso(4),
                     "checks": {"ship": "x", "approach": "y"}},
                    {"id": "overdue1", "title": "Overdue parent", "status": "defining", "priority": 1,
                     "deadline": "2026-01-08", "updated_at": iso(2), "created_at": iso(4), "checks": {}},
                    {"id": "overdue1-child", "title": "Overdue child", "status": "defining", "parent_id": "overdue1",
                     "priority": 1, "deadline": "2026-01-08", "updated_at": iso(2), "created_at": iso(4), "checks": {}},
                    {"id": "blocked-old", "title": "Waiting access", "status": "blocked", "priority": 2,
                     "updated_at": iso(5), "created_at": iso(8), "checks": {"stuck": "x"}},
                    {"id": "deliver-old", "title": "Waiting acceptance", "status": "delivering", "priority": 2,
                     "updated_at": iso(4), "created_at": iso(9), "checks": {"verify": "x"}},
                    {"id": "archived-old", "title": "Archived overdue", "status": "archived", "priority": 0,
                     "deadline": "2026-01-01", "updated_at": iso(20), "checks": {}},
                    {"id": "low-note", "title": "Quiet stale task", "status": "defining", "priority": 3,
                     "updated_at": iso(20), "created_at": iso(25), "checks": {}},
                    {"id": "blocker", "title": "Blocks others", "status": "in_progress", "priority": 2,
                     "updated_at": iso(1), "checks": {"ship": "x", "approach": "y"}, "predecessor_ids": []},
                    {"id": "dependent", "title": "Needs blocker", "status": "defining", "priority": 2,
                     "predecessor_ids": ["blocker"], "updated_at": iso(1), "checks": {}},
                ],
            },
            {
                "id": "p2", "name": "RAG", "milestones": [],
                "plate": {"closed": False, "entries": [
                    {"id": "e2", "task_id": "today2", "active": True, "bandwidth": 2.0},
                ]},
                "tasks": [
                    {"id": "today2", "title": "Other today", "status": "defining", "priority": 2,
                     "updated_at": iso(1), "checks": {}},
                    {"id": "p2-urgent", "title": "Cross-project urgent", "status": "in_progress", "priority": 0,
                     "updated_at": iso(1), "checks": {"ship": "x", "approach": "y"}},
                    {"id": "p2-sub", "title": "Child task", "status": "blocked", "parent_id": "p2-parent",
                     "priority": 1, "updated_at": iso(1), "checks": {"stuck": "x", "wait": "y", "when": "2026-01-01"}},
                    {"id": "p2-parent", "title": "Parent task", "status": "defining", "priority": 2,
                     "updated_at": iso(1), "checks": {}},
                    {"id": "plain-note", "title": "Plain note", "status": "defining", "priority": 3,
                     "updated_at": iso(1), "checks": {}},
                ],
            },
        ],
    }


class TodayPlannerBackendTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH, main.AI_SERVICE
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })
        self.original_service = main.AI_SERVICE

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def write(self, data=None):
        main.DATA_PATH.write_text(json.dumps(data if data is not None else board(), ensure_ascii=False), encoding="utf-8")

    def client(self):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345")

    # ----- Cares -----
    async def test_cares_defaults_migrate_with_backup_and_saves_without_task_history_or_plate_changes(self):
        data = board()
        self.write(data)
        original = main.DATA_PATH.read_bytes()
        self.assertEqual(main.read_state()["cares"], {"text": "", "updated_at": None})
        daily = next(main.BACKUP_DIR.glob("daily-*.json"))
        self.assertEqual(daily.read_bytes(), original)
        before_state = copy.deepcopy(main.read_state())
        before_tasks = copy.deepcopy(before_state["projects"][0]["tasks"])
        before_plate = copy.deepcopy(before_state["projects"][0]["plate"])
        async with self.client() as client:
            saved = await client.put("/api/cares", json={"text": "  先把影子验证跑通\n权限申请拖太久  "})
            self.assertEqual(saved.status_code, 200)
            state = saved.json()
            self.assertEqual(state["cares"]["text"], "先把影子验证跑通\n权限申请拖太久")
            self.assertTrue(state["cares"]["updated_at"])
            self.assertEqual(state["projects"][0]["tasks"], before_tasks)
            self.assertEqual(state["projects"][0]["plate"], before_plate)
            self.assertEqual(main.read_state()["cares"], state["cares"])
            cleared = await client.put("/api/cares", json={"text": ""})
            self.assertEqual(cleared.status_code, 200)
            self.assertEqual(cleared.json()["cares"], {"text": "", "updated_at": None})
            self.assertEqual(cleared.json()["projects"][0]["tasks"], before_tasks)
            too_long = await client.put("/api/cares", json={"text": "x" * (today_planner.CARES_MAX_LENGTH + 1)})
            self.assertIn(too_long.status_code, (400, 422))
            rejected = await client.put("/api/cares", json={"text": "ok", "unknown": True})
            self.assertIn(rejected.status_code, (400, 422))
        self.assertEqual(main.read_state()["projects"][0]["tasks"], before_tasks)

    async def test_cares_history_works_across_legacy_split_and_projects_without_task_history(self):
        data = board()
        self.write(data)
        main.read_state()
        for project_id, path in [(item["id"], f"/api/state?project_id={item['id']}") for item in data["projects"]]:
            state = main.read_state()
            self.assertEqual(state["cares"], {"text": "", "updated_at": None})
        async with self.client() as client:
            first = await client.put("/api/cares", json={"text": "First global cares"})
            self.assertEqual(first.status_code, 200)
            self.assertEqual(len(first.json()["cares_history"]), 1)
            self.assertEqual(first.json()["cares_history"][0]["origin_state"], "")
            self.assertEqual(first.json()["cares_history"][0]["new_state"], "First global cares")
            second = await client.put("/api/cares", json={"text": "Second global cares"})
            self.assertEqual(second.status_code, 200)
            self.assertEqual([row["new_state"] for row in second.json()["cares_history"]], ["Second global cares", "First global cares"])
            self.assertEqual(second.json()["projects"][0]["tasks"], first.json()["projects"][0]["tasks"])
            # Reads through the portable history API in legacy mode, and explicit convenience route.
            legacy_history = await client.get("/api/history", params={"entity_type": "cares", "entity_id": "global"})
            self.assertEqual(legacy_history.status_code, 200)
            cares_events = [event for event in legacy_history.json()["events"] if event["entity_type"] == "cares"]
            self.assertEqual(len(cares_events), 2)
            self.assertEqual(cares_events[0]["payload"], {"field": "Cares", "before": "First global cares", "after": "Second global cares"})
            self.assertEqual(cares_events[1]["payload"], {"field": "Cares", "before": "", "after": "First global cares"})
            shortcut = await client.get("/api/cares/history")
            self.assertEqual(shortcut.status_code, 200)
            self.assertEqual([e["id"] for e in shortcut.json()["events"] if e["entity_type"] == "cares"], [e["id"] for e in cares_events])
            # No task history events were added by Cares saves.
            task_events = (await client.get("/api/history", params={"entity_type": "task"})).json()["events"]
            self.assertEqual(task_events, [])
            migrated = await client.post("/api/history/migrate")
            self.assertEqual(migrated.status_code, 200)
        migrated_data = json.loads(main.DATA_PATH.read_text())
        self.assertNotIn("cares_history", migrated_data)
        self.assertEqual(migrated_data["cares"]["text"], "Second global cares")
        split_history = json.loads(main.DATA_PATH.with_name("history.json").read_text())
        cares_split = [event for event in split_history["events"] if event["entity_type"] == "cares"]
        self.assertEqual(len(cares_split), 2)
        self.assertEqual([event["payload"]["after"] for event in cares_split], ["First global cares", "Second global cares"])
        task_event_count = len([event for event in split_history["events"] if event["entity_type"] == "task"])
        async with self.client() as client:
            third = await client.put("/api/cares", json={"text": "Third global cares"})
            self.assertEqual(third.status_code, 200)
            self.assertNotIn("cares_history", third.json())
            cleared = await client.put("/api/cares", json={"text": ""})
            self.assertEqual(cleared.status_code, 200)
            response = await client.get("/api/history", params={"entity_type": "cares", "entity_id": "global"})
            events = response.json()["events"]
            self.assertEqual(events[1]["payload"]["before"], "Second global cares")
            self.assertEqual(events[1]["payload"]["after"], "Third global cares")
            self.assertEqual(events[0]["payload"]["before"], "Third global cares")
            self.assertEqual(events[0]["payload"]["after"], "")
            self.assertTrue(events[0]["metadata"]["cares_cleared"])
            task_after = (await client.get("/api/history", params={"entity_type": "task"})).json()["events"]
            self.assertEqual(len(task_after), task_event_count)
        split_after = json.loads(main.DATA_PATH.with_name("history.json").read_text())
        self.assertEqual(split_after["events"][-2]["entity_type"], "cares")
        self.assertEqual(split_after["events"][-2]["entity_id"], "global")

    # ----- Deterministic scan -----
    async def test_scan_is_whole_board_shared_bandwidth_and_urgent_is_independent_of_cares(self):
        data = board()
        data["projects"][0]["tasks"].append({
            "id": "parent-near", "title": "Parent near", "status": "defining", "priority": 1,
            "deadline": "2026-01-10", "updated_at": iso(1), "checks": {},
        })
        data["projects"][0]["tasks"].append({
            "id": "child-near", "title": "Child near", "status": "defining", "parent_id": "parent-near",
            "priority": 1, "deadline": "2026-01-10", "updated_at": iso(1), "checks": {},
        })
        fixed_now = datetime.fromisoformat("2026-01-10T10:00:00+08:00")
        empty = today_planner.scan_board(data, now=fixed_now)
        focused_data = copy.deepcopy(data)
        focused_data["cares"] = {"text": "想把影子验证完整跑通，但权限卡住了", "updated_at": "2026-01-09T09:00:00+08:00"}
        focused = today_planner.scan_board(focused_data, now=fixed_now)
        self.assertEqual([item["task_id"] for item in empty["urgent"]], [item["task_id"] for item in focused["urgent"]])
        urgent_ids = {item["task_id"] for item in focused["urgent"]}
        self.assertEqual(len(urgent_ids & {"overdue1", "overdue1-child"}), 1)  # parent/child dedup
        self.assertIn("blocked-old", urgent_ids)
        self.assertIn("deliver-old", urgent_ids)
        self.assertIn("p2-urgent", urgent_ids)
        self.assertIn("p2-sub", urgent_ids)  # when overdue across project
        self.assertNotIn("archived-old", urgent_ids)
        self.assertNotIn("today1", urgent_ids)  # already in Today
        self.assertNotIn("today2", urgent_ids)
        self.assertEqual(empty["projects"], 2)
        self.assertEqual(empty["open_tasks"], len([t for p in data["projects"] for t in p["tasks"] if t["status"] != "archived"]))
        self.assertEqual(empty["subtasks"], 3)
        self.assertEqual(empty["today_used"], 3.5)
        self.assertEqual(empty["remaining"], 2.5)
        self.assertEqual(empty["daily_bandwidth"], 6.0)
        # Low severity notice exists but is not urgent; blocker notice reflects explicit dependency chain.
        self.assertIn("low-note", {item["task_id"] for item in empty["notices"]})
        self.assertIn("blocks 1 task", next(item for item in empty["all_items"] if item["task"]["id"] == "blocker")["evidence_list"])

    async def test_scan_surfaces_deadlines_priority_urgent_wording_and_milestones_outside_cares(self):
        data = {
            "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
            "projects": [{
                "id": "p", "name": "Deadlines", "tasks": [
                    {"id": "high-alone", "title": "High priority alone", "status": "defining", "priority": 1,
                     "updated_at": "2026-01-09T09:00:00+08:00", "checks": {}},
                    {"id": "due-later", "title": "Due later", "status": "defining", "priority": 2,
                     "deadline": "2026-01-15", "updated_at": "2026-01-09T09:00:00+08:00", "checks": {}},
                    {"id": "wording", "title": "Customer escalation", "description": "URGENT: production outage",
                     "status": "in_progress", "priority": 3, "updated_at": "2026-01-09T09:00:00+08:00",
                     "checks": {"ship": "x", "approach": "y"}},
                    {"id": "normal", "title": "Normal work", "status": "defining", "priority": 3,
                     "updated_at": "2026-01-09T09:00:00+08:00", "checks": {}},
                ],
                "milestones": [{
                    "id": "m1", "title": "Release gate", "status": "open", "target_date": "2026-01-12",
                    "task_ids": [], "criteria": "Green", "hidden": False,
                }],
                "plate": {"closed": False, "entries": []},
            }],
        }
        scan = today_planner.scan_board(data, now=datetime.fromisoformat("2026-01-10T10:00:00+08:00"))
        urgent_by_id = {item["task_id"]: item for item in scan["urgent"]}
        self.assertIn("high-alone", urgent_by_id)
        self.assertIn("High priority", urgent_by_id["high-alone"]["evidence_list"])
        self.assertIn("wording", urgent_by_id)
        self.assertTrue(any("Urgent wording" in evidence for evidence in urgent_by_id["wording"]["evidence_list"]))
        notice_by_id = {item["task_id"]: item for item in scan["notices"]}
        self.assertIn("due-later", notice_by_id)
        self.assertIn("Due in 5d", notice_by_id["due-later"]["evidence_list"])
        self.assertNotIn("normal", urgent_by_id)
        self.assertEqual(scan["milestone_notices"][0]["title"], "Release gate")
        self.assertEqual(scan["milestone_notices"][0]["evidence"], "Milestone due in 2d")
        # Cares is irrelevant: the same board signals appear with an unrelated Cares note.
        data["cares"] = {"text": "Only normal work matters", "updated_at": "2026-01-09T09:00:00+08:00"}
        focused = today_planner.scan_board(data, now=datetime.fromisoformat("2026-01-10T10:00:00+08:00"))
        self.assertEqual([item["task_id"] for item in focused["urgent"]], [item["task_id"] for item in scan["urgent"]])
        prepared = today_planner.build_plan_prompt(data, now=datetime.fromisoformat("2026-01-10T10:00:00+08:00"))
        self.assertIn("Release gate", prepared["user_prompt"])
        self.assertIn("Urgent wording", prepared["user_prompt"])
        response = today_planner.build_plan_response({"reads": {}, "candidates": [], "decisions": []}, prepared, "rid")
        self.assertTrue(any(item["kind"] == "milestone" and item["title"] == "Release gate" for item in response["beyond"]))

    async def test_deterministic_cares_recall_marks_urgent_and_backfills_missing_candidates(self):
        fixed_now = datetime.fromisoformat("2026-01-10T10:00:00+08:00")
        data = {
            "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
            "cares": {"text": "email complaint follow-up", "updated_at": iso(1)},
            "projects": [{
                "id": "p1", "name": "CPS", "milestones": [],
                "plate": {"closed": False, "entries": [], "reviews": []},
                "tasks": [
                    {"id": "care-parent", "title": "Email complaint escalation", "status": "blocked",
                     "priority": 2, "updated_at": iso(5), "checks": {"stuck": "access", "wait": "owner", "when": "2026-01-20"}},
                    {"id": "care-child", "title": "Unrelated blocked child", "parent_id": "care-parent",
                     "status": "blocked", "priority": 2, "updated_at": iso(5),
                     "checks": {"stuck": "x", "wait": "y", "when": "2026-01-20"}},
                    {"id": "care-candidate", "title": "Prepare email complaint review", "status": "defining",
                     "priority": 3, "updated_at": iso(1), "checks": {}},
                    {"id": "plain", "title": "Plain work", "status": "defining",
                     "priority": 3, "updated_at": iso(1), "checks": {}},
                ],
            }],
        }
        scan = today_planner.scan_board(data, now=fixed_now)
        urgent_by_id = {item["task_id"]: item for item in scan["urgent"]}
        self.assertIn("care-parent", urgent_by_id)
        self.assertNotIn("care-child", urgent_by_id)
        self.assertIn("complaint", urgent_by_id["care-parent"]["cares_matches"])
        prepared = today_planner.build_plan_prompt(data, now=fixed_now)
        self.assertIn("care-candidate", {item["task_id"] for item in prepared["cares_candidates"]})
        response = today_planner.build_plan_response({
            "reads": {}, "decisions": [],
            "candidates": [{"task_id": "plain", "hours": 1, "reason": "Plain work."}],
        }, prepared, "cares-recall")
        by_id = {item["task_id"]: item for item in response["candidates"]}
        self.assertIn("care-candidate", by_id)
        self.assertEqual(by_id["care-candidate"]["source"]["type"], "cares_match")
        self.assertIn(by_id["care-candidate"]["source"]["quote"], data["cares"]["text"])
        self.assertEqual(by_id["plain"]["source"]["type"], "board_signal")

    async def test_prompt_includes_all_eligible_candidates_and_tells_ai_to_prioritize_cares(self):
        fixed_now = datetime.fromisoformat("2026-01-10T10:00:00+08:00")
        tasks = [
            {"id": "care-a", "title": "整理影子验证报告", "description": "输出报告", "status": "defining",
             "priority": 3, "updated_at": iso(1), "checks": {}},
            {"id": "care-b", "title": "推进权限申请", "status": "defining", "priority": 3,
             "updated_at": iso(1), "checks": {}},
        ]
        tasks += [
            {"id": f"filler-{index}", "title": f"Unrelated note {index}", "status": "defining",
             "priority": 3, "updated_at": iso(1), "checks": {}}
            for index in range(45)
        ]
        data = {
            "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
            "cares": {"text": "把影子验证的报告尽快整理完，权限申请拖太久", "updated_at": iso(1)},
            "projects": [{
                "id": "p1", "name": "CPS", "milestones": [],
                "plate": {"closed": False, "entries": []}, "tasks": tasks,
            }],
        }
        prepared = today_planner.build_plan_prompt(data, now=fixed_now)
        candidate_ids = [item["task_id"] for item in prepared["payload"]["candidates"]]
        self.assertEqual(len(candidate_ids), len(tasks))
        self.assertIn("care-a", candidate_ids)
        self.assertIn("care-b", candidate_ids)
        self.assertIn(data["cares"]["text"], prepared["user_prompt"])
        self.assertIn("highest-priority", prepared["system_prompt"])
        self.assertIn("(1) cares-related tasks", prepared["system_prompt"])
        self.assertIn("(2) High/Very high priority", prepared["system_prompt"])
        self.assertIn("urgently needing the user's push", prepared["system_prompt"])
        candidate_payload = {item["task_id"]: item for item in prepared["payload"]["candidates"]}
        self.assertIn("影子", candidate_payload["care-a"]["cares_matches"])
        # AI picks keep their order, while deterministic cares recall appends missing care matches.
        model_value = {
            "reads": {}, "decisions": [],
            "candidates": [
                {"task_id": "care-b", "hours": 1, "reason": "Matches the cares note about permissions.",
                 "source": {"type": "cares_match", "quote": "权限申请"}},
                {"task_id": "filler-10", "hours": 1, "reason": "Board signal."},
            ],
        }
        response = today_planner.build_plan_response(model_value, prepared, "req-ai-priority")
        self.assertEqual([item["task_id"] for item in response["candidates"]], ["care-b", "filler-10", "care-a"])
        self.assertEqual(response["candidates"][0]["source"], {"type": "cares_match", "quote": "权限申请"})
        self.assertEqual(response["candidates"][1]["source"]["type"], "board_signal")
        self.assertEqual(response["candidates"][2]["source"]["type"], "cares_match")

    async def test_prompt_trims_candidates_to_fit_the_byte_budget(self):
        fixed_now = datetime.fromisoformat("2026-01-10T10:00:00+08:00")
        tasks = [
            {"id": f"long-{index}", "title": f"Long task {index} " + "x" * 150,
             "description": "y" * 240, "status": "defining", "priority": 2,
             "updated_at": iso(1), "checks": {"scope": "z" * 120}}
            for index in range(150)
        ]
        data = {
            "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
            "projects": [{
                "id": "p1", "name": "Large", "milestones": [],
                "plate": {"closed": False, "entries": []}, "tasks": tasks,
            }],
        }
        prepared = today_planner.build_plan_prompt(data, now=fixed_now)
        self.assertLessEqual(len(prepared["user_prompt"].encode("utf-8")), today_planner.MAX_PROMPT_BYTES)
        self.assertGreater(len(prepared["payload"]["candidates"]), 0)
        self.assertLess(len(prepared["payload"]["candidates"]), len(tasks))
        self.assertTrue(any("omitted from the bounded AI context" in warning for warning in prepared["warnings"]))

    async def test_scan_route_is_read_only_even_before_cares_migration(self):
        data = board()
        data.pop("cares", None)
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        self.assertFalse(main.BACKUP_DIR.exists())
        async with self.client() as client:
            response = await client.get("/api/today-plan/scan")
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertGreaterEqual(payload["urgent_count"], 1)
            self.assertNotIn("text", payload["cares"])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    # ----- Prompt / preview / generation -----
    async def test_prompt_preview_is_exact_and_writes_nothing(self):
        data = board()
        data.pop("cares", None)
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        llm = FakeLlm(result={"candidates": [], "reads": {}, "decisions": []})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            preview = await client.post("/api/ai/prompt-preview", json={"kind": "today_plan", "request": {"schema_version": 1, "request_id": "preview-1"}})
            self.assertEqual(preview.status_code, 200, preview.text)
            body = preview.json()
            self.assertEqual(body["kind"], "today_plan")
            self.assertIn('"urgent"', body["user_prompt"])
            self.assertIn("overdue1", body["user_prompt"])
            self.assertIn("Migration", body["user_prompt"])
            self.assertNotIn("archived-old", body["user_prompt"])
            self.assertEqual(llm.calls, [])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_plan_route_pins_urgent_drops_invalid_candidates_and_never_writes_state(self):
        data = board()
        data["cares"] = {"text": "想把影子验证跑通，权限申请拖太久", "updated_at": "2026-01-09T09:00:00+08:00"}
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        llm = FakeLlm(result={
            "reads": {"cares": ["ship shadow validation"], "worries": ["slow access"], "hopes": ["first comparison"], "open_questions": ["who owns access?"]},
            "candidates": [
                {"task_id": "low-note", "hours": 1.5, "reason": "Addresses the stale card.",
                 "source": {"type": "cares_match", "quote": "影子验证"}},
                {"task_id": "blocker", "hours": 2, "reason": "Blocks another task.",
                 "source": {"type": "board_signal", "evidence": "Status in_progress"}},
                {"task_id": "blocker", "hours": 2, "reason": "Duplicate should be dropped."},
                {"task_id": "plain-note", "hours": 1, "reason": "Invented quote should downgrade.",
                 "source": {"type": "cares_match", "quote": "not in cares"}},
                {"task_id": "overdue1", "hours": 1, "reason": "Urgent duplicates must not be candidates."},
                {"task_id": "missing", "hours": 1, "reason": "Unknown id."},
                {"task_id": "today1", "hours": 1, "reason": "Already in Today."},
                {"task_id": "low-note", "hours": 99, "reason": "Second duplicate."},
            ],
            "decisions": ["Decide whether to confirm replacing parent entries.", "Second decision.", "Third should be dropped."],
            "unexpected": "ignored",
        })
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            preview = await client.post("/api/ai/prompt-preview", json={"kind": "today_plan", "request": {"schema_version": 1, "request_id": "req-1"}})
            response = await client.post("/api/ai/today-plan", json={"schema_version": 1, "request_id": "req-1"})
            self.assertEqual(response.status_code, 200, response.text)
            body = response.json()
        self.assertEqual(len(llm.calls), 1)
        self.assertEqual(llm.calls[0]["system"], preview.json()["system_prompt"])
        self.assertEqual(llm.calls[0]["user"], preview.json()["user_prompt"])
        self.assertEqual(llm.calls[0]["timeout"], 60.0)
        self.assertEqual(body["request_id"], "req-1")
        self.assertEqual(body["prompt_version"], today_planner.PROMPT_VERSION)
        self.assertEqual(body["reads"]["cares"], ["ship shadow validation"])
        self.assertEqual(len(body["decisions"]), 2)
        urgent_ids = {item["task_id"] for item in body["urgent"]}
        self.assertEqual(len(urgent_ids & {"overdue1", "overdue1-child"}), 1)
        self.assertIn("p2-urgent", urgent_ids)
        candidate_ids = [item["task_id"] for item in body["candidates"]]
        self.assertNotIn("overdue1", candidate_ids)
        self.assertNotIn("overdue1-child", candidate_ids)
        self.assertNotIn("today1", candidate_ids)
        self.assertNotIn("missing", candidate_ids)
        self.assertEqual(candidate_ids.count("low-note"), 1)
        low = next(item for item in body["candidates"] if item["task_id"] == "low-note")
        self.assertEqual(low["source"], {"type": "cares_match", "quote": "影子验证"})
        self.assertEqual(low["hours"], 1.5)
        plain = next(item for item in body["candidates"] if item["task_id"] == "plain-note")
        self.assertEqual(plain["source"]["type"], "board_signal")
        self.assertTrue(plain["source"]["evidence"])
        self.assertEqual(body["cares"]["present"], True)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_plan_route_retries_once_when_model_returns_wrong_plan_schema(self):
        data = board()
        data["cares"] = {"text": "keep going", "updated_at": "2026-01-09T09:00:00+08:00"}
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        results = [
            {"cares": ["ship"], "worries": [], "hopes": [], "open_questions": []},
            {
                "reads": {"cares": ["ship"], "worries": [], "hopes": [], "open_questions": []},
                "candidates": [{"task_id": "low-note", "hours": 1, "reason": "Cares match.", "source": {"type": "cares_match", "quote": "keep going"}}],
                "decisions": [],
            },
        ]
        class RetryLlm(FakeLlm):
            def __init__(self):
                super().__init__()
                self.results = list(results)
            async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
                self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
                return copy.deepcopy(self.results.pop(0))
        llm = RetryLlm()
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            response = await client.post("/api/ai/today-plan", json={"schema_version": 1, "request_id": "retry-1"})
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["request_id"], "retry-1")
        self.assertEqual([item["task_id"] for item in body["candidates"]], ["low-note"])
        self.assertEqual(len(llm.calls), 2)
        self.assertIn("IMPORTANT: Your previous answer did not match the Today plan schema", llm.calls[1]["user"])
        self.assertIn("\"candidates\" MUST be a JSON array", llm.calls[1]["user"])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_plan_route_retries_once_when_cares_note_has_no_cares_match_candidate(self):
        data = board()
        data["cares"] = {"text": "quiet follow-up", "updated_at": "2026-01-09T09:00:00+08:00"}
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        results = [
            {"reads": {"cares": ["quiet"]}, "candidates": [
                {"task_id": "low-note", "hours": 1, "reason": "Stale card."},
            ], "decisions": []},
            {"reads": {"cares": ["quiet"]}, "candidates": [
                {"task_id": "low-note", "hours": 1, "reason": "Matches quiet follow-up.",
                 "source": {"type": "cares_match", "quote": "quiet"}},
            ], "decisions": []},
        ]
        class CaresRetryLlm(FakeLlm):
            def __init__(self):
                super().__init__()
                self.results = list(results)
            async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
                self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
                return copy.deepcopy(self.results.pop(0))
        llm = CaresRetryLlm()
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            response = await client.post("/api/ai/today-plan", json={"schema_version": 1, "request_id": "cares-retry-1"})
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["candidates"][0]["source"], {"type": "cares_match", "quote": "quiet"})
        self.assertEqual(len(llm.calls), 2)
        self.assertIn("contained no cares_match source", llm.calls[1]["user"])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_plan_response_accepts_harmless_envelope_variations(self):
        data = board()
        data["cares"] = {"text": "keep going", "updated_at": "2026-01-09T09:00:00+08:00"}
        prepared = today_planner.build_plan_prompt(data, now=datetime.fromisoformat("2026-01-10T10:00:00+08:00"))
        candidate = {"task_id": "low-note", "hours": 1, "reason": "Cares match.", "source": {"type": "cares_match", "quote": "keep going"}}
        nested = today_planner.build_plan_response(
            {"today_plan": {"reads": {"cares": ["ship"]}, "candidates": [candidate], "decisions": []}}, prepared, "nested"
        )
        self.assertEqual([item["task_id"] for item in nested["candidates"]], ["low-note"])
        mapped = today_planner.build_plan_response(
            {"reads": {"cares": []}, "candidates": {"low-note": candidate}, "decisions": []}, prepared, "mapped"
        )
        self.assertEqual([item["task_id"] for item in mapped["candidates"]], ["low-note"])
        flat = today_planner.build_plan_response(
            {"cares": ["ship"], "worries": [], "hopes": [], "open_questions": [], "candidates": [candidate], "decisions": []},
            prepared, "flat",
        )
        self.assertEqual(flat["reads"]["cares"], ["ship"])

    async def test_plan_route_failure_categories_and_stale_cares(self):
        data = board()
        data["cares"] = {"text": "Old cares", "updated_at": "2025-12-01T09:00:00+08:00"}
        self.write(data)
        before = main.DATA_PATH.read_bytes()
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=FakeLlm(error=AiError("timeout", "Timed out", 504)))
        async with self.client() as client:
            failed = await client.post("/api/ai/today-plan", json={"schema_version": 1, "request_id": "r1"})
            self.assertEqual(failed.status_code, 504)
            self.assertEqual(failed.json()["detail"]["code"], "timeout")
            bad = await client.post("/api/ai/today-plan", json={"schema_version": 2, "request_id": "r1"})
            self.assertEqual(bad.status_code, 400)
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=FakeLlm(result={"reads": {}, "candidates": "bad"}))
        async with self.client() as client:
            invalid = await client.post("/api/ai/today-plan", json={"schema_version": 1, "request_id": "r2"})
            self.assertEqual(invalid.status_code, 502)
            self.assertEqual(invalid.json()["detail"]["code"], "invalid_output")
            preview = await client.post("/api/ai/prompt-preview", json={"kind": "today_plan", "request": {"schema_version": 1, "request_id": "r2"}})
            self.assertIn('"cares"', preview.json()["user_prompt"])
            self.assertNotIn('"focus"', preview.json()["user_prompt"])
            self.assertIn("stale", preview.json()["warnings"][0].lower())
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    # ----- Atomic apply -----
    async def test_apply_adds_to_each_owning_project_without_changing_tasks_and_uses_one_snapshot(self):
        self.write()
        main.read_state()
        before = main.read_state()
        tasks_before = copy.deepcopy(before["projects"][0]["tasks"])
        project2_tasks = copy.deepcopy(before["projects"][1]["tasks"])
        async with self.client() as client:
            response = await client.post("/api/today-plan/apply", json={
                "items": [
                    {"task_id": "low-note", "project_id": "p1", "bandwidth": 1.25},
                    {"task_id": "p2-parent", "project_id": "p2", "bandwidth": 0.75},
                ],
            })
        self.assertEqual(response.status_code, 200, response.text)
        state = response.json()
        self.assertEqual(state, main.read_state())
        self.assertEqual(state["projects"][0]["tasks"], tasks_before)
        self.assertEqual(state["projects"][1]["tasks"], project2_tasks)
        entries1 = [entry for entry in state["projects"][0]["plate"]["entries"] if entry["active"]]
        entries2 = [entry for entry in state["projects"][1]["plate"]["entries"] if entry["active"]]
        self.assertEqual({entry["task_id"] for entry in entries1}, {"today1", "low-note"})
        self.assertEqual({entry["task_id"] for entry in entries2}, {"today2", "p2-parent"})
        self.assertEqual(main.bandwidth_used(state), 5.5)

    async def test_apply_conflicts_are_atomic_and_explicit(self):
        self.write()
        main.read_state()
        before = main.DATA_PATH.read_bytes()
        # Parent/child both selected.
        async with self.client() as client:
            both = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "p2-parent", "project_id": "p2", "bandwidth": 1},
                {"task_id": "p2-sub", "project_id": "p2", "bandwidth": 1},
            ]})
            self.assertEqual(both.status_code, 409)
            self.assertEqual(both.json()["detail"]["code"], "parent_child")
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
        data = board()
        data["projects"][1]["plate"]["entries"].append({"id": "e3", "task_id": "p2-sub", "active": True, "bandwidth": 1.0})
        self.write(data)
        main.read_state()
        before = main.DATA_PATH.read_bytes()
        async with self.client() as client:
            # Related active Today entry needs explicit confirmation.
            replace_needed = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "p2-parent", "project_id": "p2", "bandwidth": 1},
            ]})
            self.assertEqual(replace_needed.status_code, 409)
            self.assertEqual(replace_needed.json()["detail"]["code"], "replace_related")
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
            replaced = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "p2-parent", "project_id": "p2", "bandwidth": 1},
            ], "replace_related": True})
            self.assertEqual(replaced.status_code, 200)
            entries = [entry for entry in replaced.json()["projects"][1]["plate"]["entries"] if entry["active"]]
            self.assertEqual({entry["task_id"] for entry in entries}, {"today2", "p2-parent"})
            # Capacity conflict is atomic across all projects.
            current = main.DATA_PATH.read_bytes()
            over = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "p2-sub", "project_id": "p2", "bandwidth": 5},
            ], "replace_related": True})
            self.assertEqual(over.status_code, 409)
            self.assertEqual(over.json()["detail"]["code"], "capacity")
            self.assertEqual(main.DATA_PATH.read_bytes(), current)
            # Missing/archived/already report structured conflicts and write nothing.
            for item, code in [
                ({"task_id": "archived-old", "project_id": "p1", "bandwidth": 1}, "archived"),
                ({"task_id": "today1", "project_id": "p1", "bandwidth": 1}, "already"),
                ({"task_id": "missing", "project_id": "p1", "bandwidth": 1}, "task_missing"),
            ]:
                current = main.DATA_PATH.read_bytes()
                response = await client.post("/api/today-plan/apply", json={"items": [item]})
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["detail"]["code"], code)
                self.assertEqual(main.DATA_PATH.read_bytes(), current)

    async def test_apply_ignores_legacy_closed_flag_and_respects_capacity_disable_and_force_permission(self):
        data = board()
        data["projects"][0]["plate"]["closed"] = True
        self.write(data)
        main.read_state()
        async with self.client() as client:
            applied = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "low-note", "project_id": "p1", "bandwidth": 1},
            ]})
            self.assertEqual(applied.status_code, 200, applied.text)
            self.assertNotIn("closed", applied.json()["projects"][0]["plate"])
        data = board()
        data["settings"]["daily_bandwidth"] = 4.0
        self.write(data)
        main.read_state()
        async with self.client() as client:
            # 3.5h used + 1h > 4h, and force is not enabled in settings.
            over = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "low-note", "project_id": "p1", "bandwidth": 1}, {"task_id": "p2-parent", "project_id": "p2", "bandwidth": 0.25},
            ]})
            self.assertEqual(over.status_code, 409)
            self.assertEqual(over.json()["detail"]["code"], "capacity")
            no_force = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "low-note", "project_id": "p1", "bandwidth": 1},
            ], "force": True})
            self.assertEqual(no_force.status_code, 409)
        data["settings"]["plate_force"] = True
        self.write(data)
        main.read_state()
        async with self.client() as client:
            forced = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "low-note", "project_id": "p1", "bandwidth": 1},
            ], "force": True})
            self.assertEqual(forced.status_code, 200)
            self.assertTrue(any(entry["task_id"] == "low-note" and entry["forced"] for entry in forced.json()["projects"][0]["plate"]["entries"]))
        data["settings"]["plate_check"] = False
        self.write(data)
        main.read_state()
        async with self.client() as client:
            unchecked = await client.post("/api/today-plan/apply", json={"items": [
                {"task_id": "low-note", "project_id": "p1", "bandwidth": 5},
            ]})
            self.assertEqual(unchecked.status_code, 200)

    # ----- Legacy focus → cares migration -----
    async def test_legacy_focus_state_and_embedded_history_migrate_on_load(self):
        data = board()
        data["focus"] = {"text": "Legacy focus", "updated_at": iso(1)}
        data["focus_history"] = [
            {"field_name": "Focus note", "origin_state": "Legacy focus", "new_state": "", "timestamp": "2026-01-09 10:00", "focus_cleared": True},
            {"field_name": "Focus note", "origin_state": "", "new_state": "Legacy focus", "timestamp": "2026-01-08 10:00", "focus_cleared": False},
        ]
        self.write(data)
        original = main.DATA_PATH.read_bytes()
        state = main.read_state()
        self.assertEqual(state["cares"], {"text": "Legacy focus", "updated_at": iso(1)})
        self.assertNotIn("focus", state)
        self.assertNotIn("focus_history", state)
        self.assertEqual([row["field_name"] for row in state["cares_history"]], ["Cares", "Cares"])
        self.assertTrue(state["cares_history"][0]["cares_cleared"])
        self.assertFalse(state["cares_history"][1]["cares_cleared"])
        daily = next(main.BACKUP_DIR.glob("daily-*.json"))
        self.assertEqual(daily.read_bytes(), original)
        async with self.client() as client:
            cares = await client.get("/api/cares")
            self.assertEqual(cares.json(), {"text": "Legacy focus", "updated_at": iso(1)})
            history = await client.get("/api/cares/history")
            events = history.json()["events"]
            self.assertEqual(len(events), 2)
            self.assertEqual(events[0]["entity_type"], "cares")
            self.assertEqual(events[0]["event_type"], "cares_changed")
            self.assertEqual(events[0]["payload"], {"field": "Cares", "before": "Legacy focus", "after": ""})
            self.assertTrue(events[0]["metadata"]["cares_cleared"])

    async def test_legacy_split_focus_events_migrate_with_backup_and_keep_ids(self):
        history = history_store.empty_history("board_test")
        event = history_store.append_event(
            history, entity_type="focus", entity_id="global", project_id="board",
            entity_title="Global focus note", event_type="focus_changed",
            payload={"field": "Focus note", "before": "Old", "after": ""},
            when=iso(1), metadata={"focus_cleared": True, "legacy_source": "focus_history/0"},
        )
        event_id = event["id"]
        data = {"projects": [], "focus": {"text": "", "updated_at": None}, "history_ref": json_store.history_reference(history)}
        main.DATA_PATH.write_text(json_store.encode(data).decode("utf-8"), encoding="utf-8")
        main.DATA_PATH.with_name("history.json").write_bytes(json_store.encode(history))
        state = main.read_state()
        self.assertEqual(state["cares"], {"text": "", "updated_at": None})
        self.assertNotIn("focus", state)
        migrated_history = json.loads(main.DATA_PATH.with_name("history.json").read_text())
        self.assertGreaterEqual(migrated_history["revision"], history["revision"] + 1)
        self.assertEqual(len(migrated_history["events"]), 1)
        migrated = migrated_history["events"][0]
        self.assertEqual(migrated["id"], event_id)
        self.assertEqual(migrated["entity_type"], "cares")
        self.assertEqual(migrated["entity_title"], "Global cares note")
        self.assertEqual(migrated["event_type"], "cares_changed")
        self.assertEqual(migrated["payload"]["field"], "Cares")
        self.assertTrue(migrated["metadata"]["cares_cleared"])
        self.assertNotIn("focus_cleared", migrated["metadata"])
        self.assertEqual(migrated["metadata"]["legacy_source"], "focus_history/0")
        daily = main.BACKUP_DIR / f"daily-{main.today_iso()}"
        self.assertTrue((daily / "history.json").is_file())
        self.assertIn('"focus"', (daily / "data.json").read_text())
        before = (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes())
        main.read_state()
        self.assertEqual(before, (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes()))

    async def test_import_migrates_legacy_bundle_names(self):
        self.write({"projects": []})
        main.read_state()
        history = history_store.empty_history("board_import")
        event = history_store.append_event(
            history, entity_type="focus", entity_id="global", project_id="board",
            entity_title="Global focus note", event_type="focus_changed",
            payload={"field": "Focus note", "before": "", "after": "Imported"},
            when=iso(1), metadata={"focus_cleared": False},
        )
        data = {"projects": [], "focus": {"text": "Imported", "updated_at": iso(1)},
                "history_ref": json_store.history_reference(history)}
        expected = json_store.digest(main.DATA_PATH.read_bytes())
        async with self.client() as client:
            response = await client.post("/api/import", json={
                "schema_version": 1, "data": data, "history": history, "expected_state_sha256": expected,
            })
        self.assertEqual(response.status_code, 200, response.text)
        imported = json.loads(main.DATA_PATH.read_text())
        self.assertEqual(imported["cares"]["text"], "Imported")
        self.assertNotIn("focus", imported)
        imported_history = json.loads(main.DATA_PATH.with_name("history.json").read_text())
        imported_event = imported_history["events"][0]
        self.assertEqual(imported_event["id"], event["id"])
        self.assertEqual(imported_event["entity_type"], "cares")
        self.assertEqual(imported_event["event_type"], "cares_changed")
        self.assertEqual(imported_event["payload"]["field"], "Cares")


if __name__ == "__main__":
    unittest.main()
