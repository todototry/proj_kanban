"""Workflow and Today-reference regressions, always against isolated JSON files."""

import copy
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

import main


def answers(status):
    result = {key: "A short answer" for key in main.CHECK_FIELDS.get(status, ())}
    if "class" in result:
        result["class"] = "decided"
    if "check" in result:
        result["check"] = "yes"
    if "when" in result:
        result["when"] = "2026-12-11"
    return result


def task(task_id="t1", status="doing", parent_id=None):
    return {
        "id": task_id, "title": task_id, "status": status, "parent_id": parent_id,
        "stress_type": "normal", "stress_score": 5, "priority": 2,
        "progress": 100 if status in ("done", "archived") else 0,
        "checks": {}, "action_log": [], "sort_order": 0,
        "created_at": "2026-12-11T09:00:00+08:00",
        "updated_at": "2026-12-11T09:00:00+08:00",
    }


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original_path = main.DATA_PATH
        self.original_backup_dir = main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.document = {
            "settings": copy.deepcopy(main.DEFAULT_SETTINGS),
            "projects": [{"id": "p1", "name": "Test", "tasks": [task()],
                          "plate": {"closed": False, "entries": [], "reviews": []}}],
        }
        self.write()

    def tearDown(self):
        main.DATA_PATH = self.original_path
        main.BACKUP_DIR = self.original_backup_dir
        self.temp.cleanup()

    def write(self):
        main.DATA_PATH.write_text(json.dumps(self.document), encoding="utf-8")

    def move(self, status, checks=None, task_id="t1", parent_id=""):
        return main.move_task(task_id, status, parent_id=parent_id, index=0,
                              body=main.StageAnswers(checks=checks))

    def active_today(self):
        self.document["projects"][0]["plate"]["entries"] = [
            {"id": "e1", "task_id": "t1", "active": True, "at": "2026-12-11 09:00"}
        ]
        self.write()

    def test_doing_can_deliver_without_being_blocked(self):
        result = self.move("done", answers("done"))
        moved = result["projects"][0]["tasks"][0]
        self.assertEqual(moved["status"], "done")
        self.assertNotIn("stuck", moved["checks"])
        self.assertEqual(moved["checks"], answers("done"))
        self.assertTrue(any(row["field_name"] == "status" for row in moved["action_log"]))

    def test_input_can_branch_to_blocked(self):
        self.document["projects"][0]["tasks"] = [task(status="todo")]
        self.write()
        result = self.move("blocked", answers("blocked"))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "blocked")

    def test_blocked_can_resume_without_new_questions(self):
        for destination in ("todo", "doing"):
            with self.subTest(destination=destination):
                self.document["projects"][0]["tasks"] = [task(status="blocked")]
                self.write()
                result = self.move(destination)
                self.assertEqual(result["projects"][0]["tasks"][0]["status"], destination)

    def test_backlog_requires_own_and_input_answers(self):
        self.document["projects"][0]["tasks"] = [task(status="backlog")]
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("todo", answers("todo"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = self.move("todo", {**answers("backlog"), **answers("todo")})
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "todo")

    def test_invalid_move_does_not_save_answers(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("archived", answers("done"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_missing_delivery_checks_leave_task_unchanged(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("done", {"check": "yes"})
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_optional_questions_do_not_allow_stage_skipping(self):
        self.document["settings"]["gate_mode"] = "hover"
        self.write()
        result = self.move("done")
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "done")
        self.document["projects"][0]["tasks"] = [task(status="todo")]
        self.write()
        with self.assertRaises(HTTPException):
            self.move("done")

    def test_archive_moves_children_and_ends_today_reference(self):
        self.document["projects"][0]["tasks"] = [task(status="done"), task("child", "done", "t1")]
        self.active_today()
        result = self.move("archived")
        project = result["projects"][0]
        self.assertEqual([item["status"] for item in project["tasks"]], ["archived", "archived"])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertIn("left_at", project["plate"]["entries"][0])

    def test_archived_tasks_can_reorder_without_rearchiving(self):
        self.document["projects"][0]["tasks"] = [task(status="archived")]
        self.write()
        self.assertEqual(self.move("archived")["projects"][0]["tasks"][0]["status"], "archived")

    def test_nesting_a_planned_root_keeps_today_reference(self):
        self.document["projects"][0]["tasks"].append(task("parent"))
        self.active_today()
        result = self.move("doing", parent_id="parent")
        self.assertEqual(result["projects"][0]["tasks"][0]["parent_id"], "parent")
        self.assertTrue(result["projects"][0]["plate"]["entries"][0]["active"])

    def test_moving_a_child_to_another_column_makes_it_top_level(self):
        self.document["projects"][0]["tasks"] = [task("parent", "todo"), task("t1", "todo", "parent")]
        self.write()
        result = self.move("doing", answers("doing"))
        moved = next(item for item in result["projects"][0]["tasks"] if item["id"] == "t1")
        self.assertIsNone(moved["parent_id"])
        self.assertEqual(moved["status"], "doing")

    def test_parent_with_children_cannot_nest(self):
        self.document["projects"][0]["tasks"] = [task(), task("child", "doing", "t1"), task("other")]
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("doing", parent_id="other")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_self_nesting_is_rejected(self):
        with self.assertRaises(HTTPException):
            self.move("doing", parent_id="t1")

    def test_enter_today_can_atomically_answer_and_move(self):
        result = main.enter_plate("t1", main.PlateIn(
            fit="yes", conflict="no", start="Watch dependencies", new_status="done", checks=answers("done")))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "done")
        self.assertTrue(project["plate"]["entries"][0]["active"])

    def test_enter_and_leave_today_preserve_every_task_field(self):
        for status in ("backlog", "todo", "doing", "blocked", "done"):
            with self.subTest(status=status):
                original = task(status=status)
                original["checks"] = {**answers("todo"), **answers("doing")}
                self.document["projects"][0]["tasks"] = [original]
                self.document["projects"][0]["plate"]["entries"] = []
                self.write()
                result = main.enter_plate("t1", main.PlateIn(fit="yes", conflict="no", start="Watch dependencies"))
                self.assertEqual(result["projects"][0]["tasks"], [original])
                result = main.leave_plate("t1", main.PlateLeave())
                self.assertEqual(result["projects"][0]["tasks"], [original])

    def test_moving_a_planned_task_preserves_the_same_today_entry(self):
        self.active_today()
        result = self.move("done", answers("done"))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "done")
        self.assertEqual(len(project["plate"]["entries"]), 1)
        self.assertEqual(project["plate"]["entries"][0]["id"], "e1")
        self.assertTrue(project["plate"]["entries"][0]["active"])
        self.assertNotIn("left_at", project["plate"]["entries"][0])

    def test_invalid_combined_today_move_writes_neither_status_nor_entry(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(fit="yes", conflict="no", start="Risk", new_status="done", checks={"check": "yes"}))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_leave_today_can_atomically_answer_and_move(self):
        self.active_today()
        result = main.leave_plate("t1", main.PlateLeave(new_status="done", checks=answers("done")))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "done")
        self.assertFalse(project["plate"]["entries"][0]["active"])

    def test_invalid_today_check_preserves_status_and_answers(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(
                fit="no", conflict="no", start="Risk", new_status="done", checks=answers("done")))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_child_can_enter_and_leave_today_without_detaching(self):
        self.document["projects"][0]["tasks"] = [task("parent"), task("t1", "doing", "parent")]
        self.write()
        result = main.enter_plate("t1", main.PlateIn(fit="yes", conflict="no", start="Risk"))
        self.assertEqual(result["projects"][0]["tasks"][1]["parent_id"], "parent")
        self.assertTrue(result["projects"][0]["plate"]["entries"][0]["active"])
        result = main.leave_plate("t1", main.PlateLeave())
        self.assertEqual(result["projects"][0]["tasks"][1]["parent_id"], "parent")
        self.assertFalse(result["projects"][0]["plate"]["entries"][0]["active"])

    def test_child_cannot_change_parent_status_through_today(self):
        self.document["projects"][0]["tasks"] = [task("parent"), task("t1", "doing", "parent")]
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(fit="yes", conflict="no", start="Risk", new_status="done", checks=answers("done")))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_related_today_entries_require_explicit_atomic_replacement(self):
        self.document["projects"][0]["tasks"] = [task("t1"), task("child", "doing", "t1"), task("sibling", "doing", "t1")]
        self.active_today()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("child", main.PlateIn(fit="yes", conflict="no", start="Risk"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.enter_plate("child", main.PlateIn(fit="yes", conflict="no", start="Risk", replace_related=True))
        self.assertEqual([entry["task_id"] for entry in result["projects"][0]["plate"]["entries"] if entry["active"]], ["child"])
        main.enter_plate("sibling", main.PlateIn(fit="yes", conflict="no", start="Risk"))
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(fit="no", conflict="no", start="Risk", replace_related=True))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.enter_plate("t1", main.PlateIn(fit="yes", conflict="no", start="Risk", replace_related=True))
        self.assertEqual([entry["task_id"] for entry in result["projects"][0]["plate"]["entries"] if entry["active"]], ["t1"])
        self.assertEqual([item["parent_id"] for item in result["projects"][0]["tasks"]], [None, "t1", "t1"])

    def test_progress_migration_preserves_priority_and_is_idempotent(self):
        for status in ("doing", "done", "archived"):
            item = task(status=status)
            item.pop("progress")
            self.assertTrue(main.migrate_task(item))
            self.assertEqual(item["progress"], 100 if status in ("done", "archived") else 0)
            self.assertEqual(item["priority"], 2)
            self.assertFalse(main.migrate_task(item))

    def test_progress_is_saved_logged_and_does_not_skip_checks(self):
        result = main.patch_task("t1", main.TaskPatch(progress=100, priority=0, record_log=True))
        item = result["projects"][0]["tasks"][0]
        self.assertEqual(item["status"], "doing")
        self.assertEqual(item["progress"], 100)
        self.assertEqual(item["priority"], 0)
        self.assertTrue(any(row["field_name"] == "progress" for row in item["action_log"]))
        result = main.patch_task("t1", main.TaskPatch(progress=40))
        result = self.move("done", answers("done"))
        self.assertEqual(result["projects"][0]["tasks"][0]["progress"], 100)

    def test_new_tasks_default_to_medium_and_zero_progress(self):
        result = main.create_task(main.TaskIn(project_id="p1", title="New"))
        item = result["projects"][0]["tasks"][-1]
        self.assertEqual((item["priority"], item["progress"]), (2, 0))

    def test_progress_and_priority_validation(self):
        for progress in (-1, 101, None, 2.5):
            with self.subTest(progress=progress), self.assertRaises(ValidationError):
                main.TaskPatch(progress=progress)
        for priority in (-1, 4):
            with self.subTest(priority=priority), self.assertRaises(ValidationError):
                main.TaskPatch(priority=priority)

    def test_reordering_does_not_overwrite_completion(self):
        self.document["projects"][0]["tasks"] = [{**task(status="done"), "progress": 80}]
        self.write()
        result = self.move("done")
        self.assertEqual(result["projects"][0]["tasks"][0]["progress"], 80)

    def test_priority_zero_sorts_before_high(self):
        items = [{**task("high"), "priority": 1}, {**task("urgent"), "priority": 0}]
        for item in items:
            item.pop("sort_order")
        self.assertEqual([item["id"] for item in main.ordered_siblings(items, "doing", None)], ["urgent", "high"])

    def test_deleting_a_parent_deletes_children_and_ends_today_history(self):
        self.document["projects"][0]["tasks"].append(task("child", "doing", "t1"))
        self.active_today()
        result = main.delete_task("t1")
        project = result["projects"][0]
        self.assertEqual(project["tasks"], [])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertIn("left_at", project["plate"]["entries"][0])

    def test_patch_validates_new_checks_with_status_atomically(self):
        result = main.patch_task("t1", main.TaskPatch(status="done", checks=answers("done"), record_log=True))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "done")

    def test_finish_today_records_review_without_completing_tasks(self):
        self.active_today()
        result = main.close_plate("p1", main.PlateClose(agree="Progress", open="Access", watch="Tomorrow"))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "doing")
        self.assertTrue(project["plate"]["closed"])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertEqual(project["plate"]["reviews"][0]["agree"], "Progress")

    def test_workflow_metadata_is_the_authoritative_transition_graph(self):
        rules = main.get_workflow()
        self.assertIn("done", rules["transitions"]["doing"])
        self.assertNotIn("done", rules["transitions"]["todo"])
        self.assertEqual(rules["check_fields"], main.CHECK_FIELDS)
        self.assertEqual(tuple(rules["normal_flow"]), main.NORMAL_FLOW)

    def test_native_modules_are_served_from_static_mount(self):
        self.assertTrue(any(route.path == "/static" for route in main.app.routes))
        self.assertIn(b'/static/js/app.mjs', main.index().body)
        self.assertTrue((main.ROOT / "static" / "board.css").exists())


if __name__ == "__main__":
    unittest.main()
