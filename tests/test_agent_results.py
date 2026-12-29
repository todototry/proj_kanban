"""kanban.result.v1 parsing and adoption provenance tests."""
import json
import unittest

import agent_results as ar


def block(result, language="json"):
    return "Final report.\n```" + language + "\n" + json.dumps(result, ensure_ascii=False) + "\n```"


class ResultContractTests(unittest.TestCase):
    def setUp(self):
        self.result = {
            "schema": "kanban.result.v1",
            "target_field": "description",
            "summary": "Retry reuses an uncleared file handle",
            "content": "Retry reuses an uncleared file handle; clear it before retrying.",
            "evidence": ["static/js/export.mjs:142", "commit 4a91c2e"],
            "open_questions": ["Should failed .tmp files be cleaned too?"],
        }

    def test_valid_trailing_json_block_parses(self):
        parsed, issue = ar.parse_result(block(self.result), "done")
        self.assertIsNone(issue)
        self.assertEqual(parsed, self.result)

    def test_missing_block_or_legacy_block_is_not_adoptable(self):
        for message in ("Ordinary report only", "Legacy\n```KANBAN_RESULT_V1\n{}\n```", ""):
            with self.subTest(message=message):
                parsed, issue = ar.parse_result(message, "done")
                self.assertIsNone(parsed)
                self.assertIn("not adoptable", issue)

    def test_parse_requires_done_and_valid_contract_fields(self):
        self.assertIsNone(ar.parse_result(block(self.result), "working")[0])
        cases = [
            {**self.result, "schema": "kanban.result.v0"},
            {**self.result, "target_field": "status"},
            {**self.result, "summary": ""},
            {**self.result, "content": "   "},
            {**self.result, "evidence": "not a list"},
            {**self.result, "open_questions": [1]},
        ]
        for raw in cases:
            with self.subTest(raw=raw):
                parsed, issue = ar.parse_result(block(raw), "done")
                self.assertIsNone(parsed)
                self.assertIn("Invalid kanban.result.v1", issue)
        parsed, issue = ar.parse_result("```json\n{broken\n```", "done")
        self.assertIsNone(parsed)
        self.assertIn("Invalid", issue)

    def test_agent_record_prepends_dated_run_entry(self):
        first = ar.agent_record("Old notes", "First finding", "run-1", "2026-04-14 10:20")
        self.assertTrue(first.startswith("### Agent result · 2026-04-14 10:20 · run-1\nFirst finding"))
        self.assertTrue(first.endswith("\n\nOld notes"))
        second = ar.agent_record(first, "Newer finding", "run-2", "2026-04-14 11:00")
        self.assertLess(second.index("run-2"), second.index("run-1"))
        self.assertLess(second.index("run-1"), second.index("Old notes"))

    def test_field_value_reads_root_and_checks_fields(self):
        task = {"title": "T", "description": "D", "checks": {"scope": "S"}}
        self.assertEqual(ar.field_value(task, "description"), "D")
        self.assertEqual(ar.field_value(task, "scope"), "S")
        self.assertEqual(ar.field_value(task, "missing"), "")

    def test_adoption_index_collects_field_rows_and_ignores_review_rows(self):
        events = [
            {"entity_type": "task", "payload": {"field": "description"}, "metadata": {
                "agent_run_id": "run-1", "human_action": "adopt_result",
                "agent_template_id": "investigate", "agent_template_label": "Investigate task"},
             "time_text": "now"},
            {"entity_type": "task", "payload": {"field": "Agent result review"}, "metadata": {
                "agent_run_id": "run-1", "human_action": "review_result"}},
            {"entity_type": "task", "payload": {"field": "scope"}, "metadata": {
                "legacy_row": {"agent_run_id": "run-old", "agent_phase": "investigate",
                               "human_action": "adopt_fields"}}},
        ]
        index = ar.adoption_index([], events)
        self.assertEqual(index["run-1"]["adopted_fields"], ["description"])
        self.assertEqual(index["run-1"]["template_id"], "investigate")
        self.assertEqual(index["run-old"]["adopted_fields"], ["scope"])


if __name__ == "__main__":
    unittest.main()
