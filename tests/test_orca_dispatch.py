"""Server-side dispatch tests: no personal board, network, or real Orca mutation."""

import copy
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

from fastapi import HTTPException

import agent_workflow
import main
import orca_dispatch as od


def make_request(headers=None):
    raw = [(b"host", b"127.0.0.1:12345"), (b"content-type", b"application/json")]
    for key, value in (headers or {}).items():
        raw.append((key.encode(), value.encode()))
    return SimpleNamespace(headers={key.decode().lower(): value.decode() for key, value in raw})


class FakeRunner:
    def __init__(self, root):
        self.root = str(Path(root).resolve())
        self.checkout = str((Path(root).resolve().parent / "kanban-worktree"))
        self.repo_id = "repo-test"
        self.commands = []
        self.branch = None
        self.ignored = True
        self.live_state = "working"
        self.entries = [{"kind": "message", "role": "assistant", "text": "已完成只读调查。"}]
        self.last_message = "正在处理"
        self.show_places = None
        self.fail_activate_ids = set()
        self.branches = set()
        self.path_branches = {}
        self.ref_commits = {}
        self.strict_refs = False
        self.defaults = [{"id": "opencode2", "name": "OpenCode 2", "default": True},
                         {"id": "codex", "name": "Codex", "default": False}]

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
             "plate": {"closed": False, "entries": [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}], "reviews": []},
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

    def test_options_are_read_only_and_describe_readiness(self):
        before = copy.deepcopy(main.read_state())
        result = self.options()
        self.assertTrue(result["in_today"])
        self.assertEqual(result["recommended_mode"], "implement")
        self.assertEqual(result["readiness"]["implement"], [])
        self.assertEqual(result["selected_target"], "repo_one")
        self.assertEqual(result["default_agent"], "opencode2")
        self.assertEqual(result["suggested_name"], "a-scoped-change")
        self.assertEqual(main.read_state(), before)
        self.assertFalse((self.directory / ".kanban-dispatch" / "ledger.json").exists())

    def test_prepare_and_approve_require_task_in_today(self):
        self.data["projects"][0]["plate"]["entries"] = []
        self.write()
        options = self.options()
        self.assertFalse(options["in_today"])
        with self.assertRaises(HTTPException) as caught:
            self.prepare()
        self.assertIn("Today", caught.exception.detail)
        self.data["projects"][0]["plate"]["entries"] = [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}]
        self.write()
        plan = self.prepare()["plan"]
        self.data["projects"][0]["plate"]["entries"] = []
        self.write()
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(plan["id"], self.req)
        self.assertIn("Today", caught.exception.detail)

    def test_prepare_is_read_only_until_approve(self):
        before = copy.deepcopy(main.read_state())
        prepared = self.prepare()
        plan = prepared["plan"]
        self.assertRegex(plan["id"], r"^plan-a-scoped-change-[0-9a-f]{8}$")
        self.assertEqual(plan["branch"], "task/a-scoped-change-t1")
        self.assertEqual(plan["worktree_state"], "create")
        self.assertEqual(plan["worktree_name"], "task/a-scoped-change-t1")
        self.assertEqual(plan["worktree_path"], str((self.repo / ".worktrees" / plan["branch"]).resolve()))
        self.assertLessEqual(len(plan["branch"]), 120)
        self.assertIn("A scoped change", plan["prompt"])
        self.assertIn("中文", plan["prompt"])
        self.assertTrue((self.directory / ".kanban-dispatch" / "plans" / (plan["id"] + ".json")).exists())
        self.assertFalse(any(command[0] == "orca" and command[1:2] == ("agent",) and command[2:3] == ("launch",)
                             for command in self.runner.commands))
        self.assertEqual(main.read_state(), before)

    def test_approve_creates_worktree_then_launches_with_receipts(self):
        plan = self.prepare()["plan"]
        result = main.dispatch_approve(plan["id"], self.req)
        run = result["run"]
        self.assertEqual(run["state"], "launched")
        self.assertEqual(run["agent_handle"], "orca_session_id:session-1")
        self.assertEqual(run["prompt_outcome"], "journaled")
        self.assertEqual(run["worktree_path"], plan["worktree_path"])
        commands = [(item[0],) + item[1:] for item in self.runner.commands]
        git_add = next(i for i, item in enumerate(commands) if item[0] == "git" and "worktree" in item and "add" in item)
        orca_show = next(i for i, item in enumerate(commands) if item[0] == "orca" and item[1:3] == ("worktree", "show"))
        orca_launch = next(i for i, item in enumerate(commands) if item[0] == "orca" and item[1:3] == ("agent", "launch"))
        self.assertTrue(git_add < orca_show < orca_launch)
        self.assertIn("--no-track", commands[git_add])
        ledger = od.load_ledger(self.directory / ".kanban-dispatch")
        self.assertEqual(len(ledger["runs"]), 1)
        self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["status"], "in_progress")
        self.assertNotIn("worktree_path", main.read_state()["projects"][0]["tasks"][0])

    def test_runs_merge_live_status_and_collect_final_output(self):
        plan = self.prepare()["plan"]
        main.dispatch_approve(plan["id"], self.req)
        listed = main.dispatch_runs(self.req, project_id="p1")
        self.assertEqual(len(listed["runs"]), 1)
        self.assertEqual(listed["runs"][0]["live_state"], "working")
        self.assertTrue(listed["runs"][0]["active"])
        detail = main.dispatch_run_detail(listed["runs"][0]["id"], self.req)
        self.assertEqual(detail["live"]["state"], "working")
        self.assertEqual(detail["live"]["entries"][0]["text"], "已完成只读调查。")
        self.assertEqual(detail["final_message"], "已完成只读调查。")
        snapshot = self.directory / ".kanban-dispatch" / "results" / (listed["runs"][0]["id"] + ".json")
        self.assertTrue(snapshot.exists())
        self.runner.live_state = "done"
        self.runner.last_message = "已完成只读调查。"
        detail2 = main.dispatch_run_detail(listed["runs"][0]["id"], self.req)
        self.assertEqual(detail2["live"]["state"], "done")
        stored = od.load_ledger(self.directory / ".kanban-dispatch")["runs"][0]
        self.assertEqual(stored["final_message"], "已完成只读调查。")
        listed2 = main.dispatch_runs(self.req, task_id="t1")
        self.assertEqual(listed2["runs"][0]["last_message"], "已完成只读调查。")
        self.assertFalse(listed2["runs"][0]["active"])

    def test_duplicate_approval_and_stale_plan_refuse(self):
        plan = self.prepare()["plan"]
        main.dispatch_approve(plan["id"], self.req)
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(plan["id"], self.req)
        self.assertEqual(caught.exception.status_code, 400)
        self.data["projects"][0]["tasks"][0]["title"] = "Changed"
        self.write()
        prepared = self.prepare(name="changed-plan")["plan"]
        self.data["projects"][0]["tasks"][0]["title"] = "Changed again"
        self.write()
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(prepared["id"], self.req)
        self.assertIn("stale", caught.exception.detail)

    def test_incomplete_agreement_defaults_to_investigation(self):
        self.data["projects"][0]["tasks"][0]["checks"] = {"class": "idea"}
        self.write()
        options = self.options()
        self.assertEqual(options["recommended_mode"], "investigate")
        self.assertTrue(options["readiness"]["implement"])
        with self.assertRaises(HTTPException) as caught:
            self.prepare(mode="implement")
        self.assertIn("Missing work agreement", caught.exception.detail)
        plan = self.prepare(mode="investigate", investigation_brief="Find the minimal scope")["plan"]
        self.assertEqual(plan["mode"], "investigate")
        self.assertEqual(plan["branch"], "task/a-scoped-change-t1")
        self.assertIn("Find the minimal scope", plan["prompt"])

    def test_missing_or_ambiguous_repository_is_explainable(self):
        self.data["projects"][0]["execution"]["targets"] = []
        self.data["projects"][0]["execution"]["default_target"] = None
        self.write()
        options = self.options()
        self.assertEqual(options["targets"], [])
        self.assertTrue(options["target_error"])
        with self.assertRaises(HTTPException):
            self.prepare()

    def test_branch_style_name_supports_slash_and_chinese_titles_get_a_fallback(self):
        self.data["projects"][0]["tasks"][0]["title"] = "看板中文任务"
        self.write()
        options = self.options()
        self.assertTrue(options["suggested_name"])
        self.assertRegex(options["suggested_name"], r"^[a-z0-9]+(?:[-/][a-z0-9]+)*$")
        self.data["projects"][0]["tasks"][0]["title"] = "A scoped change"
        self.write()
        plan = self.prepare(name="feature/analysis")["plan"]
        self.assertEqual(plan["name"], "feature/analysis")
        self.assertEqual(plan["branch"], "task/feature-analysis-t1")
        self.assertRegex(plan["id"], r"^plan-feature-analysis-[0-9a-f]{8}$")
        self.assertEqual(plan["worktree_name"], "task/feature-analysis-t1")
        self.assertEqual(plan["worktree_path"], str((self.repo / ".worktrees" / "task" / "feature-analysis-t1").resolve()))
        self.assertEqual(Path(plan["worktree_path"]).parent.name, "task")
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertEqual(run["branch"], plan["branch"])

    def test_multiple_runs_of_one_task_reuse_the_same_branch_and_worktree(self):
        first = self.prepare(name="same-task")["plan"]
        first_run = main.dispatch_approve(first["id"], self.req)["run"]
        self.runner.live_state = "done"
        second = self.prepare(name="different-description")["plan"]
        self.assertEqual(second["worktree_state"], "reuse")
        self.assertEqual(second["branch"], first["branch"])
        self.assertEqual(second["worktree_path"], first["worktree_path"])
        self.assertTrue(any("Reusing the existing worktree" in warning for warning in second["warnings"]))
        second_run = main.dispatch_approve(second["id"], self.req)["run"]
        self.assertEqual(second_run["worktree_id"], first_run["worktree_id"])
        self.assertEqual(second_run["worktree_path"], first_run["worktree_path"])
        self.assertEqual(second_run["branch"], first_run["branch"])

    def test_configured_base_branch_is_resolved_locally_and_pinned_per_prepare(self):
        self.data["projects"][0]["execution"]["targets"][0]["base_branch"] = "cps-case-comparison"
        self.write()
        self.runner.ref_commits = {"refs/heads/cps-case-comparison": "b" * 40}
        self.runner.strict_refs = True
        first = self.prepare(name="base-check")["plan"]
        self.assertEqual(first["base_ref"], "refs/heads/cps-case-comparison")
        self.assertEqual(first["base_commit"], "b" * 40)
        # The next prepare resolves the configured branch again instead of keeping the old commit.
        self.runner.ref_commits["refs/heads/cps-case-comparison"] = "c" * 40
        second = self.prepare(name="base-check")["plan"]
        self.assertEqual(second["base_ref"], "refs/heads/cps-case-comparison")
        self.assertEqual(second["base_commit"], "c" * 40)
        # A configured branch that does not exist fails without falling back to main/origin.
        self.data["projects"][0]["execution"]["targets"][0]["base_branch"] = "missing-branch"
        self.write()
        with self.assertRaises(HTTPException) as caught:
            self.prepare(name="base-missing")
        self.assertIn("Configured base branch missing-branch is not available locally", caught.exception.detail)

    def test_task_alias_becomes_the_branch_and_worktree_path(self):
        self.data["projects"][0]["tasks"][0]["alias"] = "task/cps-export-review"
        self.write()
        options = self.options()
        self.assertEqual(options["suggested_name"], "task/cps-export-review")
        plan = self.prepare()["plan"]
        self.assertEqual(plan["branch"], "task/cps-export-review")
        self.assertEqual(plan["worktree_name"], "task/cps-export-review")
        self.assertEqual(plan["worktree_path"], str((self.repo / ".worktrees" / "task" / "cps-export-review").resolve()))
        self.assertEqual(plan["worktree_state"], "create")
        import shutil
        # Another task using the same alias must not steal the existing worktree.
        self.data["projects"][0]["tasks"].append({**copy.deepcopy(self.data["projects"][0]["tasks"][0]), "id": "t2", "title": "Other", "alias": "task/cps-export-review"})
        self.data["projects"][0]["plate"]["entries"].append({"id": "e2", "task_id": "t2", "active": True, "bandwidth": 1})
        self.write()
        second = main.dispatch_prepare("t2", main.DispatchPrepare(name="other"), self.req)["plan"]
        self.assertEqual(second["branch"], "task/cps-export-review-t2")

    def test_missing_task_worktree_is_recreated_from_the_existing_branch(self):
        first = self.prepare(name="recreate-task")["plan"]
        main.dispatch_approve(first["id"], self.req)
        self.runner.live_state = "done"
        import shutil
        shutil.rmtree(first["worktree_path"])
        second = self.prepare(name="recreate-task")["plan"]
        self.assertEqual(second["worktree_state"], "recreate")
        self.assertEqual(second["branch"], first["branch"])
        self.assertEqual(second["worktree_path"], first["worktree_path"])
        run = main.dispatch_approve(second["id"], self.req)["run"]
        self.assertEqual(run["state"], "launched")
        self.assertEqual(run["worktree_path"], first["worktree_path"])
        recreate = [cmd for cmd in self.runner.commands if cmd[0] == "git" and "worktree" in cmd and "add" in cmd]
        self.assertTrue(any("-b" not in cmd and cmd[-1] == first["branch"] for cmd in recreate))

    def test_new_run_is_allowed_after_previous_agent_finishes_but_not_while_working(self):
        first = self.prepare(name="first-run")["plan"]
        main.dispatch_approve(first["id"], self.req)
        second = self.prepare(name="second-run")["plan"]
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(second["id"], self.req)
        self.assertIn("still working", caught.exception.detail)
        self.runner.live_state = "done"
        run = main.dispatch_approve(second["id"], self.req)["run"]
        self.assertEqual(run["state"], "launched")
        ledger = od.load_ledger(self.directory / ".kanban-dispatch")
        self.assertEqual(len(ledger["runs"]), 2)
        listed = main.dispatch_runs(self.req, task_id="t1")
        self.assertEqual(len(listed["runs"]), 2)
        self.assertNotEqual(listed["runs"][0]["id"], listed["runs"][1]["id"])

    def test_session_handle_formats_are_recognized(self):
        uuid = "b4b51f37-c9c5-4537-bc18-37d633fe8452"
        self.assertEqual(od._session_id("orca_session_id:" + uuid), uuid)
        self.assertEqual(od._session_id("structured-agent-session-" + uuid), uuid)
        self.assertEqual(od._session_id(uuid), uuid)
        self.assertIsNone(od._session_id("term_abc123"))

    def test_unignored_worktrees_is_a_warning_not_a_blocker(self):
        self.runner.ignored = False
        options = self.options()
        self.assertTrue(options["warnings"])
        self.assertIn(".worktrees/", options["warnings"][0])
        plan = self.prepare()["plan"]
        self.assertTrue(plan["warnings"])
        self.assertIn(".worktrees/", plan["warnings"][0])
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertEqual(run["state"], "launched")

    def test_resolve_orca_uses_env_path_or_macos_app_bundle(self):
        with patch.dict("os.environ", {"ORCA_CLI_COMMAND": "/custom/orca"}, clear=True):
            self.assertEqual(od.resolve_orca(), "/custom/orca")
        with patch.dict("os.environ", {}, clear=True), patch.object(od.sys, "platform", "darwin"), \
                patch.object(od.shutil, "which", return_value="/usr/local/bin/orca"):
            self.assertEqual(od.resolve_orca(), "/usr/local/bin/orca")
        with patch.dict("os.environ", {}, clear=True), patch.object(od.sys, "platform", "linux"):
            self.assertEqual(od.resolve_orca(), "orca-ide")

    def test_cross_origin_dispatch_is_rejected(self):
        evil = make_request({"origin": "http://evil.example"})
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_options("t1", evil)
        self.assertEqual(caught.exception.status_code, 403)
        same = make_request({"origin": "http://127.0.0.1:12345"})
        self.assertEqual(main.dispatch_options("t1", same)["task"]["id"], "t1")

    def test_activate_run_opens_the_worktree_for_a_chat_agent(self):
        plan = self.prepare()["plan"]
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        result = main.dispatch_run_activate(run["id"], self.req)
        self.assertTrue(result["activated"])
        self.assertIn(result["via"], {"worktree", "session-worktree"})
        self.assertIn(("orca", "worktree", "activate", "--worktree", "id:" + run["worktree_id"]), self.runner.commands)

    def test_activate_run_resolves_session_worktree_when_stored_worktree_was_removed(self):
        plan = self.prepare()["plan"]
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        stored = "id:" + run["worktree_id"]
        current = "id:repo-test::/recovered/current-workspace"
        self.runner.fail_activate_ids.add(stored)
        self.runner.show_places = [{"worktreeId": "repo-test::/recovered/current-workspace"}]
        result = main.dispatch_run_activate(run["id"], self.req)
        self.assertTrue(result["activated"])
        self.assertEqual(result["via"], "session-worktree")
        self.assertIn(("orca", "worktree", "activate", "--worktree", current), self.runner.commands)
        self.assertIn(("orca", "agent", "show", "orca_session_id:session-1"), self.runner.commands)

    def test_activate_failure_reports_saved_output_and_session_handle(self):
        plan = self.prepare()["plan"]
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.runner.live_state = "done"
        self.runner.last_message = "已完成只读调查。"
        main.dispatch_runs(self.req, task_id="t1")
        self.runner.fail_activate_ids.add("id:" + run["worktree_id"])
        self.runner.show_places = []
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_run_activate(run["id"], self.req)
        self.assertIn("Saved output remains available", caught.exception.detail)
        # Listing a done run persisted its last message even before opening the detail.
        stored = od.load_ledger(self.directory / ".kanban-dispatch")["runs"][0]
        self.assertEqual(stored["final_message"], "已完成只读调查。")

    def test_activate_run_prefers_the_terminal_tab_for_a_terminal_agent(self):
        directory = self.directory / ".kanban-dispatch"
        od.atomic_json(directory / "ledger.json", {"version": 1, "runs": [{
            "id": "run-term", "project_id": "p1", "task_id": "t1", "state": "launched",
            "agent_kind": "terminal", "agent_handle": "term_abc123",
            "worktree_id": "repo-test::/tmp/worktree",
        }]})
        result = main.dispatch_run_activate("run-term", self.req)
        self.assertEqual(result["via"], "terminal")
        self.assertIn(("orca", "terminal", "switch", "--terminal", "term_abc123"), self.runner.commands)

    def test_failed_launch_is_unknown_and_never_retried(self):
        plan = self.prepare()["plan"]
        original = self.runner.orca
        def failing(*args):
            if args[:2] == ("agent", "launch"):
                raise od.Refusal("lost reply")
            return original(*args)
        self.runner.orca = failing
        with self.assertRaises(HTTPException):
            main.dispatch_approve(plan["id"], self.req)
        ledger = od.load_ledger(self.directory / ".kanban-dispatch")
        self.assertEqual(ledger["runs"][0]["state"], "unknown")
        listed = main.dispatch_runs(self.req, task_id="t1")
        self.assertTrue(listed["runs"][0]["active"])
        with self.assertRaises(HTTPException):
            main.dispatch_approve(plan["id"], self.req)


    def test_agent_workflow_status_mapping_and_enrich_phase(self):
        self.data["projects"][0]["tasks"][0]["status"] = "defining"
        self.data["projects"][0]["tasks"][0]["checks"] = {}
        self.write()
        options = self.options()
        self.assertEqual(options["recommended_phase"], "enrich")
        self.assertEqual(options["mapped_phase"], "enrich")
        self.assertIn("enrich", [phase["id"] for phase in options["phases"]])
        self.assertEqual(options["readiness"]["enrich"], [])
        plan = self.prepare()["plan"]
        self.assertEqual(plan["mode"], "enrich")
        self.assertEqual(plan["phase"], "enrich")
        self.assertIn("仅进行只读分析", plan["prompt"])
        self.assertIn("workflow_hash", plan)
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertEqual(run["state"], "launched")

    def test_agent_workflow_status_defaults_choose_recommended_phase(self):
        workflow = agent_workflow.load_workflow()
        for status, expected in (("backlog", "investigate"), ("defining", "enrich"),
                                 ("blocked", "investigate"), ("in_progress", "implement")):
            task = copy.deepcopy(self.task)
            task["status"] = status
            if status != "in_progress":
                task["checks"] = {}
            phase, _readiness, _mapped = od.recommended_phase(task, workflow)
            self.assertEqual(phase, expected, status)
        complete = copy.deepcopy(self.task)
        complete["status"] = "delivering"
        self.assertIsNone(od.recommended_phase(complete, workflow)[0])

    def test_additional_instructions_are_frozen_in_prompt_and_plan(self):
        plan = self.prepare(additional_instructions="Focus on the smallest scope; list two options.")["plan"]
        self.assertEqual(plan["additional_instructions"], "Focus on the smallest scope; list two options.")
        self.assertIn("Focus on the smallest scope; list two options.", plan["prompt"])
        self.assertIn("本次运行的补充要求", plan["prompt"])
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertEqual(run["state"], "launched")

    def test_workflow_config_change_stales_prepared_plan(self):
        temp = tempfile.TemporaryDirectory()
        try:
            config_dir = Path(temp.name) / "config"
            shutil.copytree(agent_workflow.DEFAULT_CONFIG.parent, config_dir)
            with patch.object(agent_workflow, "CONFIG_PATH", config_dir / "agent-workflow.json"):
                plan = self.prepare(name="workflow-stale")["plan"]
                public = agent_workflow.public_workflow()
                payload = {
                    "policy": public["policy"] + "\n\nChanged after prepare.",
                    "status_defaults": public["status_defaults"],
                    "phases": {
                        phase: {key: item[key] for key in ("label", "purpose", "prompt")}
                        for phase, item in public["phases"].items()
                    },
                }
                agent_workflow.save_workflow(payload)
                with self.assertRaises(HTTPException) as caught:
                    main.dispatch_approve(plan["id"], self.req)
                self.assertIn("workflow config changed", caught.exception.detail)
        finally:
            temp.cleanup()

    def test_enrich_phase_does_not_accept_investigation_brief(self):
        with self.assertRaises(HTTPException) as caught:
            self.prepare(mode="enrich", investigation_brief="Read these files")
        self.assertIn("investigate", caught.exception.detail)


if __name__ == "__main__":
    unittest.main()
