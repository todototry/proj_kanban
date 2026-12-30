import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import history_migration
import history_store
import json_store
import main


def fixture():
    return {"settings": {**main.DEFAULT_SETTINGS, "gate_mode": "hover"}, "projects": [
        {"id": "p1", "name": "First", "tasks": [{"id": "t1", "title": "Task", "status": "in_progress",
         "progress": 30, "checks": {"scope": "A"}, "agreement_note": "unsaved reflection", "action_log": [
            {"field_name": "title", "origin_state": "Old", "new_state": "Task", "timestamp": "Unknown date", "custom": [1]},
            {"field_name": "title", "origin_state": "Old", "new_state": "Task", "timestamp": "Unknown date", "custom": [1]}]}],
         "milestones": [{"id": "m1", "title": "Outcome", "status": "open", "hidden": False, "action_log": [
             {"field_name": "task_ids", "origin_state": "[]", "new_state": "['t1']", "timestamp": "2026-12-25 10:30"}]}],
         "plate": {"closed": False, "entries": [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 2,
                    "at": "2026-12-25 10:30", "bandwidth_log": [{"origin": 1, "new": 2, "at": "2026-12-25 10:31"}]},
                   {"task_id": "deleted", "active": False, "at": "Unknown date", "left_at": "Unknown date"}],
                   "reviews": [{"agree": "yes", "open": "not yet", "watch": "tomorrow", "at": "Unknown date"}]}},
        {"id": "p2", "name": "Second", "tasks": [], "plate": {"closed": False, "entries": [], "reviews": []}}]}


class HistoryMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in [("DATA_PATH", root / "data.json"), ("BACKUP_DIR", root / "backups")]:
            mocked = patch.object(main, key, value)
            mocked.start()
            self.addCleanup(mocked.stop)
        self.original = fixture()
        self.raw = json.dumps(self.original, ensure_ascii=False).encode()
        main.DATA_PATH.write_bytes(self.raw)

    def migrate(self):
        return main.migrate_history()

    def history(self):
        return json_store.JsonStore(main.DATA_PATH).load()[1]

    def test_migration_is_lossless_readable_and_repeatable(self):
        report = self.migrate()
        self.assertTrue(report["migrated"])
        data, history = json_store.JsonStore(main.DATA_PATH).load()
        self.assertEqual(report["action_rows"], 3)
        self.assertEqual(report["today_entries"], 2)
        self.assertEqual(report["bandwidth_rows"], 1)
        self.assertEqual(report["reviews"], 1)
        self.assertEqual(report["source_records_verified"], 7)
        self.assertEqual((main.DATA_PATH.parent / report["backup"] / "data.json").read_bytes(), self.raw)
        self.assertEqual(data["projects"][0]["tasks"][0]["agreement_note"], "unsaved reflection")
        self.assertNotIn("action_log", data["projects"][0]["tasks"][0])
        self.assertEqual([entry["id"] for entry in data["projects"][0]["plate"]["entries"]], ["e1"])
        self.assertNotIn("reviews", data["projects"][0]["plate"])
        rows = [row["metadata"]["legacy_row"] for row in history["events"] if row["entity_type"] == "task"]
        self.assertEqual(rows, list(reversed(self.original["projects"][0]["tasks"][0]["action_log"])))
        before = (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes())
        self.assertFalse(self.migrate()["migrated"])
        self.assertEqual(before, (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes()))

    def test_preparation_is_pure_and_identical_sources_keep_distinct_ids(self):
        before = copy.deepcopy(self.original)
        first = history_migration.migrate(self.original, main.migrate_state)
        second = history_migration.migrate(self.original, main.migrate_state)
        self.assertEqual(first, second)
        self.assertEqual(self.original, before)
        ids = [row["id"] for row in first[1]["events"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_legacy_shifts_keep_complete_raw_snapshots_and_unknown_dates(self):
        shift = {"id": "a1", "before": "A", "after": "B", "change": "changed", "trade": "cost", "custom": "retained"}
        self.original["projects"][0]["tasks"][0]["scope_shifts"] = [shift]
        data, history, report = history_migration.migrate(self.original, main.migrate_state)
        self.assertEqual(report["legacy_shifts"], 1)
        row = next(row for row in history["events"] if "legacy_shift" in row["metadata"])
        self.assertEqual(row["metadata"]["legacy_shift"], shift)
        self.assertIsNone(row["occurred_at"])
        self.assertNotIn("scope_shifts", data["projects"][0]["tasks"][0])

    def test_backup_failure_leaves_original_and_creates_no_history(self):
        with patch.object(json_store.JsonStore, "backup", side_effect=OSError("no space")):
            with self.assertRaises(main.HTTPException):
                self.migrate()
        self.assertEqual(main.DATA_PATH.read_bytes(), self.raw)
        self.assertFalse(main.DATA_PATH.with_name("history.json").exists())

    def test_split_autosave_and_commit_keep_net_change_semantics(self):
        self.migrate()
        count = len(self.history()["events"])
        data = main.patch_task("t1", main.TaskPatch(title="Mid"))
        self.assertNotIn("action_log", data["projects"][0]["tasks"][0])
        self.assertEqual(len(self.history()["events"]), count)
        main.patch_task("t1", main.TaskPatch(title="Final", progress=50, record_log=True, log_origin={"title": "Task", "progress": 30}))
        rows = self.history()["events"][count:]
        self.assertEqual({row["payload"]["field"] for row in rows}, {"title", "progress"})
        progress = next(row for row in rows if row["payload"]["field"] == "progress")
        self.assertEqual(progress["payload"]["after"], 50)
        self.assertIsNotNone(progress["occurred_at"])

    def test_today_operations_use_events_and_only_current_entries(self):
        self.migrate()
        main.update_bandwidth("t1", main.BandwidthPatch(bandwidth=3))
        main.leave_plate("t1", main.PlateLeave())
        self.assertEqual(main.read_state()["projects"][0]["plate"]["entries"], [])
        main.enter_plate("t1", main.PlateIn(bandwidth=1))
        data = main.read_state()
        self.assertEqual([entry["task_id"] for entry in data["projects"][0]["plate"]["entries"]], ["t1"])
        self.assertNotIn("reviews", data["projects"][0]["plate"])
        self.assertNotIn("closed", data["projects"][0]["plate"])
        kinds = [row["event_type"] for row in self.history()["events"]]
        self.assertIn("bandwidth_changed", kinds)
        self.assertIn("today_reviewed", kinds)
        self.assertIn("today_left", kinds)

    def test_agreement_commit_and_retry_work_without_log_arrays(self):
        self.migrate()
        main.patch_task("t1", main.TaskPatch(checks={"scope": "B"}, record_log=True))
        task = main.read_state()["projects"][0]["tasks"][0]
        body = main.AgreementIn(operation="align", pending_id=task["agreement_pending"]["id"], expected_agreement=main.agreement_values(task["checks"]), note="reviewed")
        main.decide_agreement("t1", body)
        count = len(self.history()["events"])
        main.decide_agreement("t1", body)
        self.assertEqual(len(self.history()["events"]), count)
        self.assertEqual(sum(row["payload"].get("field") == "scope" for row in self.history()["events"]), 1)

    def test_transfer_and_deletion_keep_old_events_and_new_provenance(self):
        self.migrate()
        original_ids = {row["id"] for row in self.history()["events"]}
        main.transfer_task("t1", main.TaskTransfer(project_id="p2", expected_project_id="p1"))
        main.delete_task("t1")
        history = self.history()
        self.assertTrue(original_ids.issubset({row["id"] for row in history["events"]}))
        self.assertTrue(any(row["event_type"] == "entity_deleted" and row["entity_id"] == "t1" for row in history["events"]))
        self.assertTrue(any(row["payload"].get("field") == "Project transfer" for row in history["events"]))

    def test_new_tasks_and_milestones_log_without_embedded_arrays(self):
        self.migrate()
        state = main.create_task(main.TaskIn(project_id="p1", title="New", status="defining", checks={"scope": "scope"}))
        task = state["projects"][0]["tasks"][-1]
        self.assertNotIn("action_log", task)
        self.assertTrue(task["history_summary"]["has_agreement_history"])
        main.patch_milestone("p1", "m1", main.MilestonePatch(task_ids=[task["id"]]))
        row = self.history()["events"][-1]
        self.assertEqual(row["payload"]["after"], [task["id"]])

    def test_silent_status_patch_updates_resume_stage(self):
        self.migrate()
        main.patch_task("t1", main.TaskPatch(status="blocked"))
        self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["resume_stage"], "in_progress")

    def test_incomplete_daily_backup_retries_once_and_keeps_the_completed_snapshot(self):
        self.migrate()
        original = json_store.atomic_bytes
        def interrupted(path, payload):
            if path.name == "manifest.json":
                raise OSError("failed before completing daily backup")
            return original(path, payload)
        with patch.object(json_store, "atomic_bytes", side_effect=interrupted):
            with self.assertRaises(main.HTTPException):
                main.read_state()
        main.read_state()
        before = sorted(path.name for path in main.BACKUP_DIR.iterdir())
        main.read_state()
        main.read_state()
        self.assertEqual(before, sorted(path.name for path in main.BACKUP_DIR.iterdir()))
