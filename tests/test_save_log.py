"""Autosave writes the task. The action log waits for an explicit commit."""

import json
import tempfile
import unittest
from pathlib import Path

import main


def task_of(document: dict, task_id: str = "t1") -> dict:
    for project in document["projects"]:
        for task in project["tasks"]:
            if task["id"] == task_id:
                return task
    raise AssertionError(task_id)


class SaveLogTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "data.json"
        self.path.write_text(
            json.dumps(
                {
                    "projects": [
                        {
                            "id": "p1",
                            "name": "T",
                            "tasks": [
                                {
                                    "id": "t1",
                                    "title": "Old",
                                    "description": "",
                                    "status": "in_progress",
                                    "stress_type": "normal",
                                    "stress_score": 5,
                                    "priority": 2,
                                    "checks": {"ship": "keep"},
                                    "action_log": [],
                                    "created_at": "2026-12-11T00:00:00+08:00",
                                    "updated_at": "2026-12-11T00:00:00+08:00",
                                }
                            ],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        self.original = main.DATA_PATH
        self.original_backup_dir = main.BACKUP_DIR
        main.DATA_PATH = self.path
        main.BACKUP_DIR = Path(self._tmp.name) / "backups"

    def tearDown(self):
        main.DATA_PATH = self.original
        main.BACKUP_DIR = self.original_backup_dir
        self._tmp.cleanup()

    def patch(self, payload: dict) -> dict:
        return main.patch_task("t1", main.TaskPatch.model_validate(payload))

    def test_silent_patch_updates_without_a_log_row(self):
        document = self.patch({"title": "Mid", "description": "notes", "record_log": False})
        task = task_of(document)
        self.assertEqual(task["title"], "Mid")
        self.assertEqual(task["description"], "notes")
        self.assertEqual(task["action_log"], [])
        self.assertNotIn("record_log", task)
        self.assertNotIn("log_origin", task)

    def test_commit_logs_one_row_against_the_open_snapshot(self):
        silent = self.patch({"title": "Mid", "record_log": False})
        self.assertEqual(task_of(silent)["action_log"], [])

        committed = self.patch(
            {
                "title": "Final",
                "description": "delivering",
                "checks": {"ship": "sent"},
                "record_log": True,
                "log_origin": {
                    "title": "Old",
                    "description": "",
                    "checks": {"ship": "keep"},
                },
            }
        )
        task = task_of(committed)
        self.assertEqual(task["title"], "Final")
        rows = {(row["field_name"], row["origin_state"], row["new_state"]) for row in task["action_log"]}
        self.assertEqual(
            rows,
            {("title", "Old", "Final"), ("description", "", "delivering"), ("ship", "keep", "sent")},
        )
        self.assertNotIn("log_origin", task)

    def test_field_save_logs_against_the_stored_value(self):
        document = self.patch({"checks": {"ship": "sent"}, "record_log": True})
        task = task_of(document)
        self.assertEqual(
            [(row["field_name"], row["origin_state"], row["new_state"]) for row in task["action_log"]],
            [("ship", "keep", "sent")],
        )


if __name__ == "__main__":
    unittest.main()
