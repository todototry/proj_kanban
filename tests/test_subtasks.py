"""Independent task stages must never mutate family members implicitly."""

import copy
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException

import main


def task(id, status="in_progress", parent=None, progress=30):
    checks = {key: "Reviewed" for keys in main.CHECK_FIELDS.values() for key in keys}
    checks.update({"class": "decided", "when": main.today_iso()})
    return {"id": id, "title": id, "parent_id": parent, "status": status,
            "progress": progress, "stress_score": 5, "stress_type": "normal",
            "checks": checks, "action_log": [], "sort_order": 0,
            "started_at": "2026-12-01", "deadline": "2026-12-20",
            "updated_at": "2026-12-01T09:00:00+08:00"}


class SubtaskTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.data = {"settings": dict(main.DEFAULT_SETTINGS), "projects": [
            {"id": "project", "name": "Test", "tasks": [task("parent"), task("child", parent="parent"), task("sibling", parent="parent")]}]}
        self.write()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.original
        self.temp.cleanup()

    def write(self):
        main.DATA_PATH.write_text(json.dumps(self.data))

    def tasks(self):
        return {item["id"]: item for item in main.read_state()["projects"][0]["tasks"]}

    def move(self, id, status, parent=None):
        return main.move_task(id, status, parent_id=parent, index=None, body=main.StageAnswers())

    def test_child_delivery_only_changes_child_and_preserves_history(self):
        before = copy.deepcopy(self.tasks())
        self.move("child", "delivering")
        after = self.tasks()
        self.assertEqual(after["parent"], before["parent"])
        self.assertEqual(after["sibling"], before["sibling"])
        self.assertEqual((after["child"]["status"], after["child"]["progress"], after["child"]["parent_id"]), ("delivering", 100, "parent"))
        self.assertTrue(any(row["field_name"] == "status" for row in after["child"]["action_log"]))
        self.assertFalse(any(row["field_name"] == "parent_id" for row in after["child"]["action_log"]))

    def test_parent_moves_do_not_change_any_children(self):
        for destination in ("blocked", "defining", "delivering"):
            with self.subTest(destination=destination):
                self.write()
                before = copy.deepcopy(self.tasks())
                self.move("parent", destination)
                after = self.tasks()
                self.assertEqual(after["child"], before["child"])
                self.assertEqual(after["sibling"], before["sibling"])

    def test_patch_child_and_parent_have_no_cascade(self):
        before = copy.deepcopy(self.tasks())
        main.patch_task("child", main.TaskPatch(status="delivering", record_log=True))
        after = self.tasks()
        self.assertEqual(after["parent"], before["parent"])
        self.assertEqual(after["sibling"], before["sibling"])
        self.assertEqual(after["child"]["parent_id"], "parent")
        before = copy.deepcopy(after)
        main.patch_task("parent", main.TaskPatch(status="blocked", record_log=True))
        self.assertEqual(self.tasks()["child"], before["child"])
        self.assertEqual(self.tasks()["sibling"], before["sibling"])

    def test_reopening_child_does_not_reopen_delivered_parent(self):
        for item in self.data["projects"][0]["tasks"]:
            item.update(status="delivering", progress=100)
        self.write()
        before = copy.deepcopy(self.tasks())
        self.move("child", "in_progress")
        self.assertEqual(self.tasks()["parent"], before["parent"])
        self.assertEqual(self.tasks()["child"]["parent_id"], "parent")

    def test_all_children_delivered_does_not_complete_parent(self):
        self.move("child", "delivering")
        self.move("sibling", "delivering")
        self.assertEqual(self.tasks()["parent"]["status"], "in_progress")
        self.assertEqual(self.tasks()["parent"]["progress"], 30)

    def test_only_explicit_empty_parent_makes_task_top_level(self):
        self.move("child", "blocked")
        self.assertEqual(self.tasks()["child"]["parent_id"], "parent")
        self.move("child", "blocked", parent="")
        self.assertIsNone(self.tasks()["child"]["parent_id"])

    def test_nesting_across_statuses_keeps_both_statuses(self):
        self.data["projects"][0]["tasks"].append(task("root", status="blocked"))
        self.write()
        self.move("root", "blocked", parent="parent")
        self.assertEqual(self.tasks()["root"]["parent_id"], "parent")
        self.assertEqual(self.tasks()["root"]["status"], "blocked")
        self.assertEqual(self.tasks()["parent"]["status"], "in_progress")

    def test_parent_archive_does_not_end_child_today_allocation(self):
        self.data["projects"][0]["tasks"][0]["status"] = "delivering"
        self.write()
        main.enter_plate("child", main.PlateIn(bandwidth=1))
        result = self.move("parent", "archived")
        project = result["projects"][0]
        self.assertTrue(project["plate"]["entries"][0]["active"])
        self.assertEqual(project["tasks"][1]["status"], "in_progress")

    def test_archiving_child_keeps_parent_and_sibling_and_requires_checks(self):
        self.move("child", "delivering")
        before = copy.deepcopy(self.tasks())
        self.move("child", "archived")
        self.assertEqual(self.tasks()["parent"], before["parent"])
        self.assertEqual(self.tasks()["child"]["parent_id"], "parent")
        main.patch_task("sibling", main.TaskPatch(status="delivering", checks={"verify": "", "fit": "", "next": ""}))
        before_bytes = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("sibling", "archived")
        self.assertEqual(main.DATA_PATH.read_bytes(), before_bytes)

    def test_invalid_child_move_is_atomic_and_keeps_family(self):
        self.tasks()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("child", "archived")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_new_child_can_explicitly_choose_its_own_status(self):
        result = main.create_task(main.TaskIn(project_id="project", title="Child", parent_id="parent", status="blocked"))
        child = result["projects"][0]["tasks"][-1]
        self.assertEqual((child["status"], child["progress"]), ("blocked", 0))


if __name__ == "__main__":
    unittest.main()
