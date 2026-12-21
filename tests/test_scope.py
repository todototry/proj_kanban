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

    def events(self, task=None, field="Agreement alignment"):
        return [row for row in (task or self.task())["action_log"] if row["field_name"] == field]

    def create(self, title, **fields):
        return main.create_task(main.TaskIn(project_id="p", title=title, status="defining", **fields))["projects"][0]["tasks"][-1]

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
        self.assertNotIn("scope_shifts", task)
        self.assertEqual(task["action_log"], original_log)
        self.assertNotIn("scope_pending", self.scope("Original"))

    def test_incomplete_draft_survives_without_confirmation(self):
        self.scope("New")
        task = self.operation("draft", change="Need more output")
        self.assertEqual(task["scope_pending"]["change"], "Need more output")
        self.assertEqual(task["scope_pending"]["kind"], "actual")
        self.assertEqual(self.events(task, "Scope confirmation"), [])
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
        self.assertEqual(len(self.events(task, "Scope confirmation")), 1)
        self.assertIn("Expanded", self.events(task, "Scope confirmation")[0]["new_state"])
        self.assertTrue(self.events(task, "Scope confirmation")[0]["timestamp"])
        self.assertEqual(child["status"], "defining")
        self.assertNotIn("actions", task)
        self.assertNotIn("subtask_ids", self.events(task, "Scope confirmation")[0])
        self.scope("Another")
        self.operation("confirm", change="Replaced", resolution="Owner agrees")
        self.assertEqual(len(self.events(field="Scope confirmation")), 2)

    def test_wording_only_keeps_field_log_without_scope_event(self):
        self.scope("Original clarified", record_log=True)
        task = self.operation("wording")
        self.assertNotIn("scope_pending", task)
        self.assertEqual(self.events(task, "Scope confirmation"), [])
        self.assertEqual(task["scope_reference"], "Original clarified")
        self.assertTrue(any(row["field_name"] == "scope" for row in task["action_log"]))

    def test_stale_confirmation_rejected(self):
        task = self.scope("New")
        pending = task["scope_pending"]
        self.scope("Newer")
        with self.assertRaises(HTTPException) as failure:
            main.add_scope_shift(self.task_id, main.ScopeIn(operation="confirm", pending_id=pending["id"], expected_scope="New", change="Expanded", resolution="Agreed"))
        self.assertEqual(failure.exception.status_code, 409)
        self.assertEqual(self.events(field="Scope confirmation"), [])

    def test_legacy_initial_unknown_and_old_endpoint_unchanged(self):
        document = json.loads(main.DATA_PATH.read_text())
        task = document["projects"][0]["tasks"][0]
        task.pop("scope_initial"); task.pop("scope_reference")
        task["scope_shifts"] = [{"change": "Old change", "trade": "delay", "confirm": "Owner", "at": "2026-01-01"}]
        main.DATA_PATH.write_text(json.dumps(document))
        self.assertIsNone(self.scope("New")["scope_initial"])
        main.add_scope_shift(self.task_id, main.ScopeIn(change="Legacy", trade="cut scope", confirm="Owner"))
        self.assertIn("cut scope", self.events(field="Scope confirmation")[0]["new_state"])
        self.assertEqual(self.events()[0]["new_state"], "Old change\ndelay · Owner")
        self.assertNotIn("scope_shifts", self.task())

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

    def agreement_operation(self, operation, **fields):
        task = self.task()
        main.decide_agreement(self.task_id, main.AgreementIn(
            operation=operation, pending_id=task["agreement_pending"]["id"],
            expected_agreement=main.agreement_values(task["checks"]), **fields))
        return self.task()

    def test_agreement_first_definitions_are_baselines(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Export", "criteria": "Pass"}))
        self.assertNotIn("agreement_pending", self.task())
        self.assertEqual(self.task()["agreement_reference"], main.agreement_values({"scope": "Original", "deliverable": "Export", "criteria": "Pass"}))

    def test_decision_and_owner_changes_share_alignment_and_history(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"class": "suggestion", "who": "Alex"}, record_log=True))
        self.assertNotIn("agreement_pending", self.task())
        main.patch_task(self.task_id, main.TaskPatch(checks={"class": "decided", "who": "Sam"}, record_log=True))
        task = self.task()
        cycle = task["agreement_pending"]["cycle_id"]
        self.assertEqual(task["agreement_pending"]["before"]["who"], "Alex")
        self.assertEqual(task["agreement_pending"]["before"]["class"], "suggestion")
        self.assertEqual({row["field_name"] for row in task["action_log"] if row.get("agreement_cycle") == cycle}, {"class", "who"})
        task = self.agreement_operation("align", note="Owner and decision reviewed")
        self.assertNotIn("agreement_pending", task)
        self.assertEqual(task["agreement_reference"]["who"], "Sam")

    def test_old_three_field_pending_snapshot_keeps_revision_and_evidence(self):
        task = {"checks": {"class": "suggestion", "who": "Alex", "scope": "New", "deliverable": "Export", "criteria": "Pass"},
                "agreement_reference": {"scope": "Old", "deliverable": "Export", "criteria": "Pass"},
                "agreement_pending": {"id": "existing", "before": {"scope": "Old", "deliverable": "Export", "criteria": "Pass"},
                                      "after": {"scope": "New", "deliverable": "Export", "criteria": "Pass"}}}
        main.track_agreement(task, {})
        self.assertEqual(task["agreement_pending"]["id"], "existing")
        self.assertEqual(task["agreement_pending"]["before"]["scope"], "Old")
        self.assertEqual(task["agreement_pending"]["before"]["who"], "Alex")
        main.track_agreement(task, {"who": "Sam"})
        self.assertEqual(task["agreement_pending"]["before"]["who"], "Alex")
        self.assertEqual(task["agreement_pending"]["after"]["who"], "Sam")

    def test_legacy_three_field_alignment_snapshot_accepts_only_unset_new_fields(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Export", "criteria": "Pass"}))
        self.scope("Expanded")
        task = self.task()
        main.decide_agreement(self.task_id, main.AgreementIn(operation="align", pending_id=task["agreement_pending"]["id"],
                             expected_agreement={key: task["checks"][key] for key in ("scope", "deliverable", "criteria")}, note="Legacy review"))
        self.assertNotIn("agreement_pending", self.task())
        main.patch_task(self.task_id, main.TaskPatch(checks={"who": "Alex"}))
        with self.assertRaises(HTTPException) as failure:
            main.decide_agreement(self.task_id, main.AgreementIn(operation="align", expected_agreement={"scope": "Expanded", "deliverable": "Export", "criteria": "Pass"}, note="Stale review"))
        self.assertEqual(failure.exception.status_code, 409)

    def test_all_agreement_changes_coalesce_and_confirm_once(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Export", "criteria": "Pass"}))
        self.scope("Expanded")
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Batch export", "criteria": "All regressions pass"}))
        task = self.task()
        self.assertEqual(task["agreement_pending"]["before"], main.agreement_values({"scope": "Original", "deliverable": "Export", "criteria": "Pass"}))
        task = self.agreement_operation("confirm", change="Add batches", resolution="Owner agrees; no delay")
        self.assertNotIn("agreement_pending", task)
        self.assertNotIn("scope_pending", task)
        self.assertEqual(len(self.events(task, "Work agreement confirmation")), 1)
        self.assertNotIn("agreement_shifts", task)
        self.assertNotIn("scope_shifts", task)
        self.assertEqual(task["agreement_reference"], main.agreement_values(task["checks"]))

    def test_deliverable_only_draft_wording_and_history(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Export"}))
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Clearer export"}, record_log=True))
        task = self.agreement_operation("draft", change="Clarify")
        self.assertEqual(task["agreement_pending"]["change"], "Clarify")
        with self.assertRaises(HTTPException):
            self.agreement_operation("confirm", change="Clarify")
        task = self.agreement_operation("wording")
        self.assertNotIn("agreement_pending", task)
        self.assertEqual(self.events(task, "Work agreement confirmation")[0]["new_state"], "Wording reviewed.")
        self.assertNotIn("scope_shifts", task)

    def test_criteria_only_confirmation_and_empty_changed_field(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Pass"}))
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": ""}))
        with self.assertRaises(HTTPException):
            self.agreement_operation("confirm", change="New acceptance", resolution="Owner agrees")
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "All regressions pass"}))
        task = self.agreement_operation("confirm", change="New acceptance", resolution="Owner agrees")
        self.assertNotIn("agreement_pending", task)
        self.assertEqual(self.events(task, "Work agreement confirmation")[0]["new_state"], "New acceptance\nOwner agrees")
        self.assertNotIn("scope_shifts", task)

    def test_agreement_revision_covers_criteria_and_repeated_values(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Pass"}))
        self.scope("Expanded")
        pending = self.task()["agreement_pending"]
        expected = main.agreement_values(self.task()["checks"])
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Reviewed"}))
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Pass"}))
        with self.assertRaises(HTTPException) as failure:
            main.decide_agreement(self.task_id, main.AgreementIn(operation="confirm", pending_id=pending["id"], expected_agreement=expected, change="Expand", resolution="Agreed"))
        self.assertEqual(failure.exception.status_code, 409)

    def test_reverting_all_fields_clears_agreement_pending(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Pass"}))
        self.scope("Expanded")
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Reviewed"}))
        self.scope("Original")
        self.assertIn("agreement_pending", self.task())
        main.patch_task(self.task_id, main.TaskPatch(checks={"criteria": "Pass"}))
        self.assertNotIn("agreement_pending", self.task())

    def test_legacy_pending_migrates_notes_and_keeps_history(self):
        document = json.loads(main.DATA_PATH.read_text())
        task = document["projects"][0]["tasks"][0]
        task.pop("agreement_reference"); task.pop("scope_reference")
        task["checks"]["scope"] = "Expanded"
        task["scope_pending"] = {"id": "old", "before": "Original", "after": "Expanded", "change": "Existing reason", "resolution": "Existing result", "kind": "actual"}
        task["scope_shifts"] = [{"change": "Older note", "at": "2026-01-01"}]
        main.DATA_PATH.write_text(json.dumps(document))
        main.patch_task(self.task_id, main.TaskPatch(checks=task["checks"]))
        self.assertEqual(self.task()["agreement_pending"]["change"], "Existing reason")
        self.agreement_operation("confirm", change="Existing reason", resolution="Existing result")
        self.assertEqual(self.events()[0]["new_state"], "Older note")

    def test_alignment_is_optional_and_accepts_empty_changed_fields(self):
        self.scope("")
        task = self.agreement_operation("align")
        self.assertNotIn("agreement_pending", task)
        self.assertNotIn("agreement_shifts", task)
        self.assertEqual(self.events(task)[0]["new_state"], "Reviewed without a note.")
        self.assertEqual(self.events(task, "scope")[0]["new_state"], "")
        self.assertTrue(any(row["field_name"] == "Agreement alignment" for row in task["action_log"]))

    def test_alignment_draft_survives_reversion_and_is_not_action_log_noise(self):
        self.scope("Expanded")
        main.patch_task(self.task_id, main.TaskPatch(agreement_note="Goal: export more\nCost: one day\nConsensus: waiting\nNext: ask owner", record_log=True))
        self.scope("Original")
        task = self.task()
        self.assertNotIn("agreement_pending", task)
        self.assertIn("Consensus: waiting", task["agreement_note"])
        self.assertFalse(any(row["field_name"] == "agreement_note" for row in task["action_log"]))
        main.decide_agreement(self.task_id, main.AgreementIn(operation="align", expected_agreement=main.agreement_values(task["checks"]), note=task["agreement_note"]))
        self.assertEqual(self.task()["agreement_note"], "")
        self.assertIn("Consensus: waiting", self.events()[0]["new_state"])

    def test_alignment_uses_only_action_log_across_multiple_saved_revisions(self):
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Export", "criteria": "Pass"}))
        self.scope("Expanded", record_log=True)
        cycle = self.task()["agreement_pending"]["cycle_id"]
        main.patch_task(self.task_id, main.TaskPatch(checks={"deliverable": "Batch export", "criteria": "Reviewed"}, record_log=True))
        self.assertEqual(self.task()["agreement_pending"]["cycle_id"], cycle)
        task = self.agreement_operation("align", note="Goal unchanged; cost +1 day; owner still reviewing; next ask owner")
        event = self.events(task)[0]
        self.assertNotIn("agreement_shifts", task)
        self.assertEqual({row["field_name"] for row in task["action_log"] if row.get("agreement_cycle") == cycle}, {"scope", "deliverable", "criteria"})
        self.assertEqual(len([row for row in task["action_log"] if row.get("agreement_cycle") == cycle]), 3)
        self.assertNotIn("scope_pending", task)
        self.assertEqual(task["status"], "defining")
        self.scope("Another")
        self.agreement_operation("align", note="Next: implement")
        self.assertEqual(self.events()[1]["new_state"], event["new_state"])

    def test_alignment_without_pending_is_safe_and_retries_are_idempotent(self):
        current = main.agreement_values(self.task()["checks"])
        main.decide_agreement(self.task_id, main.AgreementIn(operation="align", expected_agreement=current))
        self.assertEqual(self.events(), [])
        self.scope("Expanded")
        task = self.task()
        body = main.AgreementIn(operation="align", pending_id=task["agreement_pending"]["id"], expected_agreement=main.agreement_values(task["checks"]), note="Discuss next")
        main.decide_agreement(self.task_id, body)
        main.patch_task(self.task_id, main.TaskPatch(agreement_note="New draft"))
        main.decide_agreement(self.task_id, body)
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(self.task()["agreement_note"], "New draft")

    def test_stale_alignment_does_not_lose_draft_or_record_wrong_changes(self):
        self.scope("Expanded")
        task = self.task()
        body = main.AgreementIn(operation="align", pending_id=task["agreement_pending"]["id"], expected_agreement=main.agreement_values(task["checks"]), note="Old reflection")
        self.scope("Newer")
        main.patch_task(self.task_id, main.TaskPatch(agreement_note="Keep my draft"))
        with self.assertRaises(HTTPException) as failure:
            main.decide_agreement(self.task_id, body)
        self.assertEqual(failure.exception.status_code, 409)
        self.assertEqual(self.task()["agreement_note"], "Keep my draft")
        self.assertEqual(self.events(), [])

    def test_legacy_histories_migrate_once_without_duplicate_fields_or_notes(self):
        field = {"field_name": "scope", "origin_state": "Original", "new_state": "Expanded", "timestamp": "2026-12-01 10:00"}
        note = {"field_name": "Agreement alignment", "origin_state": "", "new_state": "Owner reviewing", "timestamp": "2026-12-01 10:05", "agreement_id": "a"}
        task = {"action_log": [note.copy(), field.copy()], "agreement_note": "Keep draft", "agreement_shifts": [{
            "id": "a", "kind": "alignment", "before": {"scope": "Original"}, "after": {"scope": "Expanded"},
            "recorded_at": "2026-12-01 10:05", "note": "Owner reviewing", "field_log": [field.copy()],
        }], "scope_shifts": [{"id": "a", "before": "Original", "after": "Expanded", "change": "Owner reviewing", "at": "2026-12-01 10:05"}]}
        self.assertTrue(main.migrate_agreement_history(task))
        self.assertEqual(task["action_log"], [note, field])
        self.assertEqual(task["agreement_note"], "Keep draft")
        self.assertNotIn("agreement_shifts", task)
        self.assertNotIn("scope_shifts", task)
        self.assertFalse(main.migrate_agreement_history(task))

    def test_migration_preserves_missing_fields_notes_and_unknown_dates(self):
        task = {"agreement_shifts": [{"id": "old", "before": {"criteria": "Pass"}, "after": {"criteria": "Reviewed"},
                 "change": "New criteria", "resolution": "Ask owner", "confirmed_at": "2026-01-01 09:00"}],
                "scope_shifts": [{"change": "Undated reason", "trade": "One day", "confirm": "Owner"}]}
        main.migrate_agreement_history(task)
        self.assertTrue(any(row["field_name"] == "criteria" and row["origin_state"] == "Pass" and row["new_state"] == "Reviewed" for row in task["action_log"]))
        self.assertTrue(any(row["new_state"] == "New criteria\nAsk owner" for row in task["action_log"]))
        self.assertTrue(any(row["new_state"] == "Undated reason\nOne day · Owner" and row["timestamp"] == "Unknown date" for row in task["action_log"]))

    def test_migration_deduplicates_confirmation_without_id_and_does_not_invent_draft_history(self):
        existing = {"field_name": "Scope confirmation", "origin_state": "", "new_state": "Expanded\nAgreed", "timestamp": "2026-01-01 09:00"}
        task = {"action_log": [existing], "scope_shifts": [{"id": "old", "change": "Expanded", "resolution": "Agreed", "confirmed_at": "2026-01-01 09:00"}],
                "scope_pending": {"change": "Unsaved reflection"}, "agreement_note": "Draft"}
        main.migrate_agreement_history(task)
        self.assertEqual(len(task["action_log"]), 1)
        self.assertEqual(task["action_log"][0]["agreement_id"], "old")
        self.assertEqual(task["agreement_note"], "Draft")
        self.assertEqual(task["scope_pending"]["change"], "Unsaved reflection")

    def test_load_persists_history_migration_and_repeated_loads_are_stable(self):
        document = json.loads(main.DATA_PATH.read_text())
        task = document["projects"][0]["tasks"][0]
        task["agreement_shifts"] = [{"kind": "alignment", "note": "Legacy reflection", "recorded_at": "2026-01-01 09:00"}]
        main.DATA_PATH.write_text(json.dumps(document))
        first = main.load_unlocked()
        self.assertNotIn("agreement_shifts", self.task())
        self.assertEqual(self.events()[0]["new_state"], "Legacy reflection")
        self.assertEqual(main.load_unlocked(), first)

    def test_migration_reuses_legacy_note_fields_and_keeps_distinct_same_minute_events(self):
        rows = [{"field_name": field, "origin_state": "", "new_state": value, "timestamp": "2026-01-01 09:00"}
                for field, value in [("Change", "Expanded"), ("Trade", "Delay"), ("Confirm", "Owner")]]
        task = {"action_log": rows.copy(), "scope_shifts": [{"change": "Expanded", "trade": "Delay", "confirm": "Owner", "at": "2026-01-01 09:00"}],
                "agreement_shifts": [{"id": key, "kind": "alignment", "note": "Reviewed", "recorded_at": "2026-01-01 09:00"} for key in ["a", "b"]]}
        main.migrate_agreement_history(task)
        self.assertEqual(len(task["action_log"]), 5)
        self.assertEqual({row.get("agreement_id") for row in task["action_log"] if row["field_name"] == "Agreement alignment"}, {"a", "b"})

    def test_migration_recovers_snapshot_if_copied_field_log_is_empty(self):
        task = {"agreement_shifts": [{"kind": "alignment", "note": "Reviewed", "field_log": [],
                "before": {"scope": "Old"}, "after": {"scope": "New"}, "recorded_at": "2026-01-01 09:00"}]}
        main.migrate_agreement_history(task)
        self.assertEqual(len(task["action_log"]), 2)
        self.assertTrue(any(row["field_name"] == "scope" and row["new_state"] == "New" for row in task["action_log"]))


if __name__ == "__main__":
    unittest.main()
