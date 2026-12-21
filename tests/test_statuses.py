"""Canonical task stages, compatible migration and delivery acceptance gates."""

import copy
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

import main


class StatusTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.task = {
            "id": "task", "title": "Work", "status": "in_progress",
            "progress": 42, "parent_id": None, "checks": {}, "action_log": [],
            "stress_score": 5, "stress_type": "normal", "priority": 2,
            "updated_at": "2026-12-11T09:00:00+08:00",
        }
        self.data = {"settings": dict(main.DEFAULT_SETTINGS), "projects": [
            {"id": "project", "name": "Test", "tasks": [self.task]}]}
        self.write()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def write(self):
        main.DATA_PATH.write_text(json.dumps(self.data))

    def test_migration_is_idempotent_and_preserves_progress_and_history(self):
        for old, new in main.LEGACY_TASK_STATUSES.items():
            for progress in (23, 100):
                with self.subTest(old=old, progress=progress):
                    item = {**copy.deepcopy(self.task), "status": old, "progress": progress,
                            "parent_id": "parent", "action_log": [
                                {"field_name": "status", "origin_state": old,
                                 "new_state": "blocked", "timestamp": "2026-12-11 09:00"},
                                {"field_name": "verify", "new_state": "done"}]}
                    self.assertTrue(main.migrate_task(item))
                    self.assertEqual(item["status"], new)
                    self.assertEqual(item["progress"], progress)
                    self.assertEqual(item["parent_id"], "parent")
                    self.assertEqual(item["updated_at"], self.task["updated_at"])
                    self.assertEqual(item["action_log"][0]["origin_state"], new)
                    self.assertEqual(item["action_log"][0]["timestamp"], "2026-12-11 09:00")
                    self.assertEqual(item["action_log"][1]["new_state"], "done")
                    snapshot = copy.deepcopy(item)
                    self.assertFalse(main.migrate_task(item))
                    self.assertEqual(item, snapshot)

    def test_load_migrates_and_persists_without_rewriting_backup(self):
        self.task["status"] = "done"
        self.write()
        original = main.DATA_PATH.read_bytes()
        state = main.read_state()
        self.assertEqual(state["projects"][0]["tasks"][0]["status"], "delivering")
        self.assertEqual(state["projects"][0]["tasks"][0]["progress"], 42)
        self.assertEqual(next(main.BACKUP_DIR.glob("daily-*.json")).read_bytes(), original)
        self.assertEqual(json.loads(main.DATA_PATH.read_text())["projects"][0]["tasks"][0]["status"], "delivering")
        saved = main.DATA_PATH.read_bytes()
        main.read_state()
        self.assertEqual(main.DATA_PATH.read_bytes(), saved)

    def test_api_exposes_only_canonical_stages(self):
        workflow = main.get_workflow()
        self.assertEqual(set(workflow["transitions"]), set(main.FLOW))
        self.assertEqual(workflow["exit_reviews"], {"in_progress": ("find", "risk")})
        for old in main.LEGACY_TASK_STATUSES:
            with self.assertRaises(ValidationError):
                main.TaskIn(project_id="project", title="Work", status=old)
        response = main.create_task(main.TaskIn(project_id="project", title="Delivery", status="delivering"))
        self.assertEqual(response["projects"][0]["tasks"][-1]["progress"], 100)

    def test_delivery_needs_execution_review_not_acceptance_checks(self):
        result = main.move_task("task", "delivering", "", 0,
                                main.StageAnswers(checks={"find": "Learned", "risk": "None"}))
        item = result["projects"][0]["tasks"][0]
        self.assertEqual((item["status"], item["progress"]), ("delivering", 100))
        self.assertNotIn("verify", item["checks"])
        self.assertEqual(main.week_stats([item])["open_count"], 0)

    def test_archive_checks_are_atomic_for_move_and_patch(self):
        self.task["status"] = "delivering"
        self.write()
        main.read_state()  # Set lazy defaults before checking failed writes.
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.move_task("task", "archived", "", 0, main.StageAnswers(checks={"verify": "Accepted"}))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        with self.assertRaises(HTTPException):
            main.patch_task("task", main.TaskPatch(status="archived"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.patch_task("task", main.TaskPatch(status="archived", checks={
            "verify": "Accepted", "fit": "Meets value", "next": "No follow-up"}))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "archived")

    def test_hover_can_archive_without_acceptance_answers(self):
        self.data["settings"]["gate_mode"] = "hover"
        self.task["status"] = "delivering"
        self.write()
        result = main.move_task("task", "archived", "", 0, main.StageAnswers())
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "archived")


if __name__ == "__main__":
    unittest.main()
