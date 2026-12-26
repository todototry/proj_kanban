"""Relationship audit trails, using only isolated legacy and split boards."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
import history_migration
import history_store
import json_store
import main
from test_workflow import task


class ParentHistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.data = {"settings": {**main.DEFAULT_SETTINGS, "gate_mode": "hover"}, "projects": [
            {"id": "p", "name": "Source", "tasks": [task("a"), task("b"), task("c", parent_id="a")]},
            {"id": "q", "name": "Target", "tasks": []}]}

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.original
        self.temp.cleanup()

    def write(self, split=False):
        main.DATA_PATH.write_text(json.dumps(self.data))
        normalized = main.read_state()
        if split:
            data, history, _ = history_migration.migrate(normalized)
            json_store.JsonStore(main.DATA_PATH).commit(data, history)

    def rows(self, id):
        data, history = json_store.JsonStore(main.DATA_PATH).load()
        if history is not None:
            return [history_store.legacy_row(row) for row in history_store.query(history, entity_id=id)["events"]]
        return next(t for p in data["projects"] for t in p["tasks"] if t["id"] == id)["action_log"]

    def relations(self, id):
        return [row for row in self.rows(id) if "parent_change" in row]

    def move(self, parent, status="in_progress", id="c"):
        return main.move_task(id, status, parent_id=parent, index=0, body=main.StageAnswers())

    def test_reparent_records_three_correlated_snapshots_in_both_stores(self):
        for split in (False, True):
            with self.subTest(split=split):
                self.write(split)
                self.move("b")
                rows = [self.relations(id)[0] for id in ("c", "a", "b")]
                self.assertEqual([row["field_name"] for row in rows], ["parent_id", "Subtask moved out", "Subtask moved in"])
                self.assertEqual(len({row["parent_change"]["operation_id"] for row in rows}), 1)
                self.assertEqual(len({row["timestamp"] for row in rows}), 1)
                snapshot = rows[0]["parent_change"]
                self.assertEqual(snapshot["child"], {"id": "c", "title": "c"})
                self.assertEqual(snapshot["old_parent"], {"id": "a", "title": "a"})
                self.assertEqual(snapshot["new_parent"], {"id": "b", "title": "b"})
                self.assertEqual(snapshot["reason"], "reparent")
                self.assertEqual((rows[0]["origin_state"], rows[0]["new_state"]), ("a", "b"))
                state = main.read_state()
                child = next(t for t in state["projects"][0]["tasks"] if t["id"] == "c")
                self.assertEqual((child["status"], child["progress"]), ("in_progress", 0))
                if split:
                    self.assertNotIn("action_log", child)
                main.patch_task("a", main.TaskPatch(title="Renamed"))
                main.delete_task("a")
                self.assertEqual(self.relations("c")[0]["parent_change"]["old_parent"]["title"], "a")
                if not split:
                    migrated, history, _ = history_migration.migrate(main.read_state())
                    row = next(r for r in history["events"] if r["entity_id"] == "c" and "parent_change" in r["metadata"])
                    self.assertEqual(row["metadata"]["parent_change"], snapshot)

    def test_detach_and_attach_have_two_rows(self):
        self.write()
        self.move("")
        self.assertEqual(len(self.relations("a")), 1)
        self.assertIsNone(self.relations("c")[0]["parent_change"]["new_parent"])
        self.move("b")
        self.assertEqual(len(self.relations("b")), 1)
        self.assertEqual(self.relations("c")[0]["parent_change"]["reason"], "attach")

    def test_create_child_records_initial_membership(self):
        for split in (False, True):
            with self.subTest(split=split):
                self.write(split)
                result = main.create_task(main.TaskIn(project_id="p", title="New child", parent_id="a"))
                child = next(t for t in result["projects"][0]["tasks"] if t["title"] == "New child")
                snapshot = self.relations(child["id"])[0]["parent_change"]
                self.assertEqual(snapshot["reason"], "create")
                self.assertIsNone(snapshot["old_parent"])
                self.assertEqual(self.relations("a")[0]["parent_change"], snapshot)

    def test_transfer_child_logs_source_parent_and_target_context(self):
        for split in (False, True):
            with self.subTest(split=split):
                self.write(split)
                main.transfer_task("c", main.TaskTransfer(project_id="q", expected_project_id="p"))
                snapshot = self.relations("c")[0]["parent_change"]
                self.assertEqual(snapshot["reason"], "project_transfer")
                self.assertEqual(snapshot["source_project"], {"id": "p", "name": "Source"})
                self.assertEqual(snapshot["target_project"], {"id": "q", "name": "Target"})
                self.assertEqual(self.relations("a")[0]["parent_change"], snapshot)
                self.assertTrue(any(r["field_name"] == "Project transfer" for r in self.rows("c")))

    def test_unchanged_relationship_and_family_transfer_do_not_log(self):
        self.write()
        self.move("a")
        self.move("a", status="blocked")
        main.transfer_task("a", main.TaskTransfer(project_id="q", expected_project_id="p"))
        self.assertFalse(self.relations("c"))
        self.assertFalse(self.relations("a"))

    def test_failed_move_changes_neither_state_nor_history(self):
        for split in (False, True):
            with self.subTest(split=split):
                self.write(split)
                store = json_store.JsonStore(main.DATA_PATH)
                before = copy.deepcopy(store.load())
                for parent in ("c", "missing", "a"):
                    with self.subTest(parent=parent):
                        # Nesting a parent with children is invalid too.
                        with self.assertRaises(HTTPException):
                            self.move(parent, id="a" if parent == "a" else "c")
                        self.assertEqual(store.load(), before)

    def test_failed_history_generation_rolls_back_all_three_tasks(self):
        for split in (False, True):
            with self.subTest(split=split):
                self.write(split)
                store = json_store.JsonStore(main.DATA_PATH)
                before = copy.deepcopy(store.load())
                original = main.log_change

                def interrupted(task, field, *args, **kwargs):
                    if field == "Subtask moved in":
                        raise OSError("Simulated history failure after two rows")
                    return original(task, field, *args, **kwargs)

                with patch.object(main, "log_change", side_effect=interrupted):
                    with self.assertRaises(OSError):
                        self.move("b")
                self.assertEqual(store.load(), before)
                self.move("b")
                self.move("b")
                self.assertEqual([len(self.relations(id)) for id in ("c", "a", "b")], [1, 1, 1])

    def test_reparent_keeps_today_and_child_dates_and_summarizes_parents(self):
        for split in (False, True):
            with self.subTest(split=split):
                data = copy.deepcopy(self.data)
                data["projects"][0]["tasks"].extend([task("sibling", parent_id="a"), task("other", parent_id="b")])
                for id, start, end in [("c", "2026-12-05", "2026-12-10"), ("sibling", "2026-12-01", "2026-12-02"), ("other", "2026-12-15", "2026-12-20")]:
                    child = next(t for t in data["projects"][0]["tasks"] if t["id"] == id)
                    child.update(started_at=start, deadline=end, progress=35)
                data["projects"][0]["plate"] = {"closed": False, "entries": [{"id": "e", "task_id": "c", "active": True, "bandwidth": 1.5}]}
                original = self.data
                try:
                    self.data = data
                    self.write(split)
                    before = main.read_state()["projects"][0]["plate"]["entries"]
                    result = self.move("b")
                    project = result["projects"][0]
                    tasks = {t["id"]: t for t in project["tasks"]}
                    self.assertEqual(project["plate"]["entries"], before)
                    self.assertEqual((tasks["c"]["started_at"], tasks["c"]["deadline"], tasks["c"]["progress"]), ("2026-12-05", "2026-12-10", 35))
                    self.assertEqual((tasks["a"]["started_at"], tasks["a"]["deadline"]), ("2026-12-01", "2026-12-02"))
                    self.assertEqual((tasks["b"]["started_at"], tasks["b"]["deadline"]), ("2026-12-05", "2026-12-20"))
                finally:
                    self.data = original
