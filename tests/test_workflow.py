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
    if status in ("blocked", "delivering"):
        result.update(find="No new findings", risk="No known risks")
    return result


def task(task_id="t1", status="in_progress", parent_id=None):
    return {
        "id": task_id, "title": task_id, "status": status, "parent_id": parent_id,
        "stress_type": "normal", "stress_score": 5, "priority": 2,
        "attention_action": "none", "attention_note": "", "block_reason": "",
        "progress": 100 if status in ("delivering", "archived") else 0,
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

    def move(self, status, checks=None, task_id="t1", parent_id=None):
        return main.move_task(task_id, status, parent_id=parent_id, index=0,
                              body=main.StageAnswers(checks=checks))

    def active_today(self):
        self.document["projects"][0]["plate"]["entries"] = [
            {"id": "e1", "task_id": "t1", "active": True, "at": "2026-12-11 09:00"}
        ]
        self.write()

    def test_doing_can_deliver_without_being_blocked(self):
        result = self.move("delivering", answers("delivering"))
        moved = result["projects"][0]["tasks"][0]
        self.assertEqual(moved["status"], "delivering")
        self.assertNotIn("stuck", moved["checks"])
        self.assertEqual(moved["checks"], answers("delivering"))
        self.assertTrue(any(row["field_name"] == "status" for row in moved["action_log"]))

    def test_creation_persists_initial_checks_and_history(self):
        result = main.create_task(main.TaskIn(project_id="p1", title="Shaped idea", checks={"pain": "  Manual work  ", "value": "Save time"}))
        created = result["projects"][0]["tasks"][-1]
        self.assertEqual(created["checks"], {"pain": "Manual work", "value": "Save time"})
        self.assertEqual(created["status"], "backlog")
        self.assertTrue(any(row["field_name"] == "pain" for row in created["action_log"]))
        quick = main.create_task(main.TaskIn(project_id="p1", title="Quick idea"))["projects"][0]["tasks"][-1]
        self.assertEqual(quick["checks"], {})

    def test_approach_is_required_on_forward_entry_to_doing(self):
        self.assertEqual(main.REQUIRED_CHECKS["in_progress"], ("ship", "approach"))
        self.assertIn("approach", main.CHECK_FIELDS["in_progress"])
        self.assertNotIn("approach", main.CHECK_FIELDS["defining"])
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.document["projects"][0]["tasks"][0]["checks"] = answers("defining")
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException) as caught:
            self.move("in_progress", {"ship": "A working prototype", "approach": "  "})
        self.assertIn("Approach", caught.exception.detail)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        moved = self.move("in_progress", {"ship": "A working prototype", "approach": "  Validate a small prototype first  "})["projects"][0]["tasks"][0]
        self.assertEqual(moved["checks"]["approach"], "Validate a small prototype first")

    def test_ship_is_required_even_when_approach_is_filled(self):
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.document["projects"][0]["tasks"][0]["checks"] = answers("defining")
        self.write()
        before = main.DATA_PATH.read_bytes()
        for ship in (None, "", "  "):
            with self.subTest(ship=ship):
                checks = {"approach": "Validate a small prototype first"}
                if ship is not None:
                    checks["ship"] = ship
                with self.assertRaises(HTTPException) as caught:
                    self.move("in_progress", checks)
                self.assertIn("Ship", caught.exception.detail)
                self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_approach_draft_saves_with_history_without_agreement_changes(self):
        updated = main.patch_task("t1", main.TaskPatch(checks={"approach": "Try a small prototype"}, record_log=True))["projects"][0]["tasks"][0]
        self.assertEqual(updated["checks"]["approach"], "Try a small prototype")
        self.assertTrue(any(row["field_name"] == "approach" for row in updated["action_log"]))
        self.assertNotIn("agreement_pending", updated)

    def test_creation_validates_initial_checks(self):
        for checks in ({"unknown": "no"}, {"pain": "x" * 4001}, {"class": "invalid"}):
            with self.subTest(checks=list(checks)):
                with self.assertRaises(ValidationError):
                    main.TaskIn(project_id="p1", title="Idea", checks=checks)

    def test_at_risk_attention_survives_creation_updates_and_reload(self):
        created = main.create_task(main.TaskIn(project_id="p1", title="Risky task", stress_type="at-risk"))["projects"][0]["tasks"][-1]
        self.assertEqual(created["stress_type"], "at-risk")
        self.assertEqual(created["status"], "backlog")
        result = main.patch_task("t1", main.TaskPatch(stress_type="at-risk"))
        updated = next(item for item in result["projects"][0]["tasks"] if item["id"] == "t1")
        self.assertEqual(updated["stress_type"], "at-risk")
        self.assertEqual(updated["status"], "in_progress")
        reloaded = main.read_state()["projects"][0]["tasks"]
        self.assertTrue(all(item["stress_type"] == "at-risk" for item in reloaded))
        self.assertEqual(main.TaskPatch(log_origin={"stress_type": "at-risk"}).log_origin["attention_action"], "at_risk")

    def test_unclear_attention_survives_creation_updates_and_reload(self):
        created = main.create_task(main.TaskIn(project_id="p1", title="Clarify requirements", stress_type="unclear"))["projects"][0]["tasks"][-1]
        self.assertEqual(created["stress_type"], "unclear")
        result = main.patch_task("t1", main.TaskPatch(stress_type="unclear"))
        updated = next(item for item in result["projects"][0]["tasks"] if item["id"] == "t1")
        self.assertEqual(updated["stress_type"], "unclear")
        self.assertEqual(updated["status"], "in_progress")
        self.assertTrue(all(item["stress_type"] == "unclear" for item in main.read_state()["projects"][0]["tasks"]))
        self.assertEqual(main.TaskPatch(log_origin={"stress_type": "unclear"}).log_origin["attention_action"], "clarify")

    def test_subtasks_inherit_parent_status_at_creation_with_independent_progress(self):
        for status in ("defining", "in_progress", "blocked", "delivering"):
            with self.subTest(status=status):
                self.document["projects"][0]["tasks"] = [task(status=status)]
                self.write()
                result = main.create_task(main.TaskIn(project_id="p1", title="Child", parent_id="t1"))
                child = result["projects"][0]["tasks"][-1]
                self.assertEqual(child["status"], status)
                self.assertEqual(child["parent_id"], "t1")
                self.assertEqual(child["progress"], 100 if status == "delivering" else 0)

    def test_subtasks_reject_backlog_archived_and_nested_parents(self):
        for parent in (task(status="backlog"), task(status="archived"), task(parent_id="root")):
            with self.subTest(parent=parent):
                self.document["projects"][0]["tasks"] = [parent]
                self.write()
                with self.assertRaises(HTTPException):
                    main.create_task(main.TaskIn(project_id="p1", title="Child", parent_id="t1"))

    def test_input_can_branch_to_blocked(self):
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.document["projects"][0]["tasks"][0]["checks"] = answers("defining")
        self.write()
        result = self.move("blocked", answers("blocked"))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "blocked")

    def test_blocked_can_resume_without_new_questions(self):
        for destination in ("backlog", "defining", "in_progress"):
            with self.subTest(destination=destination):
                self.document["projects"][0]["tasks"] = [task(status="blocked")]
                self.write()
                result = self.move(destination)
                self.assertEqual(result["projects"][0]["tasks"][0]["status"], destination)

    def test_non_backlog_statuses_can_enter_blocked_and_preserve_checks_and_source_history(self):
        for status in (status for status in main.FLOW if status != "backlog"):
            with self.subTest(status=status):
                original = task(status=status)
                original["checks"] = {**answers("backlog"), **answers("defining"), **answers("in_progress")}
                self.document["projects"][0]["tasks"] = [original]
                self.write()
                moved = self.move("blocked", answers("blocked"))["projects"][0]["tasks"][0]
                self.assertEqual(moved["status"], "blocked")
                self.assertEqual(moved["checks"]["scope"], original["checks"]["scope"])
                if status != "blocked":
                    row = next(row for row in moved["action_log"] if row["field_name"] == "status")
                    self.assertEqual((row["origin_state"], row["new_state"]), (status, "blocked"))

    def test_backlog_cannot_enter_blocked_and_explains_undefined_goal(self):
        for mode in ("required", "hover"):
            with self.subTest(mode=mode):
                self.document["settings"]["gate_mode"] = mode
                self.document["projects"][0]["tasks"] = [task(status="backlog")]
                self.write()
                before = main.DATA_PATH.read_bytes()
                with self.assertRaises(HTTPException) as caught:
                    self.move("blocked", {**answers("backlog"), **answers("defining"), **answers("blocked")})
                self.assertEqual(caught.exception.status_code, 400)
                self.assertIn("Work agreement is not defined", caught.exception.detail)
                self.assertIn("task goal is not clear", caught.exception.detail)
                self.assertIn("Defining", caught.exception.detail)
                self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_backlog_requires_own_and_input_answers(self):
        self.document["projects"][0]["tasks"] = [task(status="backlog")]
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("defining", answers("defining"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = self.move("defining", {**answers("backlog"), **answers("defining")})
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "defining")

    def test_invalid_move_does_not_save_answers(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("archived", answers("delivering"))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_missing_delivery_checks_leave_task_unchanged(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("delivering", {"check": "yes"})
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_optional_questions_do_not_allow_stage_skipping(self):
        self.document["settings"]["gate_mode"] = "hover"
        self.write()
        result = self.move("delivering")
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "delivering")
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.write()
        with self.assertRaises(HTTPException):
            self.move("delivering")

    def test_archive_preserves_children_and_ends_only_parent_today_reference(self):
        self.document["projects"][0]["tasks"] = [task(status="delivering"), task("child", "delivering", "t1")]
        self.active_today()
        result = self.move("archived", answers("delivering"))
        project = result["projects"][0]
        self.assertEqual([item["status"] for item in project["tasks"]], ["archived", "delivering"])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertIn("left_at", project["plate"]["entries"][0])

    def test_archived_tasks_can_reorder_without_rearchiving(self):
        self.document["projects"][0]["tasks"] = [task(status="archived")]
        self.write()
        self.assertEqual(self.move("archived")["projects"][0]["tasks"][0]["status"], "archived")

    def test_nesting_a_planned_root_keeps_today_reference(self):
        self.document["projects"][0]["tasks"].append(task("parent"))
        self.active_today()
        result = self.move("in_progress", parent_id="parent")
        self.assertEqual(result["projects"][0]["tasks"][0]["parent_id"], "parent")
        self.assertTrue(result["projects"][0]["plate"]["entries"][0]["active"])

    def test_moving_a_child_to_another_column_keeps_its_parent(self):
        self.document["projects"][0]["tasks"] = [task("parent", "defining"), task("t1", "defining", "parent")]
        self.document["projects"][0]["tasks"][1]["checks"] = answers("defining")
        self.write()
        result = self.move("in_progress", answers("in_progress"))
        moved = next(item for item in result["projects"][0]["tasks"] if item["id"] == "t1")
        self.assertEqual(moved["parent_id"], "parent")
        self.assertEqual(moved["status"], "in_progress")

    def test_parent_with_children_cannot_nest(self):
        self.document["projects"][0]["tasks"] = [task(), task("child", "in_progress", "t1"), task("other")]
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            self.move("in_progress", parent_id="other")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_self_nesting_is_rejected(self):
        with self.assertRaises(HTTPException):
            self.move("in_progress", parent_id="t1")

    def test_enter_today_can_atomically_answer_and_move(self):
        result = main.enter_plate("t1", main.PlateIn(
            bandwidth=1, new_status="delivering", checks=answers("delivering")))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "delivering")
        self.assertTrue(project["plate"]["entries"][0]["active"])

    def test_enter_and_leave_today_preserve_every_task_field(self):
        for status in ("backlog", "defining", "in_progress", "blocked", "delivering"):
            with self.subTest(status=status):
                original = task(status=status)
                original["checks"] = {**answers("defining"), **answers("in_progress")}
                self.document["projects"][0]["tasks"] = [original]
                self.document["projects"][0]["plate"]["entries"] = []
                self.write()
                result = main.enter_plate("t1", main.PlateIn(bandwidth=1))
                self.assertEqual(result["projects"][0]["tasks"], [original])
                result = main.leave_plate("t1", main.PlateLeave())
                self.assertEqual(result["projects"][0]["tasks"], [original])

    def test_moving_a_planned_task_preserves_the_same_today_entry(self):
        self.active_today()
        result = self.move("delivering", answers("delivering"))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "delivering")
        self.assertEqual(len(project["plate"]["entries"]), 1)
        self.assertEqual(project["plate"]["entries"][0]["id"], "e1")
        self.assertTrue(project["plate"]["entries"][0]["active"])
        self.assertNotIn("left_at", project["plate"]["entries"][0])

    def test_invalid_combined_today_move_writes_neither_status_nor_entry(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(bandwidth=1, new_status="delivering", checks={"verify": "Delivered"}))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_leave_today_can_atomically_answer_and_move(self):
        self.active_today()
        result = main.leave_plate("t1", main.PlateLeave(new_status="delivering", checks=answers("delivering")))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "delivering")
        self.assertFalse(project["plate"]["entries"][0]["active"])

    def test_invalid_today_check_preserves_status_and_answers(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(
                bandwidth=7, new_status="delivering", checks=answers("delivering")))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_child_can_enter_and_leave_today_without_detaching(self):
        self.document["projects"][0]["tasks"] = [task("parent"), task("t1", "in_progress", "parent")]
        self.write()
        result = main.enter_plate("t1", main.PlateIn(bandwidth=1))
        self.assertEqual(result["projects"][0]["tasks"][1]["parent_id"], "parent")
        self.assertTrue(result["projects"][0]["plate"]["entries"][0]["active"])
        result = main.leave_plate("t1", main.PlateLeave())
        self.assertEqual(result["projects"][0]["tasks"][1]["parent_id"], "parent")
        self.assertFalse(result["projects"][0]["plate"]["entries"][0]["active"])

    def test_child_today_status_change_leaves_parent_unchanged(self):
        self.document["projects"][0]["tasks"] = [task("parent"), task("t1", "in_progress", "parent")]
        self.write()
        result = main.enter_plate("t1", main.PlateIn(bandwidth=1, new_status="delivering", checks=answers("delivering")))
        parent, child = result["projects"][0]["tasks"]
        self.assertEqual(parent["status"], "in_progress")
        self.assertEqual(child["status"], "delivering")
        self.assertEqual(child["parent_id"], parent["id"])

    def test_related_today_entries_require_explicit_atomic_replacement(self):
        self.document["projects"][0]["tasks"] = [task("t1"), task("child", "in_progress", "t1"), task("sibling", "in_progress", "t1")]
        self.active_today()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("child", main.PlateIn(bandwidth=1))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.enter_plate("child", main.PlateIn(bandwidth=1, replace_related=True))
        self.assertEqual([entry["task_id"] for entry in result["projects"][0]["plate"]["entries"] if entry["active"]], ["child"])
        main.enter_plate("sibling", main.PlateIn(bandwidth=1))
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(bandwidth=7, replace_related=True))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.enter_plate("t1", main.PlateIn(bandwidth=1, replace_related=True))
        self.assertEqual([entry["task_id"] for entry in result["projects"][0]["plate"]["entries"] if entry["active"]], ["t1"])
        self.assertEqual([item["parent_id"] for item in result["projects"][0]["tasks"]], [None, "t1", "t1"])

    def test_progress_migration_preserves_priority_and_is_idempotent(self):
        for status in ("in_progress", "delivering", "archived"):
            item = task(status=status)
            item.pop("progress")
            self.assertTrue(main.migrate_task(item))
            self.assertEqual(item["progress"], 100 if status in ("delivering", "archived") else 0)
            self.assertEqual(item["priority"], 2)
            self.assertFalse(main.migrate_task(item))

    def test_progress_is_saved_logged_and_does_not_skip_checks(self):
        result = main.patch_task("t1", main.TaskPatch(progress=100, priority=0, record_log=True))
        item = result["projects"][0]["tasks"][0]
        self.assertEqual(item["status"], "in_progress")
        self.assertEqual(item["progress"], 100)
        self.assertEqual(item["priority"], 0)
        self.assertTrue(any(row["field_name"] == "progress" for row in item["action_log"]))
        result = main.patch_task("t1", main.TaskPatch(progress=40))
        result = self.move("delivering", answers("delivering"))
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
        self.document["projects"][0]["tasks"] = [{**task(status="delivering"), "progress": 80}]
        self.write()
        result = self.move("delivering")
        self.assertEqual(result["projects"][0]["tasks"][0]["progress"], 80)

    def test_priority_zero_sorts_before_high(self):
        items = [{**task("high"), "priority": 1}, {**task("urgent"), "priority": 0}]
        for item in items:
            item.pop("sort_order")
        self.assertEqual([item["id"] for item in main.ordered_siblings(items, "in_progress", None)], ["urgent", "high"])

    def test_deleting_a_parent_deletes_children_and_ends_today_history(self):
        self.document["projects"][0]["tasks"].append(task("child", "in_progress", "t1"))
        self.active_today()
        result = main.delete_task("t1")
        project = result["projects"][0]
        self.assertEqual(project["tasks"], [])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertIn("left_at", project["plate"]["entries"][0])

    def test_patch_validates_new_checks_with_status_atomically(self):
        result = main.patch_task("t1", main.TaskPatch(status="delivering", checks=answers("delivering"), record_log=True))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "delivering")

    def test_finish_today_records_review_without_completing_tasks(self):
        self.active_today()
        result = main.close_plate("p1", main.PlateClose(agree="Progress", open="Access", watch="Tomorrow"))
        project = result["projects"][0]
        self.assertEqual(project["tasks"][0]["status"], "in_progress")
        self.assertTrue(project["plate"]["closed"])
        self.assertFalse(project["plate"]["entries"][0]["active"])
        self.assertEqual(project["plate"]["reviews"][0]["agree"], "Progress")

    def test_workflow_metadata_is_the_authoritative_transition_graph(self):
        rules = main.get_workflow()
        self.assertIn("delivering", rules["transitions"]["in_progress"])
        self.assertNotIn("delivering", rules["transitions"]["defining"])
        self.assertEqual(rules["check_fields"], main.CHECK_FIELDS)
        self.assertEqual(tuple(rules["normal_flow"]), main.NORMAL_FLOW)

    def test_native_modules_are_served_from_static_mount(self):
        self.assertTrue(any(route.path == "/static" for route in main.app.routes))
        self.assertIn(b'/static/js/app.mjs', main.index().body)
        self.assertTrue((main.ROOT / "static" / "board.css").exists())

    def test_bandwidth_is_required_positive_and_finite(self):
        for fields in ({}, {"bandwidth": None}, {"bandwidth": True}, {"bandwidth": "1.5"}, {"bandwidth": 0}, {"bandwidth": -1}, {"bandwidth": 25}, {"bandwidth": float("nan")}, {"bandwidth": float("inf")}):
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                main.PlateIn(**fields)
        self.assertEqual(main.PlateIn(bandwidth=0.5).bandwidth, 0.5)
        for value in (0, -1, 25, float("nan"), float("inf")):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                main.SettingsIn(daily_bandwidth=value)

    def test_capacity_is_configurable_without_resetting_other_settings(self):
        main.patch_settings(main.SettingsIn(daily_bandwidth=4.5))
        result = main.patch_settings(main.SettingsIn(plate_force=True))
        self.assertEqual(result["settings"]["daily_bandwidth"], 4.5)

    def test_capacity_is_shared_across_projects(self):
        self.document["projects"].append({"id": "p2", "name": "Other", "tasks": [task("other", "delivering")], "plate": {"closed": False, "entries": [{"task_id": "other", "active": True, "bandwidth": 5}], "reviews": []}})
        self.write()
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(bandwidth=1.5))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.enter_plate("t1", main.PlateIn(bandwidth=1))
        self.assertEqual(main.bandwidth_used(result), 6)

    def test_force_needs_permission_and_explicit_consent(self):
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(bandwidth=7, force=True))
        main.patch_settings(main.SettingsIn(plate_force=True))
        with self.assertRaises(HTTPException):
            main.enter_plate("t1", main.PlateIn(bandwidth=7))
        result = main.enter_plate("t1", main.PlateIn(bandwidth=7, force=True))
        self.assertEqual(main.bandwidth_used(result), 7)

    def test_disabled_capacity_still_requires_allocation(self):
        main.patch_settings(main.SettingsIn(plate_check=False))
        with self.assertRaises(ValidationError):
            main.PlateIn(force=True)
        result = main.enter_plate("t1", main.PlateIn(bandwidth=7))
        self.assertEqual(main.bandwidth_used(result), 7)

    def test_edit_bandwidth_preserves_entry_and_task(self):
        result = main.enter_plate("t1", main.PlateIn(bandwidth=1.5))
        entry_id = result["projects"][0]["plate"]["entries"][0]["id"]
        original = copy.deepcopy(result["projects"][0]["tasks"][0])
        result = main.update_bandwidth("t1", main.BandwidthPatch(bandwidth=2.25))
        entry = result["projects"][0]["plate"]["entries"][0]
        self.assertEqual(entry["id"], entry_id)
        self.assertEqual(entry["bandwidth"], 2.25)
        self.assertEqual(entry["bandwidth_log"][0]["origin"], 1.5)
        self.assertEqual(result["projects"][0]["tasks"][0], original)
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException):
            main.update_bandwidth("t1", main.BandwidthPatch(bandwidth=7))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_move_preserves_bandwidth_until_removed(self):
        main.enter_plate("t1", main.PlateIn(bandwidth=2))
        result = self.move("delivering", answers("delivering"))
        self.assertEqual(main.bandwidth_used(result), 2)
        result = main.leave_plate("t1", main.PlateLeave())
        self.assertEqual(main.bandwidth_used(result), 0)
        with self.assertRaises(HTTPException):
            main.update_bandwidth("t1", main.BandwidthPatch(bandwidth=1))

    def test_replacement_releases_related_allocation_before_capacity_check(self):
        self.document["projects"][0]["tasks"].append(task("child", "in_progress", "t1"))
        self.write()
        main.enter_plate("t1", main.PlateIn(bandwidth=6))
        result = main.enter_plate("child", main.PlateIn(bandwidth=6, replace_related=True))
        self.assertEqual(main.bandwidth_used(result), 6)

    def test_finishing_or_archiving_releases_allocations(self):
        main.enter_plate("t1", main.PlateIn(bandwidth=2))
        result = main.close_plate("p1", main.PlateClose())
        self.assertEqual(main.bandwidth_used(result), 0)
        main.open_plate("p1")
        main.enter_plate("t1", main.PlateIn(bandwidth=3))
        self.move("delivering", answers("delivering"))
        result = self.move("archived")
        self.assertEqual(main.bandwidth_used(result), 0)

    def test_migration_preserves_old_answers_and_history(self):
        item = task()
        item["checks"] = {"keep": "Worth it", "finish": "Tests pass", "time": "3h this week", "check": "no", "sent": "Not sent"}
        item["action_log"] = [{"field_name": "keep", "new_state": "Worth it"}]
        old = copy.deepcopy(item)
        self.assertTrue(main.migrate_task(item))
        self.assertEqual(item["checks"]["value"], "Worth it")
        self.assertEqual(item["checks"]["criteria"], "Tests pass")
        self.assertEqual(item["checks"]["verify"], "Ready: no\nDelivery / receipt: Not sent")
        self.assertEqual(item["action_log"], old["action_log"])
        for key, value in old["checks"].items():
            self.assertEqual(item["checks"][key], value)
        self.assertFalse(main.migrate_task(item))
        self.assertNotIn("time", main.CHECK_FIELDS["defining"])

    def test_define_requires_decision_owner_and_definitions_not_time(self):
        self.document["projects"][0]["tasks"] = [task(status="backlog")]
        self.write()
        result = self.move("defining", {"pain": "A problem", "value": "Benefit", "class": "suggestion", "who": "Alex", "scope": "Scope", "deliverable": "A result", "criteria": "A test"})
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "defining")

    def test_find_and_risk_are_optional_on_entry_but_required_on_exit(self):
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.document["projects"][0]["tasks"][0]["checks"] = answers("defining")
        self.write()
        self.move("in_progress", {"ship": "First increment", "approach": "Validate a small prototype first"})
        for destination in ("blocked", "delivering"):
            body = {key: value for key, value in answers(destination).items() if key not in ("find", "risk")}
            before = main.DATA_PATH.read_bytes()
            with self.assertRaises(HTTPException):
                self.move(destination, body)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = self.move("delivering", answers("delivering"))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "delivering")

    def test_defining_missing_owner_blocks_forward_move_but_not_draft_or_return(self):
        self.document["projects"][0]["tasks"] = [task(status="defining")]
        self.write()
        draft = {**answers("defining"), "who": "   "}
        main.patch_task("t1", main.TaskPatch(checks=draft))
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException) as failure:
            self.move("in_progress", answers("in_progress"))
        self.assertIn("Who", failure.exception.detail)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(self.move("backlog")["projects"][0]["tasks"][0]["status"], "backlog")

    def test_blocked_requires_dependency_and_real_followup_date(self):
        for key, value in (("wait", "  "), ("when", "2026-02-30")):
            with self.subTest(key=key):
                checks = {**answers("blocked"), key: value}
                item = task()
                item["checks"] = checks
                with self.assertRaises(HTTPException):
                    main.ensure_stage(item, "blocked")
        result = self.move("blocked", answers("blocked"))
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "blocked")

    def test_invalid_stored_decision_cannot_pass_defining_gate(self):
        item = task(status="defining")
        item["checks"] = {**answers("defining"), **answers("in_progress"), "class": "unknown"}
        with self.assertRaises(HTTPException) as failure:
            main.ensure_stage(item, "in_progress")
        self.assertIn("Decide", failure.exception.detail)
        main.ensure_stage(item, "in_progress", enforce=False)

    def test_archive_needs_all_three_answers_and_accepts_honest_outcome(self):
        self.document["projects"][0]["tasks"] = [task(status="delivering")]
        self.write()
        for missing in ("verify", "fit", "next"):
            body = answers("delivering")
            body.pop(missing)
            with self.assertRaises(HTTPException):
                self.move("archived", body)
        result = self.move("archived", {**answers("delivering"), "fit": "Not solved yet; validate with owner", "next": "Owner to validate tomorrow"})
        self.assertEqual(result["projects"][0]["tasks"][0]["status"], "archived")

    def test_scope_api_and_autosave_remain_unchanged(self):
        result = main.patch_task("t1", main.TaskPatch(checks={"scope": "New scope"}))
        self.assertEqual(result["projects"][0]["tasks"][0]["checks"]["scope"], "New scope")
        self.assertFalse(result["projects"][0]["tasks"][0].get("scope_shifts"))
        result = main.add_scope_shift("t1", main.ScopeIn(change="Changed", trade="delay", confirm="Owner"))
        rows = result["projects"][0]["tasks"][0]["action_log"]
        self.assertEqual(next(row for row in rows if row["field_name"] == "Scope confirmation")["new_state"], "Changed\ndelay\nOwner")

    def test_estimated_effort_logs_against_empty_opening_snapshot(self):
        main.patch_task("t1", main.TaskPatch(estimate_hours=3.5))
        result = main.patch_task("t1", main.TaskPatch(estimate_hours=3.5, record_log=True, log_origin={"estimate_hours": None}))
        rows = result["projects"][0]["tasks"][0]["action_log"]
        self.assertTrue(any(row["field_name"] == "estimate_hours" and row["origin_state"] == "" and row["new_state"] == "3.5" for row in rows))


if __name__ == "__main__":
    unittest.main()
