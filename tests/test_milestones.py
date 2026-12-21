"""Planning operations use isolated files, never personal task data."""
import copy
import asyncio
import json
from json import dumps, loads
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from types import SimpleNamespace
from pydantic import ValidationError
import main


class IsolatedASGIClient:
    """Exercise actual routes without adding a test-only HTTP dependency."""
    def request(self, method, path, json=None):
        async def run():
            messages = []
            received = False
            body = dumps(json).encode() if json is not None else b""
            async def receive():
                nonlocal received
                if not received:
                    received = True
                    return {"type": "http.request", "body": body, "more_body": False}
                await asyncio.Event().wait()
            async def send(message):
                messages.append(message)
            await main.app({"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                            "method": method, "scheme": "http", "path": path, "raw_path": path.encode(),
                            "root_path": "", "query_string": b"", "headers": [(b"content-type", b"application/json")],
                            "client": ("127.0.0.1", 1), "server": ("test", 80)}, receive, send)
            status = next(m["status"] for m in messages if m["type"] == "http.response.start")
            payload = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
            return SimpleNamespace(status_code=status, json=lambda: loads(payload))
        return asyncio.run(run())
    def post(self, path, json=None):
        return self.request("POST", path, json)
    def patch(self, path, json=None):
        return self.request("PATCH", path, json)
    def delete(self, path):
        return self.request("DELETE", path)


class MilestoneTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [
            {"id": "p", "name": "Project", "tasks": [
                {"id": "parent", "title": "Parent", "status": "in_progress", "progress": 70, "parent_id": None, "started_at": "2026-12-01", "deadline": "2026-12-10", "custom": "keep", "sort_order": 7},
                {"id": "child", "title": "Child", "status": "in_progress", "parent_id": "parent", "progress": 20},
            ], "plate": {"closed": False, "entries": [{"task_id": "child", "active": True, "bandwidth": 2}], "reviews": []}},
            {"id": "q", "name": "Other", "tasks": [{"id": "other", "title": "Other", "status": "backlog"}]},
        ]}), encoding="utf-8")
        self.client = IsolatedASGIClient()
        self.before = copy.deepcopy(main.read_state())

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def create(self, **values):
        state = main.create_milestone("p", main.MilestoneIn(title="Ready to release", **values))
        return state["projects"][0]["milestones"][-1]

    def test_legacy_dates_are_not_converted_or_invented(self):
        task = self.before["projects"][0]["tasks"][0]
        self.assertNotIn("planned_start", task)
        self.assertNotIn("planned_end", task)
        self.assertEqual(task["started_at"], "2026-12-01")
        item = self.create()
        self.assertIsNone(item["target_date"])
        self.assertEqual(item["task_ids"], [])
        self.assertEqual(item["status"], "open")
        self.assertEqual(main.read_state()["projects"][0]["tasks"], self.before["projects"][0]["tasks"])

    def test_child_date_changes_roll_up_parent_atomically_and_keep_membership(self):
        item = self.create(task_ids=["parent", "child"])
        state = main.patch_task("child", main.TaskPatch(started_at="2026-12-03", deadline="2026-12-18", record_log=True))
        parent, child = state["projects"][0]["tasks"]
        self.assertEqual((parent["started_at"], parent["deadline"]), ("2026-12-03", "2026-12-18"))
        self.assertEqual(parent["progress"], 70)
        self.assertEqual(child["parent_id"], "parent")
        self.assertEqual(state["projects"][0]["milestones"][0]["task_ids"], item["task_ids"])
        self.assertEqual(state["projects"][0]["plate"], self.before["projects"][0]["plate"])
        state = main.patch_task("child", main.TaskPatch(started_at="2026-12-05", deadline="2026-12-12"))
        self.assertEqual((state["projects"][0]["tasks"][0]["started_at"], state["projects"][0]["tasks"][0]["deadline"]), ("2026-12-05", "2026-12-12"))
        state = main.patch_task("child", main.TaskPatch(started_at=None, deadline=None))
        self.assertIsNone(state["projects"][0]["tasks"][0]["started_at"])
        self.assertIsNone(state["projects"][0]["tasks"][0]["deadline"])

    def test_parent_dates_span_children_and_shrink_after_child_deletion(self):
        main.patch_task("child", main.TaskPatch(started_at="2026-12-03", deadline="2026-12-10"))
        state = main.create_task(main.TaskIn(project_id="p", title="Later child", parent_id="parent", started_at="2026-12-08", deadline="2026-12-22"))
        later = state["projects"][0]["tasks"][-1]
        self.assertEqual(state["projects"][0]["tasks"][0]["deadline"], "2026-12-22")
        state = main.delete_task(later["id"])
        self.assertEqual(state["projects"][0]["tasks"][0]["deadline"], "2026-12-10")

    def test_reparenting_updates_both_date_envelopes_without_changing_child_dates(self):
        main.patch_task("child", main.TaskPatch(started_at="2026-12-03", deadline="2026-12-10"))
        state = main.create_task(main.TaskIn(project_id="p", title="Other parent", status="in_progress"))
        other_id = state["projects"][0]["tasks"][-1]["id"]
        state = main.create_task(main.TaskIn(project_id="p", title="Remaining child", parent_id="parent", started_at="2026-12-12", deadline="2026-12-20"))
        state = main.move_task("child", "in_progress", other_id, 0)
        tasks = {task["id"]: task for task in state["projects"][0]["tasks"]}
        self.assertEqual((tasks["parent"]["started_at"], tasks["parent"]["deadline"]), ("2026-12-12", "2026-12-20"))
        self.assertEqual((tasks[other_id]["started_at"], tasks[other_id]["deadline"]), ("2026-12-03", "2026-12-10"))
        self.assertEqual((tasks["child"]["started_at"], tasks["child"]["deadline"]), ("2026-12-03", "2026-12-10"))

    def test_many_to_many_parent_child_links_preserve_all_task_data(self):
        first = self.create(task_ids=["parent", "child"])
        second = self.create(task_ids=["child", "parent"])
        self.assertNotEqual(first["id"], second["id"])
        state = main.read_state()
        self.assertEqual(state["projects"][0]["tasks"], self.before["projects"][0]["tasks"])
        self.assertEqual(state["projects"][0]["plate"], self.before["projects"][0]["plate"])

    def test_parent_association_does_not_implicitly_include_child(self):
        self.assertEqual(self.create(task_ids=["parent"])["task_ids"], ["parent"])

    def test_cross_project_duplicate_and_unknown_references_fail_atomically(self):
        for ids in [["other"], ["missing"], ["parent", "parent"]]:
            before = main.DATA_PATH.read_bytes()
            with self.assertRaises(HTTPException):
                self.create(task_ids=ids)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
        item = self.create(task_ids=["parent"])
        before = main.DATA_PATH.read_bytes()
        response = self.client.patch(f"/api/projects/q/milestones/{item['id']}", json={"title": "Wrong project"})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_reference_removal_reorder_and_delete_do_not_change_tasks(self):
        first = self.create(task_ids=["parent", "child"])
        second = self.create(task_ids=["parent"])
        main.patch_milestone("p", first["id"], main.MilestonePatch(task_ids=["child", "parent"]))
        main.patch_milestone("p", first["id"], main.MilestonePatch(task_ids=["child"]))
        state = main.delete_milestone("p", first["id"])
        self.assertEqual(state["projects"][0]["milestones"][0]["id"], second["id"])
        self.assertEqual(state["projects"][0]["tasks"], self.before["projects"][0]["tasks"])

    def test_task_delete_cleans_every_milestone_including_children_and_logs(self):
        self.create(task_ids=["parent", "child"])
        self.create(task_ids=["child"])
        state = main.delete_task("parent")
        self.assertEqual(state["projects"][0]["tasks"], [])
        for item in state["projects"][0]["milestones"]:
            self.assertEqual(item["task_ids"], [])
            self.assertEqual(item["action_log"][0]["field_name"], "task_ids")
        self.assertFalse(state["projects"][0]["plate"]["entries"][0]["active"])

    def test_shared_task_has_one_plan_without_other_side_effects(self):
        self.create(task_ids=["parent"])
        self.create(task_ids=["parent"])
        state = main.patch_task("parent", main.TaskPatch(started_at="2026-12-12", deadline="2026-12-20", record_log=True))
        task = state["projects"][0]["tasks"][0]
        for key in ("status", "parent_id", "sort_order", "custom", "progress"):
            self.assertEqual(task[key], self.before["projects"][0]["tasks"][0][key])
        self.assertEqual(state["projects"][0]["plate"], self.before["projects"][0]["plate"])
        self.assertEqual(len(state["projects"][0]["tasks"]), 2)
        self.assertEqual(task["started_at"], "2026-12-12")
        self.assertEqual(task["deadline"], "2026-12-20")
        self.assertNotIn("planned_start", task)
        self.assertNotIn("planned_end", task)
        self.assertEqual({row["field_name"] for row in task["action_log"]}, {"started_at", "deadline"})

    def test_merged_date_range_validation_and_same_day_and_clearing(self):
        main.patch_task("parent", main.TaskPatch(started_at="2026-12-12", deadline="2026-12-12"))
        before = main.DATA_PATH.read_bytes()
        for changes in [{"deadline": "2026-12-11"}, {"started_at": "2026-12-13"}]:
            response = self.client.patch("/api/tasks/parent", json=changes)
            self.assertEqual(response.status_code, 400)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
        response = self.client.patch("/api/tasks/parent", json={"started_at": None})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["projects"][0]["tasks"][0]["started_at"])

    def test_editing_due_date_does_not_invent_a_start_date(self):
        main.update_state(lambda data: data["projects"][0]["tasks"][0].pop("started_at"))
        state = main.patch_task("parent", main.TaskPatch(deadline="2026-12-16", record_log=True))
        self.assertNotIn("started_at", state["projects"][0]["tasks"][0])
        self.assertEqual(state["projects"][0]["tasks"][0]["status"], "in_progress")

    def test_bad_calendar_dates_and_reversed_creation_are_rejected(self):
        for day in ["2026-02-30", "2026-13-01", "not-a-date", "0000-01-01"]:
            with self.assertRaises(ValidationError):
                main.MilestonePatch(target_date=day)
            with self.assertRaises(ValidationError):
                main.TaskPatch(started_at=day)
        with self.assertRaises(ValidationError):
            main.TaskIn(project_id="p", title="Bad plan", started_at="2026-12-15", deadline="2026-12-14")

    def test_milestone_target_and_task_completion_do_not_shift_or_achieve(self):
        item = self.create(target_date="2026-12-10", task_ids=["parent"])
        main.patch_task("parent", main.TaskPatch(progress=100, started_at="2026-12-12", deadline="2026-12-20"))
        before = copy.deepcopy(main.read_state()["projects"][0]["tasks"])
        state = main.patch_milestone("p", item["id"], main.MilestonePatch(target_date="2026-12-05"))
        self.assertEqual(state["projects"][0]["tasks"], before)
        self.assertEqual(state["projects"][0]["milestones"][0]["status"], "open")

    def test_achievement_is_explicit_validated_and_reopening_keeps_evidence(self):
        item = self.create()
        before = main.DATA_PATH.read_bytes()
        response = self.client.patch(f"/api/projects/p/milestones/{item['id']}", json={"status": "achieved"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        main.patch_milestone("p", item["id"], main.MilestonePatch(status="achieved", criteria="Validation passed", achieved_at="2026-12-13", achievement_note="Verified report"))
        state = main.patch_milestone("p", item["id"], main.MilestonePatch(status="open"))
        reopened = state["projects"][0]["milestones"][0]
        self.assertEqual(reopened["achievement_note"], "Verified report")
        self.assertEqual(reopened["achieved_at"], "2026-12-13")
        self.assertFalse(reopened["hidden"])
        self.assertTrue(any(row["new_state"] == "achieved" for row in reopened["action_log"]))

    def test_http_crud_returns_complete_state_and_null_text_is_rejected(self):
        response = self.client.post("/api/projects/p/milestones", json={"title": "  Ready  "})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["projects"]), 2)
        item = response.json()["projects"][0]["milestones"][0]
        self.assertEqual(item["title"], "Ready")
        for invalid in [{"title": None}, {"status": None}, {"task_ids": None}, {"title": " "}, {"unexpected": "x"}]:
            response = self.client.patch(f"/api/projects/p/milestones/{item['id']}", json=invalid)
            self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.delete(f"/api/projects/p/milestones/{item['id']}").status_code, 200)

    def test_no_second_task_date_schema_and_old_fields_are_removed_safely(self):
        for body in [{"planned_start": "2026-12-01"}, {"planned_end": None}]:
            self.assertEqual(self.client.patch("/api/tasks/parent", json=body).status_code, 422)
        task = {"id": "legacy", "status": "in_progress", "progress": 0, "started_at": "2026-12-01", "deadline": "2026-12-10", "planned_start": "2026-12-03", "planned_end": "2026-12-20"}
        main.migrate_task(task)
        self.assertEqual(task["started_at"], "2026-12-01")
        self.assertEqual(task["deadline"], "2026-12-10")
        self.assertNotIn("planned_start", task)
        self.assertNotIn("planned_end", task)
        self.assertTrue(any(row["origin_state"] == "2026-12-20" for row in task["action_log"]))
        empty = {"status": "defining", "planned_start": "2026-12-01", "planned_end": "2026-12-10"}
        main.migrate_task(empty)
        self.assertEqual((empty["started_at"], empty["deadline"]), ("2026-12-01", "2026-12-10"))

    def test_legacy_cancelled_milestone_becomes_hidden_without_losing_history(self):
        data = {"projects": [{"tasks": [], "milestones": [{"id": "old", "status": "cancelled", "task_ids": ["a"], "action_log": [{"field_name": "title", "origin_state": "", "new_state": "Keep", "timestamp": "2026-12-01"}]}]}]}
        self.assertTrue(main.migrate_state(data))
        item = data["projects"][0]["milestones"][0]
        self.assertEqual(item["status"], "open")
        self.assertTrue(item["hidden"])
        self.assertEqual(item["task_ids"], ["a"])
        self.assertTrue(any(row["origin_state"] == "cancelled" for row in item["action_log"]))
        self.assertFalse(main.migrate_state(data))

    def test_completion_hides_by_default_and_manual_show_preserves_completion(self):
        item = self.create(task_ids=["parent"])
        state = main.patch_milestone("p", item["id"], main.MilestonePatch(status="achieved", criteria="Passed", achieved_at="2026-12-13", achievement_note="Evidence"))
        self.assertTrue(state["projects"][0]["milestones"][0]["hidden"])
        state = main.patch_milestone("p", item["id"], main.MilestonePatch(hidden=False))
        shown = state["projects"][0]["milestones"][0]
        self.assertEqual(shown["status"], "achieved")
        self.assertFalse(shown["hidden"])
        self.assertEqual(shown["task_ids"], ["parent"])
        with self.assertRaises(ValidationError):
            main.MilestonePatch(status="cancelled")

    def test_bulk_display_is_atomic_project_scoped_and_not_a_status_change(self):
        one = self.create(task_ids=["parent"])
        two = self.create(task_ids=["child"])
        before = copy.deepcopy(main.read_state()["projects"][0]["tasks"])
        state = main.display_milestones("p", main.MilestoneDisplay(milestone_ids=[two["id"]]))
        items = state["projects"][0]["milestones"]
        self.assertEqual([m["hidden"] for m in items], [True, False])
        self.assertEqual([m["status"] for m in items], ["open", "open"])
        self.assertEqual(state["projects"][0]["tasks"], before)
        raw = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.display_milestones("p", main.MilestoneDisplay(milestone_ids=["unknown"]))
        self.assertEqual(raw, main.DATA_PATH.read_bytes())
