"""kanban.result.v2 parsing, v1 read compatibility and adoption provenance tests."""
import json
import math
import unittest

import agent_results as ar


def block(result, language="json"):
    return "Final report.\n```" + language + "\n" + json.dumps(result, ensure_ascii=False) + "\n```"


def v2_result(**changes):
    result = {
        "schema": "kanban.result.v2",
        "summary": "Implemented retry fix and verified it",
        "field_proposals": [
            {
                "field": "approach",
                "content": "Use a fresh export stream for each retry.",
                "reason": "Reusing the closed stream caused the second failure.",
                "evidence": ["static/js/export.mjs:142", "commit 4a91c2e"],
            },
            {
                "field": "description",
                "content": "本轮摘要：修复重试、补充测试并记录基准。",
                "reason": "Append a dated record above previous notes.",
                "evidence": ["tests/export.test.mjs"],
            },
        ],
        "artifacts": [
            {
                "kind": "commit", "subtype": "fix", "label": "Fix retry stream",
                "location": "4a91c2e", "summary": "Fresh stream per retry",
                "metrics": [], "tags": ["retry"], "attrs": {"risk": "low"},
            },
            {
                "kind": "benchmark", "subtype": "failure_rate", "label": "Benchmark run",
                "location": "benchmarks/retry.json", "summary": "failure_rate 8% -> 0%",
                "metrics": [{"name": "failure_rate", "value": 0, "unit": "ratio"},
                            {"name": "cases", "value": "3/3", "unit": ""}],
            },
        ],
        "evidence": ["static/js/export.mjs:142"],
        "open_questions": ["Should 20k projects be benchmarked?"],
    }
    result.update(changes)
    return result


