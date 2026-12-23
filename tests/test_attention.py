"""Six-category Attention, legacy compatibility and net-history checks."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_milestones import IsolatedASGIClient

import main


class AttentionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_path, self.old_backups = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.task = {"id": "task", "title": "Task", "status": "defining", "checks": {}, "action_log": [], "stress_type": "at-risk", "block_reason": "Missing access"}
        self.document = {"settings": copy.deepcopy(main.DEFAULT_SETTINGS), "projects": [{"id": "p", "name": "Test", "tasks": [self.task]}]}
        main.DATA_PATH.write_text(json.dumps(self.document), encoding="utf-8")
        self.client = IsolatedASGIClient()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.old_path, self.old_backups
        self.temp.cleanup()

    def current(self):
        return main.read_state()["projects"][0]["tasks"][0]

    def test_migration_preserves_bytes_history_and_at_risk_once(self):
        self.task["action_log"] = [{"field_name": "stress_type", "origin_state": "normal", "new_state": "at-risk", "timestamp": "2026-12-11 10:00"}]
        main.DATA_PATH.write_text(json.dumps(self.document), encoding="utf-8")
        before = main.DATA_PATH.read_bytes()
        migrated = self.current()
        self.assertEqual(migrated["attention_action"], "at_risk")
        self.assertNotIn("delivery_risk", migrated)
        self.assertEqual(migrated["stress_type"], "at-risk")
        self.assertEqual(migrated["attention_note"], "Missing access")
        self.assertEqual(migrated["action_log"], self.task["action_log"])
        self.assertIn(before, [file.read_bytes() for file in main.BACKUP_DIR.iterdir() if file.is_file()])
        saved = main.DATA_PATH.read_bytes()
        self.assertEqual(self.current(), migrated)
        self.assertEqual(main.DATA_PATH.read_bytes(), saved)

    def test_all_legacy_actions_map_without_guessing_from_note(self):
        for legacy, action in {"normal": "none", "challenge": "solve", "unclear": "clarify", "align": "align", "wait": "follow_up", "挑战性": "solve", "阻碍性": "follow_up", "at-risk": "at_risk", "obsolete": "at_risk"}.items():
            task = {"stress_type": legacy, "block_reason": "同事部门需要提供账号", "action_log": []}
            self.assertTrue(main.migrate_attention(task))
            self.assertEqual(task["attention_action"], action)
            self.assertNotIn("delivery_risk", task)
            self.assertFalse(main.migrate_attention(task))
        for task in ({"attention_action": "solve", "delivery_risk": True}, {"attention_action": None, "delivery_risk": False}, {"attention_action": "obsolete"}):
            task["attention_note"] = "Keep note"
            main.migrate_attention(task)
            self.assertEqual(task["attention_action"], "at_risk")
            self.assertEqual(task["attention_note"], "Keep note")
            self.assertNotIn("delivery_risk", task)
            self.assertFalse(main.migrate_attention(task))

    def test_http_create_and_patch_canonical_names_and_at_risk(self):
        for action in ("none", "clarify", "align", "solve", "follow_up", "at_risk"):
            response = self.client.post("/api/tasks", json={"project_id": "p", "title": action, "attention_action": action, "attention_note": "  Follow up  "})
            self.assertEqual(response.status_code, 200)
            created = response.json()["projects"][0]["tasks"][-1]
            self.assertEqual(created["attention_action"], action)
            self.assertNotIn("delivery_risk", created)
            self.assertEqual(created["attention_note"], "Follow up")
        before = self.current()
        response = self.client.patch("/api/tasks/task", json={"attention_action": "solve", "attention_note": "Investigate"})
        self.assertEqual(response.status_code, 200)
        updated = self.current()
        self.assertNotIn("delivery_risk", updated)
        self.assertEqual(updated["status"], before["status"])
        self.client.patch("/api/tasks/task", json={"attention_note": "New note"})
        self.assertEqual(self.current()["attention_action"], "solve")
        self.assertEqual(self.current()["attention_note"], "New note")

    def test_old_request_aliases_and_canonical_precedence(self):
        response = self.client.patch("/api/tasks/task", json={"stress_type": "unclear", "block_reason": "Confirm scope", "record_log": True})
        self.assertEqual(response.status_code, 200)
        updated = self.current()
        self.assertEqual(updated["attention_action"], "clarify")
        self.assertEqual(updated["attention_note"], "Confirm scope")
        self.assertNotIn("delivery_risk", updated)
        self.assertEqual({row["field_name"] for row in updated["action_log"]}, {"attention_action", "attention_note"})
        payload = main.TaskPatch(attention_action="solve", stress_type="unclear", attention_note="", block_reason="Old note", delivery_risk=False)
        main.patch_task("task", payload)
        self.assertEqual(self.current()["attention_action"], "solve")
        self.assertEqual(self.current()["attention_note"], "")
        self.assertNotIn("delivery_risk", self.current())
        response = self.client.patch("/api/tasks/task", json={"stress_type": "obsolete", "block_reason": "Keep legacy note"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.current()["attention_action"], "at_risk")
        self.assertEqual(self.current()["attention_note"], "Keep legacy note")
        main.patch_task("task", main.TaskPatch(attention_action="clarify", delivery_risk=True))
        self.assertEqual(self.current()["attention_action"], "at_risk")
        self.assertNotIn("delivery_risk", self.current())

    def test_autosave_commit_uses_canonical_open_snapshot_and_no_duplicate_alias_logs(self):
        original = self.current()
        origin = {key: original[key] for key in ("attention_action", "attention_note")}
        values = {"attention_action": "follow_up", "attention_note": "Alex provides access"}
        main.patch_task("task", main.TaskPatch(**values))
        self.assertEqual(self.current()["action_log"], [])
        main.patch_task("task", main.TaskPatch(**values, record_log=True, log_origin=origin))
        rows = self.current()["action_log"]
        self.assertEqual({row["field_name"] for row in rows}, set(values))
        self.assertEqual(len(rows), 2)
        self.assertEqual(self.current()["status"], original["status"])
        main.patch_task("task", main.TaskPatch(**values, record_log=True, log_origin=values))
        self.assertEqual(self.current()["action_log"], rows)

    def test_invalid_actions_risk_and_notes_write_nothing(self):
        self.current()  # Establish migrated state before asserting transaction atomicity.
        before = main.DATA_PATH.read_bytes()
        for values in ({"attention_action": "unknown"}, {"attention_action": "resolve"}, {"log_origin": {"attention_action": []}}, {"delivery_risk": "true"}, {"delivery_risk": None}, {"attention_note": None}, {"attention_note": "x" * 501}):
            response = self.client.patch("/api/tasks/task", json=values)
            self.assertEqual(response.status_code, 422, values)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_failed_publish_preserves_original_data_and_retry(self):
        original = self.current()
        before = main.DATA_PATH.read_bytes()
        with patch.object(main, "save_unlocked", side_effect=OSError("Disk full")):
            with self.assertRaises(OSError):
                main.patch_task("task", main.TaskPatch(attention_action="solve", attention_note="Investigate", record_log=True))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(self.current(), original)
        main.patch_task("task", main.TaskPatch(attention_action="solve", attention_note="Investigate", record_log=True))
        self.assertEqual(self.current()["attention_action"], "solve")
