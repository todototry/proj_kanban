"""Saved links schedule atomically; workflow and Today stay untouched."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import main
from test_milestones import IsolatedASGIClient


class DependencyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [
            {"id": "p", "name": "Plan", "tasks": [
                {"id": "a", "title": "A", "status": "in_progress", "started_at": "2026-12-01", "deadline": "2026-12-03"},
                {"id": "b", "title": "B", "status": "defining"},
                {"id": "c", "title": "C", "status": "defining", "parent_id": "b"},
            ]}, {"id": "q", "name": "Other", "tasks": [{"id": "x", "title": "X", "status": "backlog"}]}
        ]}))
        main.read_state()
        self.client = IsolatedASGIClient()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def put(self, task, ids):
        return self.client.request("PUT", f"/api/tasks/{task}/dependencies", {"predecessor_ids": ids})

    def test_save_remove_and_reload_without_scheduling_or_workflow_changes(self):
        before = copy.deepcopy(main.read_state()["projects"][0])
        self.assertEqual(self.put("b", ["a"]).status_code, 200)
        project = main.read_state()["projects"][0]
        self.assertEqual(project["tasks"][1]["predecessor_ids"], ["a"])
        self.assertEqual(project["tasks"][0], before["tasks"][0])
        for key in ("started_at", "deadline", "status", "parent_id", "progress"):
            self.assertEqual(project["tasks"][1].get(key), before["tasks"][1].get(key))
        self.assertEqual(project["plate"], before["plate"])
        self.assertEqual(self.put("b", []).status_code, 200)
        self.assertEqual(main.read_state()["projects"][0]["tasks"][1]["predecessor_ids"], [])

    def test_unknown_foreign_self_duplicate_and_cycles_reject_atomically(self):
        main.move_task("c", new_status="defining", parent_id="", index=0)
        self.put("b", ["a"])
        self.put("c", ["b"])
        for task, ids in [("a", ["c"]), ("a", ["b"]), ("a", ["a"]), ("a", ["x"]), ("a", ["missing"]), ("c", ["a", "a"])]:
            before = main.DATA_PATH.read_bytes()
            self.assertEqual(self.put(task, ids).status_code, 400)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_deleting_parent_cleans_links_to_it_and_children_without_log_noise(self):
        self.put("a", ["b", "c"])
        history = copy.deepcopy(main.read_state()["projects"][0]["tasks"][0].get("action_log", []))
        self.client.delete("/api/tasks/b")
        task = main.read_state()["projects"][0]["tasks"][0]
        self.assertEqual(task["predecessor_ids"], [])
        self.assertEqual(task.get("action_log", []), history)

    def deletion_fixture(self):
        def mutate(data):
            project = data["projects"][0]
            project["tasks"] = [
                {"id": "parent", "title": "Parent", "status": "defining"},
                {"id": "child", "title": "Child", "status": "defining", "parent_id": "parent",
                 "started_at": "2026-12-01", "deadline": "2026-12-05"},
                {"id": "sibling", "title": "Sibling", "status": "defining", "parent_id": "parent",
                 "started_at": "2026-12-02", "deadline": "2026-12-03"},
                {"id": "other", "title": "Other", "status": "defining",
                 "started_at": "2026-12-01", "deadline": "2026-12-02"},
                {"id": "dependent", "title": "Dependent", "status": "defining",
                 "predecessor_ids": ["child", "other", "parent"],
                 "started_at": "2026-12-06", "deadline": "2026-12-08"},
                {"id": "next", "title": "Next", "status": "defining", "predecessor_ids": ["dependent"],
                 "started_at": "2026-12-09", "deadline": "2026-12-10"},
            ]
            project["milestones"] = [
                {"id": "m1", "title": "Shared", "status": "open", "task_ids": ["parent", "child", "other"], "criteria": "Review manually"},
                {"id": "m2", "title": "Child only", "status": "open", "task_ids": ["child"]},
            ]
            project["plate"] = {"closed": False, "entries": [
                {"task_id": "child", "active": True, "bandwidth": 2},
                {"task_id": "dependent", "active": True, "bandwidth": 1},
            ]}
        main.update_state(mutate)
        return main.read_state()

    def test_deletion_cleans_dependencies_milestones_and_today_together_after_reload(self):
        for deleted in ("child", "parent"):
            with self.subTest(deleted=deleted):
                before = self.deletion_fixture()
                response = self.client.delete(f"/api/tasks/{deleted}")
                self.assertEqual(response.status_code, 200)
                state = main.read_state()
                self.assertEqual(response.json(), state)
                self.assertEqual(json.loads(main.DATA_PATH.read_text()), state)
                self.assertEqual(state["projects"][1], before["projects"][1])
                project = state["projects"][0]
                tasks = {task["id"]: task for task in project["tasks"]}
                gone = {"child"} if deleted == "child" else {"parent", "child", "sibling"}
                self.assertEqual(set(tasks), {task["id"] for task in before["projects"][0]["tasks"]} - gone)
                for task in tasks.values():
                    self.assertTrue(set(task.get("predecessor_ids", [])).issubset(tasks))
                    if task.get("parent_id"):
                        self.assertIn(task["parent_id"], tasks)
                self.assertEqual(tasks["dependent"]["predecessor_ids"], ["other", "parent"] if deleted == "child" else ["other"])
                for task_id in ("dependent", "next", "other"):
                    original = next(task for task in before["projects"][0]["tasks"] if task["id"] == task_id)
                    for key in ("started_at", "deadline", "status", "action_log"):
                        self.assertEqual(tasks[task_id].get(key), original.get(key))
                if deleted == "child":
                    self.assertEqual((tasks["parent"]["started_at"], tasks["parent"]["deadline"]), ("2026-12-02", "2026-12-03"))
                self.assertEqual(project["milestones"][0]["task_ids"], ["parent", "other"] if deleted == "child" else ["other"])
                self.assertEqual(project["milestones"][0]["criteria"], "Review manually")
                self.assertEqual(project["milestones"][1]["task_ids"], [])
                for milestone in project["milestones"]:
                    self.assertEqual(milestone["status"], "open")
                    self.assertTrue(set(milestone["task_ids"]).issubset(tasks))
                    self.assertEqual(milestone["action_log"][0]["field_name"], "task_ids")
                self.assertFalse(project["plate"]["entries"][0]["active"])
                self.assertTrue(project["plate"]["entries"][0]["left_at"])
                self.assertEqual(project["plate"]["entries"][1], before["projects"][0]["plate"]["entries"][1])

    def test_stale_dependency_write_after_deletion_cannot_restore_deleted_reference(self):
        self.deletion_fixture()
        self.assertEqual(self.client.delete("/api/tasks/child").status_code, 200)
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.put("dependent", ["child", "other", "parent"]).status_code, 400)
        response = self.client.request("PUT", "/api/tasks/dependent/dependencies", {
            "predecessor_ids": [], "expected_predecessor_ids": ["child", "other", "parent"],
        })
        self.assertEqual(response.status_code, 409)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_failed_delete_publish_leaves_tasks_and_all_references_unchanged(self):
        original = self.deletion_fixture()
        before = main.DATA_PATH.read_bytes()
        with patch.object(main.os, "replace", side_effect=OSError("Simulated write failure")):
            with self.assertRaises(OSError):
                main.delete_task("parent")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(main.read_state(), original)
        self.assertEqual(list(main.DATA_PATH.parent.glob(".data-*.tmp")), [])

    def test_repeating_same_links_does_not_duplicate_history(self):
        self.put("b", ["a"])
        before = main.DATA_PATH.read_bytes()
        self.put("b", ["a"])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_drag_and_undo_date_guards_reject_stale_snapshots_atomically(self):
        original = {"started_at": "2026-12-01", "deadline": "2026-12-03"}
        proposed = {"started_at": "2026-12-02", "deadline": "2026-12-04"}
        response = self.client.patch("/api/tasks/a", {**proposed, "expected_dates": original})
        self.assertEqual(response.status_code, 200)
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.client.patch("/api/tasks/a", {**original, "expected_dates": original}).status_code, 409)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(self.client.patch("/api/tasks/a", {**original, "expected_dates": proposed}).status_code, 200)

    def test_links_and_cascaded_dates_reload_together_with_history(self):
        self.client.patch("/api/tasks/b", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        self.client.patch("/api/tasks/c", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        main.move_task("c", new_status="defining", parent_id="", index=0)
        self.assertEqual(self.put("b", ["a"]).status_code, 200)
        self.assertEqual(self.put("c", ["b"]).status_code, 200)
        project = main.read_state()["projects"][0]
        b, c = project["tasks"][1:]
        self.assertEqual((b["started_at"], b["deadline"]), ("2026-12-04", "2026-12-05"))
        self.assertEqual((c["started_at"], c["deadline"]), ("2026-12-06", "2026-12-07"))
        self.client.patch("/api/tasks/a", {"deadline": "2026-12-06"})
        project = main.read_state()["projects"][0]
        b, c = project["tasks"][1:]
        self.assertEqual(b["deadline"], "2026-12-08")
        self.assertEqual(c["started_at"], "2026-12-09")
        self.assertEqual(b["predecessor_ids"], ["a"])
        self.assertTrue(any(row["field_name"] == "deadline" for row in b["action_log"]))
        self.assertFalse(any(row["field_name"] in main.DEPENDENCY_LOG_FIELDS for row in b["action_log"]))
        dates = (b["started_at"], b["deadline"])
        self.put("b", [])
        b = main.read_state()["projects"][0]["tasks"][1]
        self.assertEqual((b["started_at"], b["deadline"]), dates)
        self.assertEqual(b["status"], "defining")

    def test_unlinked_date_edits_do_not_move_other_tasks(self):
        self.client.patch("/api/tasks/b", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        before = copy.deepcopy(main.read_state()["projects"][0]["tasks"][1])
        self.client.patch("/api/tasks/a", {"deadline": "2026-12-10"})
        self.assertEqual(main.read_state()["projects"][0]["tasks"][1], before)

    def test_parent_summary_is_not_a_hidden_dependency_and_ancestry_links_reject(self):
        self.client.patch("/api/tasks/c", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        parent = main.read_state()["projects"][0]["tasks"][1]
        self.assertEqual(parent["deadline"], "2026-12-02")
        self.assertFalse(parent.get("predecessor_ids"))
        self.assertTrue(any(row["field_name"] == "Schedule source" for row in parent["action_log"]))
        for task, ids in [("b", ["c"]), ("c", ["b"])]:
            before = main.DATA_PATH.read_bytes()
            self.assertEqual(self.put(task, ids).status_code, 400)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_stale_link_write_cannot_replace_newer_dependency(self):
        self.put("b", ["a"])
        before = main.DATA_PATH.read_bytes()
        response = self.client.request("PUT", "/api/tasks/b/dependencies", {"predecessor_ids": [], "expected_predecessor_ids": []})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_latest_predecessor_wins_and_manual_early_dates_follow_saved_links(self):
        main.move_task("c", new_status="defining", parent_id="", index=0)
        self.client.patch("/api/tasks/b", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        self.client.patch("/api/tasks/c", {"started_at": "2026-12-02", "deadline": "2026-12-08"})
        self.assertEqual(self.put("b", ["a", "c"]).status_code, 200)
        b = main.read_state()["projects"][0]["tasks"][1]
        self.assertEqual((b["started_at"], b["deadline"]), ("2026-12-09", "2026-12-10"))
        self.client.patch("/api/tasks/b", {"started_at": "2026-12-01", "deadline": "2026-12-04"})
        b = main.read_state()["projects"][0]["tasks"][1]
        self.assertEqual((b["started_at"], b["deadline"]), ("2026-12-09", "2026-12-12"))
        self.assertEqual(b["predecessor_ids"], ["a", "c"])

    def test_parent_dependency_moves_children_and_parent_envelope_together(self):
        self.client.patch("/api/tasks/c", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        self.assertEqual(self.put("b", ["a"]).status_code, 200)
        parent, child = main.read_state()["projects"][0]["tasks"][1:]
        for task in (parent, child):
            self.assertEqual((task["started_at"], task["deadline"]), ("2026-12-04", "2026-12-05"))
        self.assertFalse(child.get("predecessor_ids"))
        self.assertEqual(child["parent_id"], "b")

    def test_calendar_overflow_does_not_save_a_link_without_its_schedule(self):
        self.client.patch("/api/tasks/a", {"deadline": "9999-12-31"})
        self.client.patch("/api/tasks/b", {"started_at": "2026-12-01", "deadline": "2026-12-02"})
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.put("b", ["a"]).status_code, 400)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_retrieval_can_depend_on_interpretation_summary_and_latest_other_predecessor(self):
        # Match the reported topology, using only isolated synthetic task data.
        project = main.read_state()["projects"][0]
        project["tasks"] = [
            {"id": "trace", "title": "Trace explorer", "status": "backlog", "deadline": "2026-12-22"},
            {"id": "model", "title": "CPS model interpretation", "status": "defining", "predecessor_ids": ["trace"],
             "started_at": "2026-12-26", "deadline": "2027-01-18"},
            {"id": "child", "title": "Interpretation subtask", "status": "defining", "parent_id": "model", "predecessor_ids": ["trace"],
             "started_at": "2026-12-26", "deadline": "2027-01-18"},
            {"id": "deploy", "title": "New arch deployment", "status": "blocked", "predecessor_ids": ["child"],
             "started_at": "2027-01-23", "deadline": "2027-01-27"},
            {"id": "rsi", "title": "RSI retrieval optimization", "status": "backlog",
             "started_at": "2027-01-10", "deadline": "2027-01-16"},
        ]
        main.DATA_PATH.write_text(json.dumps({"projects": [project]}))
        self.assertEqual(self.put("rsi", ["model"]).status_code, 200)
        rsi = main.read_state()["projects"][0]["tasks"][-1]
        self.assertEqual(rsi["predecessor_ids"], ["model"])
        self.assertEqual((rsi["started_at"], rsi["deadline"]), ("2027-01-19", "2027-01-25"))

        self.assertEqual(self.put("rsi", ["model", "child", "deploy"]).status_code, 200)
        rsi = main.read_state()["projects"][0]["tasks"][-1]
        self.assertEqual(rsi["predecessor_ids"], ["model", "child", "deploy"])
        self.assertEqual((rsi["started_at"], rsi["deadline"]), ("2027-01-28", "2027-02-03"))
        self.assertEqual(rsi["status"], "backlog")
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.put("rsi", ["model", "child", "deploy"]).status_code, 200)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_dependency_operations_keep_other_history_and_never_add_link_logs(self):
        main.update_state(lambda data: data["projects"][0]["tasks"][1].update(action_log=[
            {"field_name": "title", "origin_state": "Old", "new_state": "B", "timestamp": "2026-12-01 10:00"}
        ]))
        before = main.read_state()["projects"][0]["tasks"][1]["action_log"]
        for ids in (["a"], [], ["a"]):
            self.assertEqual(self.put("b", ids).status_code, 200)
            self.assertEqual(main.read_state()["projects"][0]["tasks"][1]["action_log"], before)
        task = {}
        for field in main.DEPENDENCY_LOG_FIELDS:
            main.log_change(task, field, "old", "new")
        self.assertEqual(task, {})

    def test_legacy_link_history_is_cleaned_once_with_backup_and_without_task_changes(self):
        data = main.read_state()
        task = data["projects"][0]["tasks"][1]
        task.update(predecessor_ids=["a"], started_at="2026-12-04", deadline="2026-12-05")
        keep = [{"field_name": field, "origin_state": "old", "new_state": "new", "timestamp": "2026-12-01 10:00"}
                for field in ("title", "deadline", "started_at", "Schedule source", "Agreement alignment")]
        task["action_log"] = [keep[0], {"field_name": "predecessor_ids"}, *keep[1:], {"field_name": "Dependency scheduling"}]
        expected = copy.deepcopy(data)
        expected["projects"][0]["tasks"][1]["action_log"] = keep
        main.DATA_PATH.write_text(json.dumps(data))
        original = main.DATA_PATH.read_bytes()
        backup = main.BACKUP_DIR / f"daily-{main.today_iso()}.json"
        backup.unlink()  # Test's temporary marker only: force a fresh pre-cleanup backup.
        self.assertEqual(main.read_state(), expected)
        self.assertEqual(backup.read_bytes(), original)
        cleaned = main.DATA_PATH.read_bytes()
        self.assertEqual(main.read_state(), expected)
        self.assertEqual(main.DATA_PATH.read_bytes(), cleaned)

    def test_history_cleanup_is_precise_and_does_not_create_missing_logs(self):
        task = {"predecessor_ids": ["a"], "deadline": "2026-12-03"}
        self.assertEqual(main.remove_dependency_history(task), 0)
        self.assertNotIn("action_log", task)
        keep = {"field_name": "wait", "new_state": "An external dependency"}
        task["action_log"] = [keep, {"field_name": "Dependency scheduling"}, {"field_name": "predecessor_ids"}]
        self.assertEqual(main.remove_dependency_history(task), 2)
        self.assertEqual(task["action_log"], [keep])
        self.assertEqual(task["predecessor_ids"], ["a"])
