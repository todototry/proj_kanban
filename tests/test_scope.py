"""Scope confirmation is independent of log commits and subtask execution."""
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException

import main


class ScopeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.original = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.tmp.name) / "data.json"
        main.BACKUP_DIR = Path(self.tmp.name) / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [{"id": "p", "name": "Test", "tasks": []}]}))
        self.task_id = self.create("Parent", checks={"scope": "Original"})["id"]

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.original
        self.tmp.cleanup()

    def task(self):
        return next(task for task in json.loads(main.DATA_PATH.read_text())["projects"][0]["tasks"] if task["id"] == self.task_id)

    def create(self, title, **fields):
        return main.create_task(main.TaskIn(project_id="p", title=title, status="todo", **fields))["projects"][0]["tasks"][-1]

    def scope(self, value, **fields):
        main.patch_task(self.task_id, main.TaskPatch(checks={"scope": value}, **fields))
        return self.task()

    def operation(self, operation, **fields):
        task = self.task()
        body = {"operation": operation, "pending_id": task["scope_pending"]["id"], "expected_scope": task["checks"]["scope"], **fields}
        main.add_scope_shift(self.task_id, main.ScopeIn(**body))
        return self.task()

    def test_first_fill_and_new_task_initial_snapshot(self):
        self.assertEqual(self.task()["scope_initial"], "Original")
        self.task_id = self.create("Empty")["id"]
        task = self.scope("First")
        self.assertEqual(task["scope_initial"], "First")
        self.assertNotIn("scope_pending", task)

    def test_autosave_coalesces_and_return_to_reference_clears(self):
        original_log = self.task()["action_log"]
        self.scope("Mid")
        task = self.scope("Final", record_log=False)
        self.assertEqual(task["scope_pending"]["before"], "Original")
        self.assertEqual(task["scope_pending"]["after"], "Final")
        self.assertEqual(task["scope_shifts"], [])
        self.assertEqual(task["action_log"], original_log)
        self.assertNotIn("scope_pending", self.scope("Original"))

    def test_incomplete_draft_survives_without_confirmation(self):
        self.scope("New")
        task = self.operation("draft", change="Need more output")
        self.assertEqual(task["scope_pending"]["change"], "Need more output")
        self.assertEqual(task["scope_pending"]["kind"], "actual")
        self.assertEqual(task["scope_shifts"], [])
        with self.assertRaises(HTTPException) as failure:
            self.operation("confirm", change="Need more output")
        self.assertEqual(failure.exception.status_code, 400)
        self.assertIn("scope_pending", self.task())

    def test_confirmation_requires_current_nonempty_scope(self):
        self.scope("")
        with self.assertRaises(HTTPException):
            self.operation("confirm", change="Cancel work", resolution="Agreed")

    def test_confirmation_and_children_are_independent(self):
        child = self.create("Follow up", parent_id=self.task_id)
        task = self.scope("New")
        task = self.operation("confirm", change="Expanded", resolution="No impact; no further coordination needed")
        self.assertNotIn("scope_pending", task)
        self.assertEqual(task["scope_initial"], "Original")
        self.assertEqual(task["scope_reference"], "New")
        self.assertEqual(len(task["scope_shifts"]), 1)
        self.assertEqual(task["scope_shifts"][0]["after"], "New")
        self.assertTrue(task["scope_shifts"][0]["confirmed_at"])
        self.assertEqual(child["status"], "todo")
        self.assertNotIn("actions", task)
        self.assertNotIn("subtask_ids", task["scope_shifts"][0])
        self.scope("Another")
        self.operation("confirm", change="Replaced", resolution="Owner agrees")
        self.assertEqual(len(self.task()["scope_shifts"]), 2)

    def test_wording_only_keeps_field_log_without_scope_event(self):
        self.scope("Original clarified", record_log=True)
        task = self.operation("wording")
        self.assertNotIn("scope_pending", task)
        self.assertEqual(task["scope_shifts"], [])
        self.assertEqual(task["scope_reference"], "Original clarified")
        self.assertTrue(any(row["field_name"] == "scope" for row in task["action_log"]))

    def test_stale_confirmation_rejected(self):
        task = self.scope("New")
        pending = task["scope_pending"]
        self.scope("Newer")
        with self.assertRaises(HTTPException) as failure:
            main.add_scope_shift(self.task_id, main.ScopeIn(operation="confirm", pending_id=pending["id"], expected_scope="New", change="Expanded", resolution="Agreed"))
        self.assertEqual(failure.exception.status_code, 409)
        self.assertEqual(self.task()["scope_shifts"], [])

    def test_legacy_initial_unknown_and_old_endpoint_unchanged(self):
        document = json.loads(main.DATA_PATH.read_text())
        task = document["projects"][0]["tasks"][0]
        task.pop("scope_initial"); task.pop("scope_reference")
        task["scope_shifts"] = [{"change": "Old change", "trade": "delay", "confirm": "Owner", "at": "2026-01-01"}]
        main.DATA_PATH.write_text(json.dumps(document))
        self.assertIsNone(self.scope("New")["scope_initial"])
        main.add_scope_shift(self.task_id, main.ScopeIn(change="Legacy", trade="cut scope", confirm="Owner"))
        self.assertEqual(self.task()["scope_shifts"][0]["trade"], "cut scope")
        self.assertEqual(self.task()["scope_shifts"][1]["change"], "Old change")

    def test_move_answers_track_scope_without_changing_gate_rules(self):
        document = json.loads(main.DATA_PATH.read_text())
        task = document["projects"][0]["tasks"][0]
        main.apply_stage_answers(task, {"scope": "New"})
        self.assertEqual(task["scope_pending"]["after"], "New")
        self.assertEqual(task["checks"]["scope"], "New")

    def test_repeated_scope_value_does_not_accept_an_old_decision(self):
        pending = self.scope("New")["scope_pending"]
        self.scope("Other")
        self.scope("New")
        with self.assertRaises(HTTPException) as failure:
            main.add_scope_shift(self.task_id, main.ScopeIn(operation="confirm", pending_id=pending["id"], expected_scope="New", change="Expanded", resolution="Agreed"))
        self.assertEqual(failure.exception.status_code, 409)


if __name__ == "__main__":
    unittest.main()
