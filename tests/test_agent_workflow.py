"""Tracked Agent template library: temp copies only, no real config writes."""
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

    def test_default_templates_cover_expected_fields_and_contract(self):
        config = agent_workflow.load_config()
        self.assertEqual(config["result_schema"], "kanban.result.v1")
        by_id = {item["id"]: item for item in config["templates"]}
        self.assertEqual(set(by_id), {"develop", "investigate", "scope", "risk", "next", "verify"})
        self.assertEqual(by_id["develop"]["label"], "Start development")
        self.assertEqual(by_id["develop"]["target_field"], "description")
        self.assertIn("开始开发当前任务", by_id["develop"]["prompt"])
        self.assertIn("kanban.result.v1", by_id["develop"]["prompt"])
        self.assertEqual(by_id["investigate"]["target_field"], "description")
        self.assertEqual(by_id["scope"]["target_field"], "scope")
        self.assertEqual(by_id["risk"]["target_field"], "risk")
        self.assertEqual(by_id["next"]["target_field"], "next")
        self.assertEqual(by_id["verify"]["target_field"], "verify")
        for item in config["templates"]:
            self.assertEqual(set(item), {"id", "label", "hint", "target_field", "prompt"})

    def test_prompt_renders_task_request_output_and_fixed_footer(self):
        context = {"project": "Board", "task": {
            "id": "t1", "title": "Fix export", "status": "in_progress", "priority": 1,
            "description": "Exports fail", "checks": {"scope": "Worker only", "risk": "Retry race"},
        }}
        template = agent_workflow.template_by_id("scope")
        prompt = agent_workflow.render_launch_prompt(context, template)
        self.assertTrue(prompt.startswith("## Request\n" + template["prompt"]))
        self.assertIn("## Task", prompt)
        self.assertIn("Task description: Exports fail", prompt)
        self.assertIn("Fix export", prompt)
        self.assertIn("Worker only", prompt)
        self.assertIn("## Output", prompt)
        self.assertIn('"schema": "kanban.result.v1"', prompt)
        self.assertIn('"target_field": "scope"', prompt)
        self.assertNotIn(agent_workflow.PROMPT_FOOTER, prompt)
        self.assertIn("footer", agent_workflow.load_config())
        composed = agent_workflow.compose_prompt("  Keep exact body  ")
        self.assertTrue(composed.startswith("  Keep exact body  "))
        self.assertTrue(composed.endswith(agent_workflow.DEFAULT_FOOTER + "\n"))
        custom = agent_workflow.compose_prompt("Prompt", "Custom editable footer.")
        self.assertEqual(custom, "Prompt\n\nCustom editable footer.\n")
        for phrase in ("worktree", "push", "merge", "deploy", "看板数据", "任务状态", "已验证", "未验证"):
            self.assertIn(phrase, agent_workflow.DEFAULT_FOOTER)

    def test_save_round_trip_and_atomic_rejection(self):
        before = self.config_path.read_bytes()
        config = agent_workflow.load_config()
        payload = {"footer": "Configured footer.", "templates": [*config["templates"], {
            "id": "custom", "label": "Custom", "hint": "Hint",
            "target_field": "criteria", "prompt": "Check criteria.",
        }]}
        saved = agent_workflow.save_config(payload)
        self.assertEqual(len(saved["templates"]), 7)
        self.assertEqual(saved["footer"], "Configured footer.")
        self.assertEqual(agent_workflow.load_config()["footer"], "Configured footer.")
        self.assertEqual(agent_workflow.default_config_file() if hasattr(agent_workflow, "default_config_file") else "config/agent-prompts.json", "config/agent-prompts.json")
        edited = copy.deepcopy(saved["templates"])
        edited[-1]["prompt"] = "Changed."
        agent_workflow.save_config({"templates": edited})
        self.assertEqual(agent_workflow.template_by_id("custom")["prompt"], "Changed.")
        # Invalid updates are rejected before writing.
        after = self.config_path.read_bytes()
        for invalid in (
            {"templates": [{"id": "Bad ID", "label": "L", "hint": "H", "target_field": "scope", "prompt": "P"}]},
            {"templates": [{"id": "ok", "label": "L", "hint": "H", "target_field": "status", "prompt": "P"}]},
            {"templates": [{"id": "ok", "label": "L", "hint": "H", "target_field": "scope", "prompt": ""}]},
            {"templates": [{"id": "ok", "label": "L", "hint": "H", "target_field": "scope", "prompt": "P", "extra": 1}]},
            {"templates": [{"id": "dup", "label": "L", "hint": "H", "target_field": "scope", "prompt": "P"},
                           {"id": "dup", "label": "L", "hint": "H", "target_field": "scope", "prompt": "P"}]},
            {"templates": [], "unknown": True},
            {"footer": "   ", "templates": []},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                agent_workflow.save_config(invalid)
        self.assertEqual(self.config_path.read_bytes(), after)
        with open(self.config_path, "w", encoding="utf-8") as stream:
            stream.write("{broken")
        with self.assertRaises(ValueError):
            agent_workflow.load_config()
        self.assertNotEqual(before, after)

    def test_crud_helpers_update_single_file(self):
        agent_workflow.delete_template("verify")
        self.assertNotIn("verify", {item["id"] for item in agent_workflow.load_config()["templates"]})
        added = agent_workflow.add_template({"id": "triage", "label": "Triage", "hint": "H",
                                             "target_field": "next", "prompt": "P"})
        self.assertIn("triage", {item["id"] for item in added["templates"]})
        updated = agent_workflow.update_template("triage", {"label": "Triage v2", "hint": "H", "target_field": "next", "prompt": "P2"})
        self.assertEqual(next(item for item in updated["templates"] if item["id"] == "triage")["prompt"], "P2")
        with self.assertRaises(ValueError):
            agent_workflow.update_template("missing", {"label": "X", "hint": "H", "target_field": "next", "prompt": "P"})

    def test_api_round_trip_and_crud_are_origin_guarded(self):
        before = agent_workflow.public_config()
        result = main.agent_templates_get(make_request())
        self.assertEqual(result["result_schema"], "kanban.result.v1")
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
            main.agent_templates_put(make_request(), {"templates": [{"id": "x", "label": "X", "hint": "H",
                                                                    "target_field": "not-a-field", "prompt": "P"}]})
        self.assertEqual(caught.exception.status_code, 400)
        created = main.agent_templates_create(make_request(), {"id": "via-api", "label": "Via API", "hint": "H",
                                                               "target_field": "risk", "prompt": "P"})
        self.assertIn("via-api", {item["id"] for item in created["templates"]})
        main.agent_template_update("via-api", make_request(), {"label": "Updated", "hint": "H2", "target_field": "risk", "prompt": "P2"})
        main.agent_template_delete("via-api", make_request())
        self.assertNotIn("via-api", {item["id"] for item in agent_workflow.load_config()["templates"]})
        self.assertFalse(Path("config/agent-workflow.json").exists())


if __name__ == "__main__":
    unittest.main()
