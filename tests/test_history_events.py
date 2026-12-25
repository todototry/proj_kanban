"""The portable history schema preserves evidence and does not mutate callers."""
import copy
import unittest

import history_store as history


class HistoryEventTests(unittest.TestCase):
    def setUp(self):
        self.history = history.empty_history("board_test")

    def test_net_change_contract_is_unchanged(self):
        self.assertIsNone(history.change_row("title", None, "", "today"))
        self.assertEqual(history.change_row("progress", 0, 10, "today")["new_state"], "10")

    def test_new_events_preserve_types_and_timezone(self):
        payload = {"field": "task_ids", "before": [], "after": ["t1"], "hours": 1.5, "forced": False}
        row = history.append_event(self.history, entity_type="milestone", entity_id="m1", project_id="p1",
                                   event_type="field_changed", payload=payload, when="2026-12-25T10:30:00+08:00")
        payload["after"].append("t2")
        self.assertEqual(row["payload"]["after"], ["t1"])
        self.assertIs(row["payload"]["forced"], False)
        self.assertEqual(row["occurred_at"], "2026-12-25T10:30:00+08:00")
        history.validate_history(self.history)

    def test_legacy_roundtrip_retains_extensions_and_unknown_time(self):
        row = {"field_name": "Scope confirmation", "origin_state": "", "new_state": "note\nnext",
               "timestamp": "Unknown date", "agreement_id": "a1", "custom": [1, 2]}
        saved = copy.deepcopy(row)
        result = history.legacy_event(self.history, row, entity_type="task", entity_id="t1", project_id="p1", source="tasks/0/log/0")
        self.assertEqual(history.legacy_row(result), saved)
        self.assertIsNone(result["occurred_at"])
        self.assertEqual(row, saved)
        self.assertEqual(result["event_type"], "alignment_recorded")

    def test_identical_rows_are_distinct_by_position_and_repeatable(self):
        row = {"field_name": "title", "origin_state": "A", "new_state": "B", "timestamp": "2026-12-25 10:30"}
        values = dict(entity_type="task", entity_id="t1", project_id="p1")
        first = history.legacy_event(self.history, row, source="0", **values)
        self.assertEqual(first, history.legacy_event(self.history, row, source="0", **values))
        self.assertNotEqual(first["id"], history.legacy_event(self.history, row, source="1", **values)["id"])
        self.assertIsNone(first["occurred_at"])

    def test_query_paginates_without_mutation(self):
        for index in range(4):
            history.append_event(self.history, entity_type="task", entity_id="t1", project_id="p1",
                                 event_type="field_changed", payload={"after": index})
        before = copy.deepcopy(self.history)
        page = history.query(self.history, entity_id="t1", limit=2)
        self.assertEqual([row["sequence"] for row in page["events"]], [4, 3])
        self.assertEqual([row["sequence"] for row in history.query(self.history, before=page["next_before"])["events"]], [2, 1])
        self.assertEqual(self.history, before)

    def test_invalid_version_duplicate_identity_and_order_reject(self):
        history.append_event(self.history, entity_type="task", entity_id="t1", project_id="p1", event_type="field_changed", payload={})
        for key, value in [("sequence", 2), ("occurred_at", "2026-12-25 10:30"), ("payload", [])]:
            invalid = copy.deepcopy(self.history)
            invalid["events"][0][key] = value
            with self.assertRaises(ValueError):
                history.validate_history(invalid)
        self.history["schema_version"] = 99
        with self.assertRaises(ValueError):
            history.validate_history(self.history)