class ResultContractTests(unittest.TestCase):
    def test_v2_valid_trailing_json_block_parses_multi_fields_and_artifacts(self):
        raw = v2_result()
        raw["field_proposals"][0]["before"] = "AGENT SUPPLIED BEFORE MUST BE IGNORED"
        parsed, issue = ar.parse_result(block(raw), "done")
        self.assertIsNone(issue)
        self.assertEqual(parsed["schema"], "kanban.result.v2")
        self.assertEqual([item["field"] for item in parsed["field_proposals"]], ["approach", "description"])
        self.assertNotIn("before", parsed["field_proposals"][0])
        self.assertEqual(parsed["artifacts"][0]["kind"], "commit")
        self.assertEqual(parsed["artifacts"][1]["metrics"][1]["value"], "3/3")
        self.assertEqual(parsed["artifacts"][0]["tags"], ["retry"])
        self.assertEqual(parsed["artifacts"][0]["attrs"], {"risk": "low"})
        self.assertIsNone(parsed["artifacts"][0]["raw_kind"])
        self.assertEqual(parsed["evidence"], ["static/js/export.mjs:142"])
        self.assertEqual(parsed["open_questions"], ["Should 20k projects be benchmarked?"])

    def test_v2_unknown_or_missing_artifact_kind_normalizes_to_other_with_raw_kind(self):
        raw = v2_result(artifacts=[
            {"kind": "screenshot", "label": "Visual check", "location": "img.png"},
            {"location": "notes.md"},
        ])
        parsed, issue = ar.parse_result(block(raw), "done")
        self.assertIsNone(issue)
        first, second = parsed["artifacts"]
        self.assertEqual(first["kind"], "other")
        self.assertEqual(first["raw_kind"], "screenshot")
        self.assertEqual(first["label"], "Visual check")
        self.assertEqual(second["kind"], "other")
        self.assertIsNone(second["raw_kind"])
        self.assertEqual(second["label"], "notes.md")
        self.assertEqual(second["metrics"], [])
        self.assertEqual(second["tags"], [])
        self.assertEqual(second["attrs"], {})

    def test_v2_rejects_class_dependency_duplicates_metrics_limits_and_missing_content(self):
        cases = [
            ("class", v2_result(field_proposals=[{"field": "class", "content": "decided", "reason": "r", "evidence": []}])),
            ("dependency", v2_result(field_proposals=[{"field": "dependency", "content": "x", "reason": "r", "evidence": []}])),
            ("duplicate", v2_result(field_proposals=[
                {"field": "scope", "content": "a", "reason": "r", "evidence": []},
                {"field": "scope", "content": "b", "reason": "r", "evidence": []},
            ])),
            ("empty", v2_result(field_proposals=[], artifacts=[])),
            ("metrics-nan", v2_result(artifacts=[{"kind": "metric", "label": "M", "metrics": [{"name": "x", "value": math.nan, "unit": "u"}]}])),
            ("metrics-list", v2_result(artifacts=[{"kind": "metric", "label": "M", "metrics": [{"name": "x", "value": [1]}]}])),
            ("attrs", v2_result(artifacts=[{"kind": "note", "label": "N", "attrs": {"nested": {"x": 1}}}])),
            ("label", v2_result(artifacts=[{"kind": "note", "label": 123, "location": ""}])),
            ("reason", v2_result(field_proposals=[{"field": "scope", "content": "a", "reason": " ", "evidence": []}])),
            ("title-long", v2_result(field_proposals=[{"field": "title", "content": "x" * 201, "reason": "r", "evidence": []}])),
            ("schema", v2_result(schema="kanban.result.v0")),
            ("summary", v2_result(summary="")),
            ("evidence", v2_result(evidence="not-a-list")),
        ]
        for label, raw in cases:
            with self.subTest(label=label):
                parsed, issue = ar.parse_result(block(raw), "done")
                self.assertIsNone(parsed)
                self.assertIn("Invalid kanban.result.v2", issue)
                self.assertIn("not adoptable", issue)
        parsed, issue = ar.parse_result(block(v2_result(field_proposals=[{"field": "class", "content": "x", "reason": "r", "evidence": []}])), "done")
        self.assertIn("field 'class' is human-only", issue)

    def test_parse_requires_done_trailing_block_and_valid_json(self):
        self.assertIsNone(ar.parse_result(block(v2_result()), "working")[0])
        for message in ("Ordinary report only", "Legacy\n```KANBAN_RESULT_V1\n{}\n```", ""):
            with self.subTest(message=message):
                parsed, issue = ar.parse_result(message, "done")
                self.assertIsNone(parsed)
                self.assertIn("not adoptable", issue)
        parsed, issue = ar.parse_result("```json\n{broken\n```", "done")
        self.assertIsNone(parsed)
        self.assertIn("Invalid", issue)

    def test_v1_is_read_only_compatible_and_maps_dependency_to_wait(self):
        raw = {
            "schema": "kanban.result.v1",
            "target_field": "dependency",
            "summary": "Old contract result",
            "content": "Need the billing export from Alex.",
            "evidence": ["thread:12"],
            "open_questions": ["Who owns the export?"],
        }
        parsed, issue = ar.parse_result(block(raw), "done")
        self.assertIsNone(issue)
        self.assertEqual(parsed["schema"], "kanban.result.v1")
        self.assertEqual(parsed["field_proposals"], [{
            "field": "wait",
            "content": "Need the billing export from Alex.",
            "reason": "",
            "evidence": ["thread:12"],
        }])
        self.assertEqual(parsed["artifacts"], [])
        self.assertEqual(parsed["evidence"], ["thread:12"])
        invalid = {**raw, "target_field": "status"}
        parsed, issue = ar.parse_result(block(invalid), "done")
        self.assertIsNone(parsed)
        self.assertIn("Invalid kanban.result.v1", issue)

    def test_agent_record_prepends_dated_run_entry(self):
        first = ar.agent_record("Old notes", "First finding", "run-1", "2026-04-14 10:20")
        self.assertTrue(first.startswith("### Agent result · 2026-04-14 10:20 · run-1\nFirst finding"))
        self.assertTrue(first.endswith("\n\nOld notes"))
        second = ar.agent_record(first, "Newer finding", "run-2", "2026-04-14 11:00")
        self.assertLess(second.index("run-2"), second.index("run-1"))
        self.assertLess(second.index("run-1"), second.index("Old notes"))

    def test_field_value_reads_root_checks_and_legacy_dependency_as_wait(self):
        task = {"title": "T", "description": "D", "checks": {"scope": "S", "when": "2026-12-30"}}
        self.assertEqual(ar.field_value(task, "description"), "D")
        self.assertEqual(ar.field_value(task, "scope"), "S")
        self.assertEqual(ar.field_value(task, "when"), "2026-12-30")
        self.assertEqual(ar.field_value(task, "missing"), "")
        self.assertEqual(ar.field_value({"checks": {"dependency": "Old dep"}}, "wait"), "Old dep")
        self.assertEqual(ar.field_value({"checks": {"dependency": "Old dep"}}, "dependency"), "Old dep")
        self.assertIn("wait", ar.TEXT_CHECKS)
        self.assertIn("when", ar.TEXT_CHECKS)
        self.assertNotIn("dependency", ar.TEXT_CHECKS)
        self.assertNotIn("class", ar.FIELDS)

    def test_normalize_decision_maps_legacy_v1_shapes(self):
        legacy = {"status": "adopted", "field": "description", "target_field": "description",
                  "result_hash": "hash", "at": "2026-12-29T10:00:00Z", "template_id": "old"}
        normalized = ar.normalize_decision(legacy)
        self.assertEqual(normalized["status"], "adopted")
        self.assertEqual(normalized["fields"]["description"]["status"], "adopted")
        self.assertEqual(normalized["fields"]["description"]["result_hash"], "hash")
        self.assertEqual(normalized["artifacts"], {})
        self.assertNotIn("field", normalized)
        dismissed = ar.normalize_decision({"status": "dismissed", "at": "t"})
        self.assertEqual(dismissed["status"], "dismissed")
        self.assertEqual(dismissed["fields"], {})
        self.assertEqual(dismissed["artifacts"], {})
        v2 = {"status": "partially_adopted", "fields": {"scope": {"status": "adopted"}},
              "artifacts": {"0": {"status": "dismissed"}}}
        self.assertEqual(ar.normalize_decision(v2)["fields"], v2["fields"])
        self.assertEqual(ar.decision_adopted_fields(normalized), ["description"])

    def test_adoption_index_collects_field_rows_and_ignores_review_rows(self):
        events = [
            {"entity_type": "task", "payload": {"field": "description"}, "metadata": {
                "agent_run_id": "run-1", "human_action": "adopt_result",
                "agent_template_id": "investigate", "agent_template_label": "Investigate task"},
             "time_text": "now"},
            {"entity_type": "task", "payload": {"field": "Agent result review"}, "metadata": {
                "agent_run_id": "run-1", "human_action": "review_result"}},
            {"entity_type": "task", "event_type": "artifact_adopted", "payload": {"field": "Artifact adopted"},
             "metadata": {"agent_run_id": "run-1", "human_action": "adopt_artifact"}},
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
