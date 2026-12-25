import unittest

import history_store
import main


class HistoryStateTests(unittest.TestCase):
    def test_stage_and_summary_survive_removing_logs(self):
        task = {"status": "blocked", "action_log": [
            {"field_name": "status", "origin_state": "in_progress", "new_state": "blocked"},
            {"field_name": "Agreement alignment", "agreement_id": "a1", "timestamp": "Unknown date"}]}
        history_store.prepare_operational_state(task)
        task.pop("action_log")
        self.assertEqual(history_store.resume_stage(task), "in_progress")
        self.assertTrue(main.alignment_recorded(task))
        self.assertTrue(main.agreement_recorded(task, "a1"))
        main.log_change(task, "status", "blocked", "defining")
        self.assertEqual(task["resume_stage"], "defining")
        main.log_change(task, "status", "defining", "blocked")
        self.assertEqual(task["resume_stage"], "defining")

    def test_pending_commit_deduplicates_without_historical_arrays(self):
        task = {"status": "in_progress", "action_log": [], "checks": {"scope": "A"}}
        history_store.prepare_operational_state(task)
        task["agreement_pending"] = {"id": "a1", "cycle_id": "a1"}
        main.log_change(task, "scope", "A", "B")
        task.pop("action_log")
        main.log_missing_agreement_changes(task, {"scope": "A"}, {"scope": "B"}, "today")
        self.assertNotIn("action_log", task)
        main.log_missing_agreement_changes(task, {"scope": "A"}, {"scope": "C"}, "today")
        self.assertEqual(task["action_log"][0]["new_state"], "C")

    def test_legacy_pending_receipts_are_backfilled_once(self):
        task = {"status": "archived", "agreement_pending": {"id": "a2", "cycle_id": "a2"}, "action_log": [
            {"field_name": "scope", "new_state": "B", "agreement_cycle": "a2"},
            {"field_name": "Agreement alignment", "agreement_id": "a1", "timestamp": "today"}]}
        history_store.prepare_operational_state(task)
        self.assertEqual(task["resume_stage"], "delivering")
        self.assertEqual(task["agreement_pending"]["logged_values"], {"scope": "B"})
        self.assertEqual(task["agreement_receipt"], "a1")
