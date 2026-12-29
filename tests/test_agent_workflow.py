"""Tracked Agent workflow config and API: temp copies only, no real config writes."""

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


class AgentWorkflowConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.config_dir = self.directory / "config"
        shutil.copytree(agent_workflow.DEFAULT_CONFIG.parent, self.config_dir)
        self.config_path = self.config_dir / "agent-workflow.json"
        self.original = agent_workflow.CONFIG_PATH
        agent_workflow.CONFIG_PATH = self.config_path

    def tearDown(self):
        agent_workflow.CONFIG_PATH = self.original
        self.temp.cleanup()

    def test_tracked_config_loads_three_phases_and_status_mapping(self):
        workflow = agent_workflow.load_workflow()
        self.assertEqual(set(workflow["phases"]), {"investigate", "enrich", "implement"})
        self.assertEqual(workflow["status_defaults"]["defining"], "enrich")
        self.assertEqual(workflow["status_defaults"]["in_progress"], "implement")
        self.assertEqual(workflow["status_defaults"]["delivering"], None)
        prompt = agent_workflow.build_prompt(
            {"task": {"title": "A task"}},
            {"verification": ["Run tests"], "run_instructions": "Use runtime"},
            "enrich",
            extra_instructions="Focus on acceptance evidence",
        )
        self.assertIn("仅进行只读分析", prompt)
        self.assertIn("Focus on acceptance evidence", prompt)
        self.assertIn("不得修改个人看板数据", prompt)
        self.assertIn("Run tests", prompt)

    def test_save_updates_manifest_and_markdown_without_touching_data_json(self):
        before = agent_workflow.public_workflow()
        before_digest = agent_workflow.workflow_digest()
        payload = {
            "policy": "新的策略\n\n用中文汇报。",
            "status_defaults": {**before["status_defaults"], "defining": "investigate", "backlog": "enrich"},
            "phases": {
                phase: {
                    "label": data["label"] + " X",
                    "purpose": data["purpose"] + " updated",
                    "prompt": data["prompt"] + "\n\n补充阶段要求。",
                }
                for phase, data in before["phases"].items()
            },
        }
        saved = agent_workflow.save_workflow(payload)
        self.assertEqual(saved["status_defaults"]["defining"], "investigate")
        self.assertEqual(saved["status_defaults"]["backlog"], "enrich")
        self.assertIn("补充阶段要求", (self.config_dir / "prompts/agent/enrich.md").read_text(encoding="utf-8"))
        self.assertIn("新的策略", (self.config_dir / "prompts/agent/policy.md").read_text(encoding="utf-8"))
        manifest = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["status_defaults"]["defining"], "investigate")
        # The digest changes with prompt content and matches the saved state.
        saved_digest = agent_workflow.workflow_digest()
        self.assertNotEqual(saved_digest, before_digest)
        self.assertEqual(saved_digest, agent_workflow.workflow_digest(agent_workflow.load_workflow()))
        self.assertEqual(saved["policy"], agent_workflow.public_workflow()["policy"])

    def test_invalid_workflow_updates_are_rejected_before_any_write(self):
        before = {path: path.read_bytes() for path in self.config_dir.rglob("*") if path.is_file()}
        public = agent_workflow.public_workflow()
        valid = {
            "policy": public["policy"],
            "status_defaults": public["status_defaults"],
            "phases": {phase: {k: item[k] for k in ("label", "purpose", "prompt")} for phase, item in public["phases"].items()},
        }
        cases = [
            {**valid, "policy": "   "},
            {**valid, "status_defaults": {**valid["status_defaults"], "in_progress": "missing"}},
            {**valid, "status_defaults": {"backlog": "investigate"}},
            {**valid, "phases": {"investigate": valid["phases"]["investigate"]}},
            {**valid, "phases": {**valid["phases"], "enrich": {**valid["phases"]["enrich"], "prompt": ""}}},
            {**valid, "unknown": True},
        ]
        for payload in cases:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                agent_workflow.save_workflow(payload)
        after = {path: path.read_bytes() for path in self.config_dir.rglob("*") if path.is_file()}
        self.assertEqual(after, before)
        with open(self.config_path, "w", encoding="utf-8") as stream:
            stream.write("{broken")
        with self.assertRaises(ValueError):
            agent_workflow.load_workflow()

    def test_config_path_escape_and_missing_prompt_refuse(self):
        manifest = json.loads(self.config_path.read_text(encoding="utf-8"))
        for value in ("../outside.md", "/etc/passwd", "", "prompts/agent/missing.md"):
            broken = copy.deepcopy(manifest)
            broken["phases"]["investigate"]["prompt_file"] = value
            self.config_path.write_text(json.dumps(broken), encoding="utf-8")
            with self.subTest(value=value), self.assertRaises(ValueError):
                agent_workflow.load_workflow()

    def test_api_round_trip_is_origin_guarded_and_returns_no_board_snapshot(self):
        before = agent_workflow.public_workflow()
        result = main.agent_workflow_get(make_request())
        self.assertEqual(result["status_defaults"], before["status_defaults"])
        self.assertNotIn("projects", result)
        with self.assertRaises(HTTPException) as caught:
            main.agent_workflow_get(make_request({"origin": "http://evil.example"}))
        self.assertEqual(caught.exception.status_code, 403)
        payload = {
            "policy": before["policy"] + "\n\nAPI policy update.",
            "status_defaults": before["status_defaults"],
            "phases": {phase: {k: item[k] for k in ("label", "purpose", "prompt")} for phase, item in before["phases"].items()},
        }
        updated = main.agent_workflow_put(make_request(), payload)
        self.assertIn("API policy update", updated["policy"])
        with self.assertRaises(HTTPException) as caught:
            main.agent_workflow_put(make_request({"origin": "http://evil.example"}), payload)
        self.assertEqual(caught.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
