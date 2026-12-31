"""Server-side dispatch tests: no personal board, network, or real Orca mutation."""

import copy
import json
from pathlib import Path
import tempfile
import unittest
import uuid
from unittest.mock import patch
from types import SimpleNamespace

from fastapi import HTTPException

import agent_workflow
import main
import orca_dispatch as od


def make_request(headers=None):
    raw = {"host": "127.0.0.1:12345", "content-type": "application/json"}
    raw.update({key.lower(): value for key, value in (headers or {}).items()})
    return SimpleNamespace(headers=raw)


class FakeRunner:
    def __init__(self, root):
        self.root = str(Path(root).resolve())
        self.checkout = str((Path(root).resolve().parent / "kanban-worktree"))
        self.repo_id = "repo-test"
        self.commands = []
        self.branch = None
        self.ignored = True
        self.live_state = "working"
        self.entries = [{"kind": "message", "role": "assistant", "text": "Working report."}]
        self.last_message = "Working report."
        self.show_places = None
        self.fail_activate_ids = set()
        self.branches = set()
        self.path_branches = {}
        self.ref_commits = {}
        self.strict_refs = False
        self.defaults = [{"id": "opencode2", "name": "OpenCode 2", "default": True},
                         {"id": "codex", "name": "Codex", "default": False}]
        self.changed_files = [{"status": "M", "path": "parser.py", "additions": 2, "deletions": 1}]
        self.commits = [{"sha": "c" * 40, "short": "ccccccc", "subject": "Fix parser"}]

    def git(self, path, *args):
        self.commands.append(("git", str(path), *args))
        if args[:2] == ("-c", "core.hooksPath=/dev/null"):
            args = args[2:]
        if args == ("rev-parse", "--show-toplevel"):
            return 0, str(path), ""
        if args[:3] == ("check-ignore", "--quiet", "--"):
            return (0 if self.ignored else 1), "", ""
        if args[:2] == ("rev-parse", "--verify"):
            ref = args[2]
            if ref.endswith("^{commit}"):
                ref = ref[:-len("^{commit}")]
            if ref in self.ref_commits:
                return 0, self.ref_commits[ref], ""
            if self.strict_refs:
                return 128, "", "missing ref"
            return 0, "a" * 40, ""
        if args[:2] == ("show-ref", "--verify"):
            ref = args[-1]
            return (0 if ref.removeprefix("refs/heads/") in self.branches else 128), "", ""
        if args[:2] == ("worktree", "add"):
            if "-b" in args:
                self.branch = args[args.index("-b") + 1]
                self.checkout = args[-2]
            else:
                self.checkout = args[-2]
                self.branch = args[-1]
            self.branches.add(self.branch)
            self.path_branches[str(Path(self.checkout).resolve())] = self.branch
            Path(self.checkout).mkdir(parents=True, exist_ok=True)
            return 0, "", ""
        if args == ("symbolic-ref", "--short", "HEAD"):
            branch = self.path_branches.get(str(Path(path).resolve()), self.branch) or "task/test"
            return 0, branch, ""
        if args == ("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"):
            return 128, "", "fatal: no upstream configured for branch"
        if args[:2] == ("config", "--unset-all"):
            return 5, "", ""
        if "--git-common-dir" in args:
            return 0, self.root + "/.git", ""
        if args == ("diff", "--numstat", "a" * 40, "--"):
            return 0, "\n".join(f"{f['additions']}\t{f['deletions']}\t{f['path']}" for f in self.changed_files), ""
        if args[:1] == ("log",):
            return 0, "\n".join(f"{c['sha']}\t{c['short']}\t{c['subject']}" for c in self.commits), ""
        if args == ("status", "--porcelain=v1"):
            return 0, "", ""
        raise AssertionError(args)

    def orca(self, *args):
        self.commands.append(("orca", *args))
        if args[:2] == ("repo", "list"):
            return {"ok": True, "result": {"repos": [{"id": self.repo_id, "path": self.root,
                     "displayName": "Test", "kind": "git"}]}}
        if args[:2] == ("agent", "installed"):
            return {"ok": True, "result": {"agents": self.defaults}}
        if args[:2] == ("worktree", "show"):
            return {"ok": True, "result": {"worktree": {"id": self.repo_id + "::" + self.checkout, "path": self.checkout}}}
        if args[:2] == ("agent", "launch"):
            return {"ok": True, "result": {"launch": {
                "outcome": {"kind": "structured", "handle": "orca_session_id:session-1"},
                "prompt": {"outcome": "journaled"}, "receipt": {"detail": "chat launched"}}}}
        if args[:2] == ("agent", "list"):
            return {"ok": True, "result": {"agents": [{
                "orcaSessionId": "session-1", "kind": "chat", "agent": "opencode2",
                "state": self.live_state, "worktreeId": self.repo_id + "::" + self.checkout,
                "title": "Task", "lastAssistantMessage": self.last_message, "updatedAt": 123}]}}
        if args[:2] == ("agent", "read"):
            return {"ok": True, "result": {"orcaSessionId": "session-1", "kind": "chat", "state": self.live_state,
                     "entries": self.entries}}
        if args[:2] == ("agent", "show"):
            places = self.show_places if self.show_places is not None else [{"worktreeId": self.repo_id + "::" + self.checkout}]
            return {"ok": True, "result": {"orcaSessionId": "session-1", "kind": "chat", "places": places}}
        if args[:2] == ("worktree", "activate"):
            if args[-1] in self.fail_activate_ids or args[-1].replace("id:", "") in self.fail_activate_ids:
                raise od.Refusal("worktree not found")
            return {"ok": True, "result": {"activated": True, "worktree": args[-1]}}
        if args[:2] == ("terminal", "switch"):
            return {"ok": True, "result": {"switched": True, "terminal": args[-1]}}
        raise AssertionError(args)


def valid_result(**changes):
    result = {
        "schema": "kanban.result.v1",
        "target_field": "description",
        "summary": "Parser behavior confirmed",
        "content": "Parser reads the input and rejects empty values.",
        "evidence": ["parser.py:12", "commit ccccccc"],
        "open_questions": ["Which input shape should be supported?"],
    }
    result.update(changes)
    return result




