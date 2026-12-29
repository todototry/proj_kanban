"""Synthetic field assessment contracts; no board files, model or Orca calls."""
import copy
import json
import unittest

import agent_results as ar
import agent_workflow


class FieldResultTests(unittest.TestCase):
    def test_review_index_keeps_each_run_and_latest_human_event_without_duplicate_store(self):
        first = {"run_id": "r1", "status": "reviewed", "adopted_changes": [{"field": "scope"}]}
        latest = {"run_id": "r2", "status": "reviewed", "adopted_changes": []}
        events = [{"entity_type": "task", "payload": {"field": "Agent result review", "after": first}, "metadata": {}, "time_text": "Earlier"}]
        index = ar.review_index([{"agent_review": latest}], events)
        self.assertEqual(index["r1"]["review"]["adopted_changes"][0]["field"], "scope")
        self.assertEqual(index["r2"]["review"]["adopted_changes"], [])
        self.assertEqual(index["r1"]["reviewed_at"], "Earlier")
        legacy = {"entity_type": "task", "payload": {"field": "Agent result review", "after": "raw repr"}, "metadata": {"legacy_row": {"agent_review": first}}}
        self.assertEqual(ar.review_index([], [legacy])["r1"]["review"], first)

    def setUp(self):
        self.task = {"status": "defining", "description": "Known context", "checks": {"scope": "Old scope", "criteria": ""}}
        self.plan = {"id": "plan-example-12345678", "context": {"task": self.task}, "focus_fields": ["scope", "criteria"]}
        self.result = {"schema_version": 1, "plan_id": self.plan["id"], "facts": [],
                       "proposals": [{"field": "scope", "after": "Narrow scope", "kind": "requirement", "reason": "Bounded change", "evidence": ["task:scope"]}],
                       "options": [], "open_questions": [], "next_steps": [],
                       "field_reviews": [{"field": "scope", "status": "proposed", "summary": "Narrow to verified behavior", "evidence": ["task:scope"], "questions": []},
                                         {"field": "criteria", "status": "needs_input", "summary": "Acceptance is unknown", "evidence": [], "questions": ["Which observable result is required?"]}]}

    def parse(self, raw=None, state="done"):
        return ar.parse_final("Final report\n```KANBAN_RESULT_V1\n" + json.dumps(self.result if raw is None else raw) + "\n```", state, self.plan)

    def test_field_findings_questions_and_original_are_structured(self):
        result, issue = self.parse()
        self.assertIsNone(issue)
        rows = ar.field_assessments(result, self.task, self.plan["focus_fields"])
        self.assertEqual(rows[0]["before"], "Old scope")
        self.assertEqual(rows[0]["proposal"]["after"], "Narrow scope")
        self.assertEqual(rows[1]["status"], "needs_input")
        self.assertIsNone(rows[1]["proposal"])
        self.assertEqual(rows[1]["questions"], ["Which observable result is required?"])

    def test_no_change_is_distinct_from_missing_assessment(self):
        self.result["field_reviews"][1].update(status="no_change", summary="Existing acceptance wording is sufficient", questions=[], evidence=["task:criteria"])
        result, issue = self.parse()
        self.assertIsNone(issue)
        self.assertEqual(ar.field_assessments(result, self.task, ["criteria"])[0]["status"], "no_change")

    def test_legacy_result_shape_and_hash_are_not_changed_by_presentation(self):
        raw = copy.deepcopy(self.result)
        raw.pop("field_reviews")
        result, issue = self.parse(raw)
        self.assertIsNone(issue)
        self.assertNotIn("field_reviews", result)
        before = copy.deepcopy(result)
        rows = ar.field_assessments(result, self.task, self.plan["focus_fields"])
        self.assertEqual(rows[1]["status"], "not_assessed")
        self.assertIsNone(rows[1]["proposal"])
        self.assertEqual(rows[1]["questions"], [])
        self.assertEqual(result, before)

    def test_proposals_cannot_escape_selected_focus(self):
        self.result["proposals"][0]["field"] = "description"
        result, issue = self.parse()
        self.assertIsNone(result)
        self.assertIn("outside", issue)

    def test_invalid_review_status_questions_duplicates_and_fields_refuse(self):
        for change in ({"status": "finished"}, {"status": "proposed"}, {"questions": []}, {"field": "status"}):
            raw = copy.deepcopy(self.result)
            raw["field_reviews"][1].update(change)
            with self.subTest(change=change):
                self.assertIsNone(self.parse(raw)[0])
        raw = copy.deepcopy(self.result)
        raw["field_reviews"].append(raw["field_reviews"][0])
        self.assertIsNone(self.parse(raw)[0])

    def test_field_focus_defaults_and_validation(self):
        self.assertIn("criteria", ar.focus_fields(self.task))
        for selected in ([], ["status"], ["scope", "scope"], "scope"):
            with self.subTest(selected=selected), self.assertRaises(ValueError):
                ar.focus_fields(self.task, selected)

    def test_only_field_questions_are_inherited_not_unconfirmed_assessment_claims(self):
        result, _ = self.parse()
        summary = ar.review_summary(result, "run-example", "hash", [], [], [])
        self.assertEqual(summary["field_questions"], [{"field": "criteria", "questions": ["Which observable result is required?"]}])
        self.assertNotIn("field_reviews", summary)
        self.assertEqual(summary["adopted_changes"], [])

    def test_prompt_locks_field_focus_values_and_missing_information_contract(self):
        parts = agent_workflow.prompt_parts({"task": self.task}, {}, "investigate", {"brief": "", "read_sources": []}, "", self.plan["id"],
                                            custom_body="User body", focus_fields=self.plan["focus_fields"])
        self.assertEqual(parts["prompt_body"], "User body")
        for value in ("scope", "criteria", "Old scope", "needs_input", "field_reviews", "proposed", "no_change"):
            self.assertIn(value, parts["locked_prompt"])


if __name__ == "__main__":
    unittest.main()
