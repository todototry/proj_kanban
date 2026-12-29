"""Tracked Agent stage playbook templates: temp copies only, no real config writes."""
import copy
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from types import SimpleNamespace

from fastapi import HTTPException

import agent_workflow
import main


def make_request(headers=None):
    raw = {"host": "127.0.0.1:12345", "content-type": "application/json"}
    raw.update({key.lower(): value for key, value in (headers or {}).items()})
    return SimpleNamespace(headers=raw)


class AgentTemplateConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.config_dir = self.directory / "config"
        shutil.copytree(agent_workflow.DEFAULT_CONFIG.parent, self.config_dir)
        self.config_path = self.config_dir / "agent-prompts.json"
        self.original = agent_workflow.CONFIG_PATH
        agent_workflow.CONFIG_PATH = self.config_path

    def tearDown(self):
        agent_workflow.CONFIG_PATH = self.original
        self.temp.cleanup()

    def test_default_stage_playbook_templates_cover_contract(self):
        config = agent_workflow.load_config()
        self.assertEqual(config["version"], 2)
        self.assertEqual(config["result_schema"], "kanban.result.v2")
        by_id = {item["id"]: item for item in config["templates"]}
        self.assertEqual(set(by_id), {
            "clarify-value", "define-task", "start-development", "unblock-task",
            "verify-delivery", "investigate-task", "assess-risk",
        })
        expected = {
            "clarify-value": ("backlog", ["pain", "value", "description"], ["note"]),
            "define-task": ("defining", ["scope", "deliverable", "criteria", "who", "description"], ["note"]),
            "start-development": ("in_progress", ["approach", "find", "risk", "ship", "description"],
                                  ["commit", "file", "test_result", "benchmark"]),
            "unblock-task": ("blocked", ["stuck", "wait", "when", "next", "attention_note"], ["note", "link"]),
            "verify-delivery": ("delivering", ["verify", "fit", "next", "description"],
                                ["test_result", "benchmark", "report"]),
            "investigate-task": ("specialist", ["find", "risk", "description"], ["report", "file"]),
            "assess-risk": ("specialist", ["risk", "next"], ["report"]),
        }
        for template_id, (stage, fields, artifacts) in expected.items():
            item = by_id[template_id]
            self.assertEqual(item["stage"], stage)
            self.assertEqual(item["target_fields"], fields)
            self.assertEqual(item["expected_artifacts"], artifacts)
            self.assertTrue(item["objective"])
            self.assertTrue(item["hint"])
            self.assertTrue(item["prompt"])
            self.assertEqual(set(item), {
                "id", "label", "hint", "stage", "objective", "target_fields", "expected_artifacts", "prompt",
            })
            self.assertNotIn("class", item["target_fields"])
            self.assertNotIn("target_field", item)

    def test_prompt_renders_stage_objective_snapshot_fields_artifacts_and_v2_contract(self):
        context = {"project": "Board", "task": {
            "id": "t1", "title": "Fix export", "status": "in_progress", "priority": 1,
            "description": "Exports fail", "checks": {"scope": "Worker only", "risk": "Retry race", "wait": "Billing export"},
            "artifacts": [{"kind": "commit", "subtype": "fix", "label": "Fix retry", "location": "4a91c2e",
                           "metrics": []}],
        }}
        template = agent_workflow.template_by_id("start-development")
        prompt = agent_workflow.render_launch_prompt(context, template)
        self.assertTrue(prompt.startswith("## Request\n" + template["prompt"]))
        self.assertIn("## 阶段目标\n" + template["objective"], prompt)
        self.assertIn("## Task", prompt)
        self.assertIn("Task description: Exports fail", prompt)
        self.assertIn("Dependency: Billing export", prompt)
        self.assertIn("## Recent artifacts", prompt)
        self.assertIn("Fix retry", prompt)
        self.assertIn("## 期望处理的字段", prompt)
        self.assertIn("approach, find, risk, ship, description", prompt)
        self.assertIn("## 期望产物", prompt)
        self.assertIn("commit, file, test_result, benchmark", prompt)
        self.assertIn("## Output", prompt)
        self.assertIn('"schema": "kanban.result.v2"', prompt)
        self.assertIn('"field_proposals"', prompt)
        self.assertIn('"artifacts"', prompt)
        self.assertIn('"failure_rate"', prompt)
        self.assertNotIn('"schema": "kanban.result.v1"', prompt)
        self.assertNotIn(agent_workflow.PROMPT_FOOTER, prompt)
        composed = agent_workflow.compose_prompt("  Keep exact body  ")
        self.assertTrue(composed.startswith("  Keep exact body  "))
        self.assertTrue(composed.endswith(agent_workflow.DEFAULT_FOOTER + "\n"))
        custom = agent_workflow.compose_prompt("Prompt", "Custom editable footer.")
        self.assertEqual(custom, "Prompt\n\nCustom editable footer.\n")
        for phrase in ("worktree", "push", "merge", "deploy", "看板数据", "任务状态", "已验证", "未验证"):
            self.assertIn(phrase, agent_workflow.DEFAULT_FOOTER)

    def test_no_template_prompt_still_uses_v2_contract_and_contract_examples_use_first_two_fields(self):
        context = {"project": "Board", "task": {"id": "t1", "title": "Free", "status": "backlog", "description": "x"}}
        prompt = agent_workflow.render_launch_prompt(context, None)
        self.assertTrue(prompt.startswith("## Request\n"))
        self.assertIn('"schema": "kanban.result.v2"', prompt)
        self.assertIn("field_proposals", prompt)
        contract = agent_workflow.render_output_contract(["scope", "deliverable", "criteria"], ["note"])
        self.assertIn('"field": "scope"', contract)
        self.assertIn('"field": "deliverable"', contract)
        self.assertNotIn('"field": "criteria"', contract)
        self.assertIn('"kind": "commit"', contract)
        self.assertIn('"kind": "benchmark"', contract)
        self.assertIn('"metrics"', contract)

    def test_legacy_v1_template_file_is_normalized_in_memory_without_rewriting_file(self):
        legacy = {
            "version": 1,
            "result_schema": "kanban.result.v1",
            "footer": "Old footer.",
            "templates": [{
                "id": "scope", "label": "Clarify scope", "hint": "Sharpen scope.",
                "target_field": "scope", "prompt": "澄清 Scope。",
            }],
        }
        raw = json.dumps(legacy, ensure_ascii=False)
        self.config_path.write_text(raw, encoding="utf-8")
        config = agent_workflow.load_config()
        self.assertEqual(config["version"], 2)
        self.assertEqual(config["result_schema"], "kanban.result.v2")
        template = config["templates"][0]
        self.assertEqual(template, {
            "id": "scope", "label": "Clarify scope", "hint": "Sharpen scope.",
            "stage": "specialist", "objective": "Sharpen scope.",
            "target_fields": ["scope"], "expected_artifacts": ["note"], "prompt": "澄清 Scope。",
        })
        self.assertEqual(self.config_path.read_text(encoding="utf-8"), raw)
        # Explicit save upgrades the tracked file header to v2.
        saved = agent_workflow.save_config({"footer": "Old footer.", "templates": config["templates"]})
        self.assertEqual(saved["version"], 2)
        self.assertEqual(saved["result_schema"], "kanban.result.v2")
        on_disk = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.assertEqual(on_disk["version"], 2)
        self.assertEqual(on_disk["result_schema"], "kanban.result.v2")
        self.assertEqual(on_disk["templates"][0]["target_fields"], ["scope"])
        self.assertNotIn("target_field", on_disk["templates"][0])

    def test_save_round_trip_and_atomic_rejection(self):
        before = self.config_path.read_bytes()
        config = agent_workflow.load_config()
        payload = {"footer": "Configured footer.", "templates": [*config["templates"], {
            "id": "custom", "label": "Custom", "hint": "Hint", "stage": "specialist",
            "objective": "Custom objective", "target_fields": ["criteria"],
            "expected_artifacts": ["note"], "prompt": "Check criteria.",
        }]}
        saved = agent_workflow.save_config(payload)
        self.assertEqual(len(saved["templates"]), 8)
        self.assertEqual(saved["footer"], "Configured footer.")
        self.assertEqual(agent_workflow.load_config()["footer"], "Configured footer.")
        edited = copy.deepcopy(saved["templates"])
        edited[-1]["prompt"] = "Changed."
        agent_workflow.save_config({"templates": edited})
        self.assertEqual(agent_workflow.template_by_id("custom")["prompt"], "Changed.")
        after = self.config_path.read_bytes()
        base = {"id": "ok", "label": "L", "hint": "H", "stage": "defining", "objective": "O",
                "target_fields": ["scope"], "expected_artifacts": ["note"], "prompt": "P"}
        invalid_payloads = [
            {"version": 3, "templates": []},
            {"version": 2, "result_schema": "kanban.result.v1", "templates": []},
            {"templates": [{**base, "id": "Bad ID"}]},
            {"templates": [{**base, "stage": "archived"}]},
            {"templates": [{**base, "objective": ""}]},
            {"templates": [{**base, "target_fields": []}]},
            {"templates": [{**base, "target_fields": ["scope", "scope"]}]},
            {"templates": [{**base, "target_fields": ["class"]}]},
            {"templates": [{**base, "target_fields": ["status"]}]},
            {"templates": [{**base, "expected_artifacts": ["unknown-kind"]}]},
            {"templates": [{**base, "prompt": ""}]},
            {"templates": [{**base, "extra": 1}]},
            {"templates": [{**base, "id": "dup"}, {**base, "id": "dup"}]},
            {"templates": [], "unknown": True},
            {"footer": "   ", "templates": []},
        ]
        for invalid in invalid_payloads:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                agent_workflow.save_config(invalid)
        self.assertEqual(self.config_path.read_bytes(), after)
        with open(self.config_path, "w", encoding="utf-8") as stream:
            stream.write("{broken")
        with self.assertRaises(ValueError):
            agent_workflow.load_config()
        self.assertNotEqual(before, after)

    def test_crud_helpers_update_single_file(self):
        agent_workflow.delete_template("assess-risk")
        self.assertNotIn("assess-risk", {item["id"] for item in agent_workflow.load_config()["templates"]})
        added = agent_workflow.add_template({"id": "triage", "label": "Triage", "hint": "H",
                                             "stage": "specialist", "objective": "O",
                                             "target_fields": ["next"], "expected_artifacts": [],
                                             "prompt": "P"})
        self.assertIn("triage", {item["id"] for item in added["templates"]})
        updated = agent_workflow.update_template("triage", {"label": "Triage v2", "hint": "H",
                                                            "stage": "specialist", "objective": "O",
                                                            "target_fields": ["next"], "expected_artifacts": [],
                                                            "prompt": "P2"})
        self.assertEqual(next(item for item in updated["templates"] if item["id"] == "triage")["prompt"], "P2")
        with self.assertRaises(ValueError):
            agent_workflow.update_template("missing", {"label": "X", "hint": "H", "stage": "specialist",
                                                        "objective": "O", "target_fields": ["next"],
                                                        "expected_artifacts": [], "prompt": "P"})

    def test_api_round_trip_and_crud_are_origin_guarded(self):
        before = agent_workflow.public_config()
        result = main.agent_templates_get(make_request())
        self.assertEqual(result["version"], 2)
        self.assertEqual(result["result_schema"], "kanban.result.v2")
        self.assertIn("artifact_kinds", result)
        self.assertNotIn("projects", result)
        self.assertNotIn("phases", result)
        with self.assertRaises(HTTPException) as caught:
            main.agent_templates_get(make_request({"origin": "http://evil.example"}))
        self.assertEqual(caught.exception.status_code, 403)
        payload = {"footer": "API footer.", "templates": [{**before["templates"][0], "prompt": "API updated."}, *before["templates"][1:]]}
        updated = main.agent_templates_put(make_request(), payload)
        self.assertEqual(updated["templates"][0]["prompt"], "API updated.")
        self.assertEqual(updated["footer"], "API footer.")
        with self.assertRaises(HTTPException) as caught:
            main.agent_templates_put(make_request(), {"templates": [{
                "id": "x", "label": "X", "hint": "H", "stage": "defining", "objective": "O",
                "target_fields": ["not-a-field"], "expected_artifacts": [], "prompt": "P",
            }]})
        self.assertEqual(caught.exception.status_code, 400)
        created = main.agent_templates_create(make_request(), {
            "id": "via-api", "label": "Via API", "hint": "H", "stage": "specialist", "objective": "O",
            "target_fields": ["risk"], "expected_artifacts": ["report"], "prompt": "P",
        })
        self.assertIn("via-api", {item["id"] for item in created["templates"]})
        main.agent_template_update("via-api", make_request(), {
            "label": "Updated", "hint": "H2", "stage": "specialist", "objective": "O2",
            "target_fields": ["risk"], "expected_artifacts": [], "prompt": "P2",
        })
        main.agent_template_delete("via-api", make_request())
        self.assertNotIn("via-api", {item["id"] for item in agent_workflow.load_config()["templates"]})
        self.assertFalse(Path("config/agent-workflow.json").exists())


if __name__ == "__main__":
    unittest.main()