def v2_result(**changes):
    result = {
        "schema": "kanban.result.v2",
        "summary": "Implemented retry fix and verified it",
        "field_proposals": [
            {"field": "approach", "content": "Use a fresh export stream per retry.", "reason": "Avoid closed stream reuse.",
             "evidence": ["parser.py:12", "commit ccccccc"]},
            {"field": "description", "content": "本轮摘要：修复重试、补充测试并记录基准。", "reason": "Append record.",
             "evidence": ["tests/test_parser.py"]},
        ],
        "artifacts": [
            {"kind": "commit", "subtype": "fix", "label": "Fix retry", "location": "ccccccc",
             "summary": "Fresh stream per retry", "metrics": [], "tags": ["retry"], "attrs": {"risk": "low"}},
            {"kind": "benchmark", "subtype": "failure_rate", "label": "Benchmark run",
             "location": "benchmarks/retry.json", "summary": "failure_rate 0",
             "metrics": [{"name": "failure_rate", "value": 0, "unit": "ratio"}]},
            {"kind": "screenshot", "label": "Unexpected visual", "location": "tmp/shot.png",
             "summary": "Unknown kind fallback", "metrics": []},
        ],
        "evidence": ["parser.py:12"],
        "open_questions": ["Should 20k projects be benchmarked?"],
    }
    result.update(changes)
    return result


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = self.directory / "data.json"
        main.BACKUP_DIR = self.directory / "backups"
        self.repo = self.directory / "repo"
        self.repo.mkdir()
        self.task = {
            "id": "t1", "title": "A scoped change", "status": "in_progress", "priority": 1,
            "description": "Literal $(do-not-execute) task", "attention_action": "none",
            "checks": {"class": "decided", "who": "Owner", "scope": "Only the parser",
                       "deliverable": "A tested parser", "criteria": "Regression test passes"},
        }
        self.data = {"settings": dict(main.DEFAULT_SETTINGS), "projects": [
            {"id": "p1", "name": "Project", "tasks": [copy.deepcopy(self.task)],
             "plate": {"closed": False, "entries": [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}]},
             "execution": {"targets": [{"key": "repo_one", "name": "Service", "aliases": ["CPS"], "path": str(self.repo),
                                        "environment": "local", "base_branch": None, "run_instructions": "Run tests",
                                        "verification": ["Run unit tests"], "productive_branches": []}],
                           "default_target": "repo_one", "agent": None, "model": None, "effort": None}}]}
        self.write()
        self.runner = FakeRunner(self.repo)
        self.patcher = patch.object(od, "Runner", return_value=self.runner)
        self.patcher.start()
        self.req = make_request()

    def tearDown(self):
        self.patcher.stop()
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def write(self):
        main.DATA_PATH.write_text(json.dumps(self.data), encoding="utf-8")

    def options(self, task_id="t1"):
        return main.dispatch_options(task_id, self.req)

    def prepare(self, task_id="t1", **body):
        return main.dispatch_prepare(task_id, main.DispatchPrepare(**body), self.req)

    def approve(self, plan):
        return main.dispatch_approve(plan["id"], self.req, {"prompt_hash": plan["prompt_hash"], "input_hash": plan["input_hash"]})

    def completed_result(self, result=None, **changes):
        plan = self.prepare(template_id="investigate-task")["plan"]
        run = self.approve(plan)["run"]
        payload = valid_result(**(result or {}))
        self.runner.live_state = "done"
        self.runner.entries = [{"kind": "message", "role": "assistant",
                                "text": "Final report.\n```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```"}]
        return plan, run, main.dispatch_run_detail(run["id"], self.req)

    def completed_v2_result(self, result=None, template_id="start-development", **changes):
        plan = self.prepare(template_id=template_id, name="v2-" + uuid.uuid4().hex[:6])["plan"]
        run = self.approve(plan)["run"]
        payload = v2_result(**(result or {}))
        self.runner.live_state = "done"
        self.runner.entries = [{"kind": "message", "role": "assistant",
                                "text": "Final report.\n```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```"}]
        return plan, run, main.dispatch_run_detail(run["id"], self.req)

    def test_options_have_templates_snapshot_footer_and_no_phase_gates(self):
        before = copy.deepcopy(main.read_state())
        result = self.options()
        self.assertTrue(result["in_today"])
        self.assertEqual(result["selected_target"], "repo_one")
        self.assertEqual(result["default_agent"], "opencode2")
        self.assertEqual(result["suggested_name"], "a-scoped-change")
        self.assertIn("## Task", result["task_snapshot"])
        self.assertIn("A scoped change", result["task_snapshot"])
        self.assertIn("Task description: Literal $(do-not-execute) task", result["task_snapshot"])
        self.assertIn("Only the parser", result["task_snapshot"])
        self.assertIn("worktree", result["prompt_footer"])
        self.assertEqual(result["prompt_footer"], agent_workflow.load_config()["footer"])
        self.assertTrue(result["default_prompt"].startswith("## Request\n"))
        self.assertIn("Task description: Literal $(do-not-execute) task", result["default_prompt"])
        self.assertEqual(result["result_schema"], "kanban.result.v2")
        self.assertEqual(result["task_status"], "in_progress")
        self.assertEqual(result["template_recommendation"], "start-development")
        self.assertTrue(any(template["stage"] == "in_progress" for template in result["templates"]))
        self.assertEqual({item["id"] for item in result["templates"]}, {"clarify-value", "define-task", "start-development", "unblock-task", "verify-delivery", "investigate-task", "assess-risk"})
        for removed in ("phases", "readiness", "recommended_phase", "recommended_mode", "mapped_phase", "status_defaults", "focus_fields"):
            self.assertNotIn(removed, result)
        self.assertEqual(main.read_state(), before)

    def test_no_status_or_readiness_gate_blocks_preparation(self):
        for status, checks in (("backlog", {}), ("defining", {}), ("blocked", {}), ("delivering", {})):
            self.data["projects"][0]["tasks"][0]["status"] = status
            self.data["projects"][0]["tasks"][0]["checks"] = checks
            self.write()
            with self.subTest(status=status):
                plan = self.prepare(name="status-" + status)["plan"]
                self.assertNotIn("mode", plan)
                self.assertNotIn("phase", plan)
                self.assertTrue(any("incomplete" in hint or "delivered" in hint.lower() for hint in self.options()["task_hints"]))

    def test_today_gate_remains_required_for_prepare_and_approve(self):
        self.data["projects"][0]["plate"]["entries"] = []
        self.write()
        self.assertFalse(self.options()["in_today"])
        with self.assertRaises(HTTPException) as caught:
            self.prepare()
        self.assertIn("Today", caught.exception.detail)
        self.data["projects"][0]["plate"]["entries"] = [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}]
        self.write()
        plan = self.prepare()["plan"]
        self.data["projects"][0]["plate"]["entries"] = []
        self.write()
        with self.assertRaises(HTTPException) as caught:
            self.approve(plan)
        self.assertIn("Today", caught.exception.detail)

    def test_prompt_is_exact_edited_complete_prompt_and_exact_send(self):
        body = "  Custom complete prompt: check parser.\n\nCustom footer.\n"
        plan = self.prepare(template_id="define-task", prompt=body, footer="Custom footer.")["plan"]
        self.assertEqual(plan["prompt_body"], body)
        self.assertEqual(plan["prompt"], body)
        self.assertEqual(plan["prompt_footer"], "Custom footer.")
        self.assertEqual(plan["template_id"], "define-task")
        self.assertEqual(plan["template_label"], "Define task")
        self.assertNotIn("mode", plan)
        self.assertNotIn("phase", plan)
        self.assertNotIn("workflow_hash", plan)
        run = self.approve(plan)["run"]
        launch = next(c for c in self.runner.commands if c[:3] == ("orca", "agent", "launch"))
        self.assertEqual(launch[launch.index("--prompt") + 1], plan["prompt"])
        self.assertEqual(run["prompt"], plan["prompt"])
        self.assertEqual(run["template_id"], "define-task")

    def test_default_prompt_renders_template_when_prompt_omitted(self):
        plan = self.prepare(template_id="investigate-task")["plan"]
        self.assertTrue(plan["prompt"].startswith("## Request\n只做调查不改代码"))
        self.assertIn("## Task", plan["prompt"])
        self.assertIn("Task description: Literal $(do-not-execute) task", plan["prompt"])
        self.assertIn("## Output", plan["prompt"])
        self.assertIn('"schema": "kanban.result.v2"', plan["prompt"])
        self.assertIn("## 阶段目标", plan["prompt"])
        self.assertIn("find, risk, description", plan["prompt"])
        self.assertEqual(plan["prompt_footer"], agent_workflow.load_config()["footer"])
        self.assertTrue(plan["prompt"].endswith(plan["prompt_footer"] + "\n"))

    def test_footer_is_config_and_complete_prompt_contains_it(self):
        plan = self.prepare(prompt="Prompt body\n\nCustom footer for this launch.\n", footer="Custom footer for this launch.")["plan"]
        self.assertEqual(plan["prompt_footer"], "Custom footer for this launch.")
        self.assertEqual(plan["prompt"], "Prompt body\n\nCustom footer for this launch.\n")
        with self.assertRaises(HTTPException):
            self.prepare(prompt="Prompt body", footer="   ")
        temp = tempfile.TemporaryDirectory()
        try:
            config_path = Path(temp.name) / "agent-prompts.json"
            config_path.write_bytes(agent_workflow.DEFAULT_CONFIG.read_bytes())
            with patch.object(agent_workflow, "CONFIG_PATH", config_path):
                config = agent_workflow.load_config()
                agent_workflow.save_config({"footer": "Global edited footer.", "templates": config["templates"]})
                options = self.options()
                self.assertEqual(options["prompt_footer"], "Global edited footer.")
                default_plan = self.prepare(name="footer-default")["plan"]
                self.assertTrue(default_plan["prompt"].endswith("Global edited footer.\n"))
                self.assertEqual(default_plan["prompt_footer"], "Global edited footer.")
        finally:
            temp.cleanup()
        with self.assertRaises(HTTPException):
            self.prepare(template_id="missing-template")

    def test_invalid_prompts_are_rejected_and_tampering_refused(self):
        for invalid in ("", " ", "\0", "x" * 100_001):
            with self.subTest(invalid=invalid[:10]), self.assertRaises(HTTPException):
                self.prepare(prompt=invalid)
        plan = self.prepare(prompt="User body")["plan"]
        plan["prompt_body"] = "Tampered"
        od.atomic_json(main.dispatch_directory() / "plans" / (plan["id"] + ".json"), {"plan": plan, "hash": od.digest(plan)})
        with self.assertRaises(HTTPException) as caught:
            self.approve(plan)
        self.assertIn("prompt changed", caught.exception.detail)

    def test_template_changes_do_not_alter_prepared_or_historical_run_prompt(self):
        temp = tempfile.TemporaryDirectory()
        try:
            config_dir = Path(temp.name) / "config"
            config_dir.mkdir()
            config_path = config_dir / "agent-prompts.json"
            config_path.write_bytes(agent_workflow.DEFAULT_CONFIG.read_bytes())
            with patch.object(agent_workflow, "CONFIG_PATH", config_path):
                plan = self.prepare(template_id="investigate-task")["plan"]
                run = self.approve(plan)["run"]
                self.runner.live_state = "done"
                self.runner.entries = [{"kind": "message", "role": "assistant", "text": "old report"}]
                detail = main.dispatch_run_detail(run["id"], self.req)
                config = agent_workflow.load_config()
                templates = config["templates"]
                next(item for item in templates if item["id"] == "investigate-task")["prompt"] = "Changed for future only."
                agent_workflow.save_config({"templates": templates})
                self.assertIn("只做调查不改代码", plan["prompt"])
                again = main.dispatch_run_detail(run["id"], self.req)
                self.assertEqual(again["prompt"], detail["prompt"])
                self.assertEqual(again["template_id"], "investigate-task")
                future = self.prepare(template_id="investigate-task")["plan"]
                self.assertIn("Changed for future only.", future["prompt"])
        finally:
            temp.cleanup()

    def test_prepare_is_read_only_until_approve_and_keeps_worktree_paths(self):
        before = copy.deepcopy(main.read_state())
        plan = self.prepare()["plan"]
        self.assertRegex(plan["id"], r"^plan-a-scoped-change-[0-9a-f]{8}$")
        self.assertEqual(plan["branch"], "task/a-scoped-change-t1")
        self.assertEqual(plan["worktree_state"], "create")
        self.assertEqual(plan["worktree_path"], str((self.repo / ".worktrees" / plan["branch"]).resolve()))
        self.assertNotIn("mode", plan)
        self.assertEqual(main.read_state(), before)
        run = self.approve(plan)["run"]
        self.assertIn("A scoped change", plan["prompt"])
        self.assertEqual(run["state"], "launched")
        self.assertEqual(run["worktree_path"], plan["worktree_path"])
        self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["status"], "in_progress")

    def test_run_detail_shows_required_metadata_changes_and_output(self):
        plan, run, detail = self.completed_result()
        for key in ("prompt", "worktree_path", "branch", "base_commit", "agent", "agent_model",
                    "template_id", "template_label", "created_at", "updated_at", "changes", "changed_files", "commits"):
            self.assertIn(key, detail)
        self.assertEqual(detail["template_id"], "investigate-task")
        self.assertEqual(detail["template_label"], "Investigate task")
        self.assertEqual(detail["base_commit"], plan["base_commit"])
        self.assertEqual(detail["changed_files"][0]["path"], "parser.py")
        self.assertEqual(detail["commits"][0]["short"], "ccccccc")
        self.assertEqual(detail["live"]["state"], "done")
        self.assertEqual(detail["final_message"], self.runner.entries[0]["text"])

    def test_result_parse_success_and_failure_are_explicit(self):
        plan, run, detail = self.completed_result()
        result = detail["structured_result"]
        self.assertEqual(result["field_proposals"][0]["field"], "description")
        self.assertEqual(result["summary"], "Parser behavior confirmed")
        self.assertEqual(result["before"], "Literal $(do-not-execute) task")
        self.assertEqual(result["field_proposals"][0]["content"], "Parser reads the input and rejects empty values.")
        self.assertEqual(detail["result_issue"], None)
        self.assertTrue(detail["result_parsed"])
        self.assertTrue(detail["result_adoptable"])
        self.assertTrue(detail["result_hash"])
        # Malformed or missing block is ordinary report, not adoptable.
        self.runner.entries = [{"kind": "message", "role": "assistant", "text": "Only prose report"}]
        failed = main.dispatch_run_detail(run["id"], self.req)
        self.assertIsNone(failed["structured_result"])
        self.assertIn("not adoptable", failed["result_issue"])
        self.assertFalse(failed["result_adoptable"])
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt(run["id"], self.req, None)
        self.assertEqual(caught.exception.status_code, 409)

    def test_wrong_schema_and_invalid_returned_target_field_are_not_adoptable(self):
        for label, raw in (("schema", valid_result(schema="other")), ("field", valid_result(target_field="status"))):
            with self.subTest(label=label):
                plan = self.prepare(name="invalid-" + label)["plan"]
                run = self.approve(plan)["run"]
                self.runner.live_state = "done"
                self.runner.entries = [{"kind": "message", "role": "assistant",
                                        "text": "Report.\n```json\n" + json.dumps(raw) + "\n```"}]
                detail = main.dispatch_run_detail(run["id"], self.req)
                self.assertIsNone(detail["structured_result"])
                self.assertIn("Invalid", detail["result_issue"])
                if label == "field":
                    self.assertIn("Invalid kanban.result.v1", detail["result_issue"])
                self.assertFalse(detail["result_adoptable"])

    def test_final_returned_target_field_wins_when_whitelisted(self):
        plan = self.prepare(template_id="define-task")["plan"]
        run = self.approve(plan)["run"]
        self.runner.live_state = "done"
        result = valid_result(target_field="criteria", content="Regression suite passes.")
        self.runner.entries = [{"kind": "message", "role": "assistant", "text": "Report.\n```json\n" + json.dumps(result) + "\n```"}]
        detail = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(detail["structured_result"]["field_proposals"][0]["field"], "criteria")
        adopted = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        task = adopted["projects"][0]["tasks"][0]
        self.assertEqual(task["checks"]["criteria"], "Regression suite passes.")
        self.assertEqual(task["description"], "Literal $(do-not-execute) task")

    def test_adopt_updates_field_atomically_with_history_run_and_template(self):
        _, run, detail = self.completed_result()
        before = main.read_state()
        data = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        task = data["projects"][0]["tasks"][0]
        description = task["description"]
        self.assertTrue(description.startswith("### Agent result · "))
        self.assertIn(run["id"], description.splitlines()[0])
        self.assertIn("Parser reads the input and rejects empty values.", description)
        self.assertTrue(description.endswith("\n\nLiteral $(do-not-execute) task"))
        self.assertEqual(task["checks"], before["projects"][0]["tasks"][0]["checks"])
        self.assertEqual(task["status"], before["projects"][0]["tasks"][0]["status"])
        self.assertEqual(data["projects"][0]["plate"], before["projects"][0]["plate"])
        event = next(row for row in task["action_log"] if row["field_name"] == "description")
        self.assertEqual(event["origin_state"], "Literal $(do-not-execute) task")
        self.assertEqual(event["new_state"], description)
        self.assertEqual(event["agent_run_id"], run["id"])
        self.assertEqual(event["agent_template_id"], "investigate-task")
        self.assertEqual(event["agent_template_label"], "Investigate task")
        self.assertEqual(event["human_action"], "adopt_result")
        self.assertEqual(event["source"], "agent_result")
        self.assertEqual(event["change_kind"], "agent_result")
        self.assertEqual(event["result_summary"], "Parser behavior confirmed")
        self.assertEqual(event["evidence"], ["parser.py:12", "commit ccccccc"])
        self.assertTrue(event["timestamp"])
        listed = main.dispatch_runs(self.req, task_id="t1")["runs"][0]
        self.assertEqual(listed["decision_status"], "adopted")
        self.assertEqual(listed["adopted_fields"], ["description"])
        adopted_detail = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(adopted_detail["decision_status"], "adopted")
        self.assertFalse(adopted_detail["result_adoptable"])

    def test_repeated_description_adoptions_prepend_newest_record_first(self):
        _, first, first_detail = self.completed_result()
        main.dispatch_adopt(first["id"], self.req, main.DispatchAdopt(result_hash=first_detail["result_hash"]))
        self.runner.live_state = "done"
        _, second, second_detail = self.completed_result()
        adopted = main.dispatch_adopt(second["id"], self.req, main.DispatchAdopt(result_hash=second_detail["result_hash"]))
        description = adopted["projects"][0]["tasks"][0]["description"]
        self.assertLess(description.index(second["id"]), description.index(first["id"]))
        self.assertLess(description.index(first["id"]), description.index("Literal $(do-not-execute) task"))

    def test_description_input_has_no_length_limit(self):
        long_text = "Long task context line\n" * 1000
        self.assertGreater(len(long_text), 4000)
        patched = main.patch_task("t1", main.TaskPatch(description=long_text))
        self.assertEqual(patched["projects"][0]["tasks"][0]["description"], long_text.strip())
        created = main.create_task(main.TaskIn(project_id="p1", title="Long description task", description=long_text))
        created_task = next(task for task in created["projects"][0]["tasks"] if task["title"] == "Long description task")
        self.assertEqual(created_task["description"], long_text.strip())

    def test_dismiss_keeps_run_and_does_not_change_task(self):
        _, run, detail = self.completed_result()
        before = main.read_state()
        response = main.dispatch_dismiss(run["id"], self.req)
        self.assertEqual(response["run"]["decision"]["status"], "dismissed")
        self.assertEqual(main.read_state(), before)
        detail = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(detail["decision_status"], "dismissed")
        self.assertEqual(detail["adopted_fields"], [])
        self.assertFalse(detail["result_adoptable"])
        self.assertIsNotNone(detail["structured_result"])

    def test_adopt_conflict_marks_conflict_without_overwriting_and_allows_dismiss(self):
        _, run, detail = self.completed_result()
        main.patch_task("t1", main.TaskPatch(description="User edited description", title="New title"))
        adopted = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        task = adopted["projects"][0]["tasks"][0]
        self.assertEqual(task["description"], "User edited description")
        after = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(after["decision_status"], "partially_adopted")
        self.assertEqual(after["decision"]["fields"]["description"]["status"], "conflict")
        self.assertEqual(after["decision"]["fields"]["description"]["reason"], "changed_since_launch")
        self.assertFalse(after["result_adoptable"])
        # Already decided: dismiss is 409, adopt same selection idempotent, different selection 409.
        same = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        self.assertEqual(same["projects"][0]["tasks"][0]["description"], "User edited description")
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"], fields=[], artifacts=[]))
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_dismiss(run["id"], self.req)
        self.assertEqual(caught.exception.status_code, 409)

    def test_adopt_requires_matching_result_hash_and_unknown_run(self):
        _, run, detail = self.completed_result()
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash="0" * 64))
        self.assertEqual(caught.exception.status_code, 409)
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt("run-missing", self.req, None)
        self.assertEqual(caught.exception.status_code, 404)

    def test_failed_board_save_does_not_publish_decision_to_ledger(self):
        _, run, detail = self.completed_result()
        before = main.DATA_PATH.read_bytes()
        stored_before = copy.deepcopy(od.get_run_record(main.dispatch_directory(), run["id"]))
        with patch.object(main, "save_unlocked", side_effect=OSError("Synthetic disk failure")), self.assertRaises(OSError):
            main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(od.get_run_record(main.dispatch_directory(), run["id"]), stored_before)

    def test_split_history_keeps_adoption_source_and_no_history_arrays_in_state(self):
        import history_migration
        import json_store
        data, history, _ = history_migration.migrate(main.read_state())
        json_store.JsonStore(main.DATA_PATH).commit(data, history)
        _, run, detail = self.completed_result()
        main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        task = main.read_state()["projects"][0]["tasks"][0]
        self.assertNotIn("action_log", task)
        _, history = json_store.JsonStore(main.DATA_PATH).load()
        event = next(e for e in history["events"] if e["payload"].get("field") == "description")
        self.assertEqual(event["metadata"]["agent_run_id"], run["id"])
        self.assertEqual(event["metadata"]["agent_template_id"], "investigate-task")
        self.assertEqual(event["metadata"]["agent_template_label"], "Investigate task")
        self.assertEqual(event["metadata"]["human_action"], "adopt_result")
        self.assertEqual(event["metadata"]["evidence"], ["parser.py:12", "commit ccccccc"])
        self.assertTrue(event["payload"]["after"].startswith("### Agent result · "))
        self.assertIn(run["id"], event["payload"]["after"].splitlines()[0])
        self.assertEqual(task["description"], event["payload"]["after"])

    def test_history_navigation_adoption_list_and_http_origin_contract(self):
        from fastapi.testclient import TestClient
        _, run, detail = self.completed_result()
        client = TestClient(main.app)
        path = f'/api/dispatch/runs/{run["id"]}/adopt'
        body = {"result_hash": detail["result_hash"]}
        self.assertEqual(client.post(path, json=body, headers={"Origin": "https://outside.invalid"}).status_code, 403)
        response = client.post(path, json=body)
        self.assertEqual(response.status_code, 200)
        adopted_description = response.json()["projects"][0]["tasks"][0]["description"]
        self.assertTrue(adopted_description.startswith("### Agent result · "))
        self.assertIn(run["id"], adopted_description.splitlines()[0])
        self.assertIn("Parser reads the input and rejects empty values.", adopted_description)
        detail = client.get(f'/api/dispatch/runs/{run["id"]}').json()
        self.assertEqual(detail["decision_status"], "adopted")
        self.assertEqual(detail["adopted_fields"], ["description"])
        runs = client.get('/api/dispatch/runs?task_id=t1').json()
        self.assertEqual(runs["runs"][0]["decision_status"], "adopted")
        self.assertEqual(runs["runs"][0]["template_id"], "investigate-task")
        self.assertEqual(client.post(f'/api/dispatch/runs/{run["id"]}/dismiss', json={}).status_code, 409)

    def test_old_historical_runs_stay_readable_without_conversion(self):
        directory = main.dispatch_directory()
        old_plan = {"version": 1, "id": "plan-old-12345678", "project_id": "p1", "task_id": "t1",
                    "context": {"task": self.task}, "mode": "investigate", "phase": "investigate"}
        od.atomic_json(directory / "plans" / "plan-old-12345678.json", {"hash": od.digest(old_plan), "plan": old_plan})
        od.atomic_json(directory / "ledger.json", {"version": 1, "runs": [{
            "id": "run-old", "plan_id": "plan-old-12345678", "project_id": "p1", "task_id": "t1",
            "task_title": "A scoped change", "mode": "investigate", "phase": "investigate",
            "operation_type": "read_only", "state": "launched", "agent": "opencode2",
            "created_at": "2026-01-01T00:00:00+00:00", "prompt": "old prompt",
            "final_state": "done",
            "final_message": "Legacy report\n```KANBAN_RESULT_V1\n{}\n```",
        }]})
        listed = main.dispatch_runs(self.req, task_id="t1")["runs"][0]
        self.assertEqual(listed["id"], "run-old")
        detail = main.dispatch_run_detail("run-old", self.req)
        self.assertTrue(detail["legacy"])
        self.assertIsNone(detail["structured_result"])
        self.assertIn("Legacy", detail["result_issue"])
        self.assertNotIn("next_round", detail)
        self.assertEqual(detail["prompt"], "old prompt")
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt("run-old", self.req, None)
        self.assertEqual(caught.exception.status_code, 409)

    def test_plan_freezes_playbook_snapshot_and_v2_prompt(self):
        plan = self.prepare(template_id="start-development")["plan"]
        self.assertEqual(plan["template_stage"], "in_progress")
        self.assertEqual(plan["template_objective"], "完成已约定的实现并验证结果")
        self.assertEqual(plan["target_fields"], ["approach", "find", "risk", "ship", "description"])
        self.assertEqual(plan["expected_artifacts"], ["commit", "file", "test_result", "benchmark"])
        self.assertEqual(plan["result_schema"], "kanban.result.v2")
        self.assertIn("## 阶段目标", plan["prompt"])
        self.assertIn("approach, find, risk, ship, description", plan["prompt"])
        self.assertIn("commit, file, test_result, benchmark", plan["prompt"])
        self.assertIn('"schema": "kanban.result.v2"', plan["prompt"])
        run = self.approve(plan)["run"]
        self.assertEqual(run["template_stage"], "in_progress")
        self.assertEqual(run["target_fields"], plan["target_fields"])
        self.assertEqual(run["expected_artifacts"], plan["expected_artifacts"])
        # Freezing a template snapshot with no template still records empty lists.
        no_template = self.prepare(name="no-template")["plan"]
        self.assertIsNone(no_template["template_id"])
        self.assertIsNone(no_template["template_stage"])
        self.assertEqual(no_template["target_fields"], [])
        self.assertEqual(no_template["expected_artifacts"], [])
        self.assertIn('"schema": "kanban.result.v2"', no_template["prompt"])

    def test_v2_detail_read_model_list_counts_and_before_from_server_snapshot(self):
        plan, run, detail = self.completed_v2_result()
        result = detail["structured_result"]
        self.assertEqual(result["schema"], "kanban.result.v2")
        self.assertEqual([item["field"] for item in result["field_proposals"]], ["approach", "description"])
        self.assertEqual(result["field_proposals"][0]["before"], "")
        self.assertEqual(len(result["artifacts"]), 3)
        self.assertEqual(result["artifacts"][0]["index"], 0)
        self.assertEqual(result["artifacts"][0]["kind"], "commit")
        self.assertEqual(result["artifacts"][1]["metrics"][0]["name"], "failure_rate")
        self.assertEqual(result["artifacts"][2]["kind"], "other")
        self.assertEqual(result["artifacts"][2]["raw_kind"], "screenshot")
        self.assertIsNone(detail["decision"])
        self.assertEqual(detail["decision_status"], "pending")
        self.assertTrue(detail["result_adoptable"])
        listed = main.dispatch_runs(self.req, task_id="t1")["runs"]
        item = next(entry for entry in listed if entry["id"] == run["id"])
        self.assertEqual(item["result_schema"], "kanban.result.v2")
        self.assertTrue(item["result_parsed"])
        self.assertEqual(item["template_stage"], "in_progress")
        self.assertEqual(item["target_fields"], plan["target_fields"])
        self.assertEqual(item["fields_total"], 2)
        self.assertEqual(item["artifacts_total"], 3)
        self.assertEqual(item["decision_status"], "pending")
        self.assertNotIn("final_message", item)
        self.assertEqual(item["artifact_kinds"], ["commit", "benchmark", "other"])

    def test_listing_and_reopening_run_detail_keep_result_collected_at(self):
        plan, run, detail = self.completed_result()
        first = detail["result_collected_at"]
        listed = main.dispatch_runs(self.req, task_id="t1")["runs"]
        item = next(entry for entry in listed if entry["id"] == run["id"])
        self.assertEqual(item["result_collected_at"], first)
        again = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(again["result_collected_at"], first)

    def test_listing_finished_agent_does_not_stamp_result_collected_at(self):
        plan = self.prepare(template_id="investigate-task")["plan"]
        run = self.approve(plan)["run"]
        self.runner.live_state = "done"
        self.runner.last_message = "Final report."
        main.dispatch_runs(self.req, task_id="t1")
        record = od.get_run_record(main.dispatch_directory(), run["id"])
        self.assertEqual(record.get("final_message"), "Final report.")
        self.assertNotIn("result_collected_at", record)

    def test_v2_multi_field_adoption_artifacts_history_and_description_append(self):
        import history_migration
        import json_store
        data, history, _ = history_migration.migrate(main.read_state())
        json_store.JsonStore(main.DATA_PATH).commit(data, history)
        _, run, detail = self.completed_v2_result()
        before = main.read_state()["projects"][0]["tasks"][0]
        body = main.DispatchAdopt(result_hash=detail["result_hash"], fields=["approach", "description"], artifacts=[0, 1])
        saved = main.dispatch_adopt(run["id"], self.req, body)
        task = saved["projects"][0]["tasks"][0]
        self.assertEqual(task["checks"]["approach"], "Use a fresh export stream per retry.")
        self.assertTrue(task["description"].startswith("### Agent result · "))
        self.assertIn(run["id"], task["description"].splitlines()[0])
        self.assertIn("本轮摘要", task["description"])
        self.assertTrue(task["description"].endswith("\n\n" + before["description"]))
        self.assertEqual(task["checks"]["criteria"], before["checks"]["criteria"])
        self.assertNotIn("artifacts", task)
        manifest_path = main.dispatch_directory() / "runs" / "p1" / run["id"] / "repo_one" / "artifacts.json"
        self.assertTrue(manifest_path.is_file(), "adopted artifacts should live under .kanban-dispatch/runs/<project_id>/<run_id>/<target_key>/")
        self.assertTrue(od.ledger_db_path(main.dispatch_directory()).is_file(), "runs ledger should be stored in SQLite")
        self.assertFalse((main.dispatch_directory() / "ledger.json").exists(), "new runs must not write ledger.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["version"], 1)
        self.assertEqual(manifest["run_id"], run["id"])
        self.assertEqual(manifest["task_id"], "t1")
        self.assertEqual(manifest["project_id"], "p1")
        self.assertEqual(manifest["target"]["key"], "repo_one")
        self.assertEqual(len(manifest["artifacts"]), 2)
        first = manifest["artifacts"][0]
        self.assertEqual(first["id"], f"artifact_{run['id']}_0")
        self.assertEqual(first["run_id"], run["id"])
        self.assertEqual(first["task_id"], "t1")
        self.assertEqual(first["project_id"], "p1")
        self.assertEqual(first["target_key"], "repo_one")
        self.assertEqual(first["template_id"], "start-development")
        self.assertEqual(first["source"], "agent_result")
        self.assertEqual(first["raw_kind"], None)
        self.assertTrue(first["adopted_at"])
        self.assertEqual(manifest["artifacts"][1]["metrics"], [{"name": "failure_rate", "value": 0, "unit": "ratio"}])
        listed_task_artifacts = main.task_adopted_artifacts("t1", self.req)["artifacts"]
        self.assertEqual([item["id"] for item in listed_task_artifacts], [first["id"], manifest["artifacts"][1]["id"]])
        options_after_adopt = self.options()
        self.assertEqual(options_after_adopt["recent_artifacts"][0]["label"], "Fix retry")
        self.assertIn("Fix retry", options_after_adopt["task_snapshot"])
        self.assertNotIn("action_log", task)
        _, updated_history = json_store.JsonStore(main.DATA_PATH).load()
        events = [event for event in updated_history["events"] if event["metadata"].get("agent_run_id") == run["id"]]
        field_events = {event["payload"]["field"]: event for event in events if event["event_type"] == "field_changed"}
        self.assertEqual(set(field_events), {"approach", "description"})
        self.assertEqual(field_events["approach"]["metadata"]["agent_template_id"], "start-development")
        self.assertEqual(field_events["approach"]["metadata"]["human_action"], "adopt_result")
        self.assertEqual(field_events["approach"]["payload"]["before"], "")
        self.assertEqual(field_events["approach"]["payload"]["after"], "Use a fresh export stream per retry.")
        self.assertTrue(field_events["description"]["payload"]["after"].startswith("### Agent result · "))
        artifact_events = [event for event in events if event["event_type"] == "artifact_adopted"]
        self.assertEqual(len(artifact_events), 2)
        self.assertEqual(artifact_events[0]["payload"]["label"], "Fix retry")
        self.assertEqual(artifact_events[0]["payload"]["run_id"], run["id"])
        self.assertEqual(artifact_events[0]["metadata"]["human_action"], "adopt_artifact")
        self.assertEqual(artifact_events[0]["metadata"]["agent_template_id"], "start-development")
        self.assertNotIn("metrics", artifact_events[0]["payload"])
        self.assertNotIn("summary", artifact_events[0]["payload"])
        after = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(after["decision_status"], "partially_adopted")
        self.assertEqual(after["decision"]["fields"]["approach"]["status"], "adopted")
        self.assertEqual(after["decision"]["fields"]["description"]["status"], "adopted")
        self.assertEqual(after["decision"]["artifacts"]["0"]["status"], "adopted")
        self.assertEqual(after["decision"]["artifacts"]["0"]["artifact_id"], f"artifact_{run['id']}_0")
        self.assertEqual(after["decision"]["artifacts"]["2"]["status"], "dismissed")
        self.assertFalse(after["result_adoptable"])
        listed = main.dispatch_runs(self.req, task_id="t1")["runs"]
        item = next(entry for entry in listed if entry["id"] == run["id"])
        self.assertEqual(item["decision_status"], "partially_adopted")
        self.assertEqual(item["fields_adopted"], 2)
        self.assertEqual(item["artifacts_adopted"], 2)
        # Idempotent repeat does not duplicate artifacts or history.
        repeated = main.dispatch_adopt(run["id"], self.req, body)
        self.assertNotIn("artifacts", repeated["projects"][0]["tasks"][0])
        self.assertEqual(len(od.load_run_artifacts(main.dispatch_directory(), run["id"])["artifacts"]), 2)
        _, again_history = json_store.JsonStore(main.DATA_PATH).load()
        self.assertEqual(len([e for e in again_history["events"] if e["event_type"] == "artifact_adopted"]), 2)
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"], fields=["approach"], artifacts=[0]))
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("already has a recorded decision", caught.exception.detail)

    def test_v2_partial_conflict_and_all_conflict_decision(self):
        _, run, detail = self.completed_v2_result()
        main.patch_task("t1", main.TaskPatch(checks={"scope": "Owner edited scope"}))
        # Approach is unchanged so it adopts; alter approach through direct patch to force conflict.
        task_before = main.read_state()["projects"][0]["tasks"][0]
        body = main.DispatchAdopt(result_hash=detail["result_hash"], fields=["approach", "description"], artifacts=[0])
        saved = main.dispatch_adopt(run["id"], self.req, body)
        task = saved["projects"][0]["tasks"][0]
        self.assertEqual(task["checks"]["approach"], "Use a fresh export stream per retry.")
        # All selected fields conflict path
        _, run2, detail2 = self.completed_v2_result()
        main.patch_task("t1", main.TaskPatch(description="Owner edited description", checks={"approach": "Changed approach"}))
        before = main.read_state()
        before_task = copy.deepcopy(before["projects"][0]["tasks"][0])
        saved2 = main.dispatch_adopt(run2["id"], self.req, main.DispatchAdopt(
            result_hash=detail2["result_hash"], fields=["approach", "description"], artifacts=[]))
        after_task = saved2["projects"][0]["tasks"][0]
        self.assertEqual(after_task, before_task)
        after = main.dispatch_run_detail(run2["id"], self.req)
        self.assertEqual(after["decision_status"], "partially_adopted")
        self.assertEqual(after["decision"]["fields"]["approach"]["status"], "conflict")
        self.assertEqual(after["decision"]["fields"]["description"]["status"], "conflict")
        self.assertEqual(after["decision"]["artifacts"]["0"]["status"], "dismissed")
        task2 = saved2["projects"][0]["tasks"][0]
        self.assertEqual(task2["description"], "Owner edited description")
        self.assertEqual(task2["checks"]["approach"], "Changed approach")
        self.assertEqual(len(before["projects"][0]["tasks"]), len(saved2["projects"][0]["tasks"]))

    def test_run_artifacts_are_isolated_per_run_even_for_same_location_and_label(self):
        first_artifacts = [{"kind": "file", "subtype": "source", "label": "Same key", "location": "shared/result.txt",
                            "summary": "first result", "metrics": [{"name": "score", "value": 1, "unit": ""}]}]
        second_artifacts = [{"kind": "file", "subtype": "source", "label": "Same key", "location": "shared/result.txt",
                             "summary": "second result", "metrics": [{"name": "score", "value": 2, "unit": ""}]}]
        _, run1, detail1 = self.completed_v2_result(result={"artifacts": first_artifacts})
        main.dispatch_adopt(run1["id"], self.req, main.DispatchAdopt(
            result_hash=detail1["result_hash"], fields=[], artifacts=[0]))
        _, run2, detail2 = self.completed_v2_result(result={"artifacts": second_artifacts})
        main.dispatch_adopt(run2["id"], self.req, main.DispatchAdopt(
            result_hash=detail2["result_hash"], fields=[], artifacts=[0]))
        task = main.read_state()["projects"][0]["tasks"][0]
        self.assertNotIn("artifacts", task)
        artifacts = main.task_adopted_artifacts("t1", self.req)["artifacts"]
        self.assertEqual(len(artifacts), 2)
        self.assertEqual({item["run_id"] for item in artifacts}, {run1["id"], run2["id"]})
        by_run = {item["run_id"]: item for item in artifacts}
        self.assertEqual(by_run[run1["id"]]["summary"], "first result")
        self.assertEqual(by_run[run2["id"]]["summary"], "second result")
        self.assertEqual(by_run[run1["id"]]["location"], by_run[run2["id"]]["location"])
        self.assertNotEqual(by_run[run1["id"]]["id"], by_run[run2["id"]]["id"])
        self.assertTrue((main.dispatch_directory() / "runs" / "p1" / run1["id"] / "repo_one" / "artifacts.json").is_file())
        self.assertTrue((main.dispatch_directory() / "runs" / "p1" / run2["id"] / "repo_one" / "artifacts.json").is_file())

    def test_run_artifacts_are_not_published_when_board_save_fails(self):
        _, run, detail = self.completed_v2_result()
        stored_before = copy.deepcopy(od.get_run_record(main.dispatch_directory(), run["id"]))
        manifest_path = main.dispatch_directory() / "runs" / "p1" / run["id"] / "repo_one" / "artifacts.json"
        with patch.object(main, "save_unlocked", side_effect=OSError("Synthetic disk failure")), self.assertRaises(OSError):
            main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(
                result_hash=detail["result_hash"], fields=[], artifacts=[0]))
        self.assertFalse(manifest_path.exists(), "failed board save must not publish run artifacts")
        self.assertEqual(od.get_run_record(main.dispatch_directory(), run["id"]), stored_before)

    def test_legacy_embedded_task_artifacts_are_discarded(self):
        self.data["projects"][0]["tasks"][0]["artifacts"] = [{
            "id": "artifact_legacy_0", "kind": "note", "subtype": "", "label": "Legacy note",
            "location": "data.json", "summary": "old", "metrics": [], "tags": [], "attrs": {},
            "raw_kind": None, "run_id": "run-legacy", "template_id": "old", "adopted_at": "2026-01-01T00:00:00Z",
            "source": "agent_result",
        }]
        self.write()
        task = main.read_state()["projects"][0]["tasks"][0]
        self.assertNotIn("artifacts", task)
        self.assertEqual(main.task_adopted_artifacts("t1", self.req)["artifacts"], [])

    def test_v2_adopt_validation_requires_subset_and_nonempty_selection(self):
        _, run, detail = self.completed_v2_result()
        for body in (
            {"result_hash": detail["result_hash"], "fields": ["status"], "artifacts": []},
            {"result_hash": detail["result_hash"], "fields": [], "artifacts": [9]},
            {"result_hash": detail["result_hash"], "fields": [], "artifacts": []},
        ):
            with self.subTest(body=body), self.assertRaises(HTTPException) as caught:
                main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(**body))
            self.assertEqual(caught.exception.status_code, 400)
        # Default body without fields/artifacts selects target_fields + expected_artifacts kinds.
        default = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        task = default["projects"][0]["tasks"][0]
        self.assertEqual(task["checks"]["approach"], "Use a fresh export stream per retry.")
        self.assertIn("本轮摘要", task["description"])
        self.assertNotIn("artifacts", task)
        manifest = od.load_run_artifacts(main.dispatch_directory(), run["id"])
        self.assertEqual([artifact["kind"] for artifact in manifest["artifacts"]], ["commit", "benchmark"])
        after = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(after["decision_status"], "partially_adopted")

    def test_v2_dismiss_writes_all_dismissed_decision_and_is_idempotent(self):
        _, run, detail = self.completed_v2_result()
        before = main.read_state()
        response = main.dispatch_dismiss(run["id"], self.req)
        self.assertEqual(response["run"]["decision"]["status"], "dismissed")
        self.assertEqual(response["run"]["decision"]["fields"]["approach"]["status"], "dismissed")
        self.assertEqual(response["run"]["decision"]["artifacts"]["0"]["status"], "dismissed")
        self.assertEqual(main.read_state(), before)
        repeated = main.dispatch_dismiss(run["id"], self.req)
        self.assertEqual(repeated["run"]["decision"]["status"], "dismissed")
        after = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(after["decision_status"], "dismissed")
        self.assertEqual(after["adopted_fields"], [])
        self.assertFalse(after["result_adoptable"])

    def test_v1_pending_run_remains_adoptable_with_unified_decision(self):
        _, run, detail = self.completed_result()
        self.assertEqual(detail["structured_result"]["field_proposals"][0]["field"], "description")
        self.assertEqual(detail["structured_result"]["artifacts"], [])
        self.assertEqual(detail["structured_result"]["field_proposals"][0]["before"], "Literal $(do-not-execute) task")
        adopted = main.dispatch_adopt(run["id"], self.req, main.DispatchAdopt(result_hash=detail["result_hash"]))
        self.assertTrue(adopted["projects"][0]["tasks"][0]["description"].startswith("### Agent result · "))
        after = main.dispatch_run_detail(run["id"], self.req)
        self.assertEqual(after["decision_status"], "adopted")
        self.assertEqual(after["decision"]["schema"], "kanban.result.v1")
        self.assertEqual(after["decision"]["fields"]["description"]["status"], "adopted")
        self.assertEqual(after["decision"]["artifacts"], {})

    def test_worktree_reuse_base_branch_alias_and_missing_worktree(self):
        self.data["projects"][0]["execution"]["targets"][0]["base_branch"] = "cps-case-comparison"
        self.write()
        self.runner.ref_commits = {"refs/heads/cps-case-comparison": "b" * 40, "b" * 40: "b" * 40}
        self.runner.strict_refs = True
        first = self.prepare(name="base-check")["plan"]
        self.assertEqual(first["base_ref"], "refs/heads/cps-case-comparison")
        self.assertEqual(first["base_commit"], "b" * 40)
        run = main.dispatch_approve(first["id"], self.req)["run"]
        self.runner.live_state = "done"
        self.runner.ref_commits["refs/heads/" + first["branch"]] = "b" * 40
        second = self.prepare(name="different")["plan"]
        self.assertEqual(second["worktree_state"], "reuse")
        self.assertEqual(second["branch"], first["branch"])
        self.assertEqual(second["worktree_path"], first["worktree_path"])
        self.runner.ref_commits["refs/heads/" + second["branch"]] = "b" * 40
        main.dispatch_approve(second["id"], self.req)
        import shutil
        shutil.rmtree(first["worktree_path"])
        self.runner.live_state = "done"
        third = self.prepare(name="recreate")["plan"]
        self.assertEqual(third["worktree_state"], "recreate")
        self.assertEqual(third["branch"], first["branch"])
        run_third = main.dispatch_approve(third["id"], self.req)["run"]
        self.assertEqual(run_third["state"], "launched")

    def test_task_alias_branch_and_unignored_warning(self):
        self.data["projects"][0]["tasks"][0]["alias"] = "task/cps-export-review"
        self.runner.ignored = False
        self.write()
        options = self.options()
        self.assertEqual(options["suggested_name"], "task/cps-export-review")
        self.assertTrue(any(".worktrees/" in warning for warning in options["warnings"]))
        plan = self.prepare()["plan"]
        self.assertEqual(plan["branch"], "task/cps-export-review")
        self.assertEqual(plan["worktree_path"], str((self.repo / ".worktrees" / "task" / "cps-export-review").resolve()))

    def test_subtask_alias_uses_task_token_and_existing_branch_stays_pinned(self):
        parent = copy.deepcopy(self.task)
        parent.update(id="t0", title="Parent", alias="task/shared-feature")
        child = copy.deepcopy(self.task)
        child.update(id="t1", title="Child", alias="task/shared-feature", parent_id="t0")
        self.data["projects"][0]["tasks"] = [parent, child]
        self.data["projects"][0]["plate"]["entries"] = [{"id": "e0", "task_id": "t0", "active": True, "bandwidth": 1}]
        self.write()
        root_plan = self.prepare("t0", name="root")["plan"]
        self.assertEqual(root_plan["branch"], "task/shared-feature")
        self.data["projects"][0]["plate"]["entries"] = [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}]
        self.write()
        child_plan = self.prepare("t1", name="child")["plan"]
        self.assertEqual(child_plan["branch"], "task/shared-feature-t1")
        self.approve(child_plan)
        self.runner.live_state = "done"
        child["alias"] = "task/renamed-feature"
        child["parent_id"] = "t0"
        self.write()
        reused = self.prepare("t1", name="again")["plan"]
        self.assertEqual(reused["worktree_state"], "reuse")
        self.assertEqual(reused["branch"], "task/shared-feature-t1")

    def test_missing_or_ambiguous_repository_is_explainable(self):
        self.data["projects"][0]["execution"]["targets"] = []
        self.data["projects"][0]["execution"]["default_target"] = None
        self.write()
        options = self.options()
        self.assertEqual(options["targets"], [])
        self.assertTrue(options["target_error"])
        with self.assertRaises(HTTPException):
            self.prepare()

    def test_duplicate_approval_stale_plan_and_working_agent_refusals(self):
        plan = self.prepare()["plan"]
        self.approve(plan)
        with self.assertRaises(HTTPException):
            self.approve(plan)
        second = self.prepare(name="second")["plan"]
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(second["id"], self.req)
        self.assertIn("still working", caught.exception.detail)
        self.data["projects"][0]["tasks"][0]["title"] = "Changed"
        self.write()
        prepared = self.prepare(name="changed-plan")["plan"]
        self.data["projects"][0]["tasks"][0]["title"] = "Changed again"
        self.write()
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(prepared["id"], self.req)
        self.assertIn("stale", caught.exception.detail)

    def test_cross_origin_dispatch_is_rejected(self):
        evil = make_request({"origin": "http://evil.example"})
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_options("t1", evil)
        self.assertEqual(caught.exception.status_code, 403)
        same = make_request({"origin": "http://127.0.0.1:12345"})
        self.assertEqual(main.dispatch_options("t1", same)["task"]["id"], "t1")


if __name__ == "__main__":
    unittest.main()
