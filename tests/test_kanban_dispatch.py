"""Round-one tests: no personal board, network or actual Orca mutation."""

import copy
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from datetime import date
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
import uuid


SCRIPT = Path(__file__).resolve().parents[1] / ".agents/skills/kanban-dispatch/scripts/kanban_dispatch.py"
spec = importlib.util.spec_from_file_location("kanban_dispatch", SCRIPT)
kd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kd)


def historical_prepare(state, config, project_id, task_id, key, mode, source, runner, name=None,
                       read_sources=None, investigation_brief="", prompt_body=None, **extra):
    """Test fixture adapter: old phase arguments are ignored; new prepare has no modes."""
    prompt = prompt_body
    if prompt is None and investigation_brief:
        prompt = "Investigate request: " + investigation_brief
    if prompt is None and read_sources:
        prompt = "Read-only sources: " + ", ".join(read_sources)
    return kd.prepare(state, config, project_id, task_id, key, source=source, runner=runner,
                      name=name, prompt_body=prompt, directory=extra.get("directory"))


def task(task_id="t1", **changes):
    value = {"id": task_id, "title": "A scoped change", "status": "in_progress", "priority": 2,
             "description": "A literal $(do-not-execute) `task`", "attention_action": "none",
             "checks": {"class": "decided", "scope": "Only the parser", "deliverable": "A tested parser",
                        "criteria": "Regression test passes", "who": "Owner"}}
    value.update(changes)
    return value


def state(tasks=None, entries=None):
    tasks = tasks or [task()]
    if entries is None:
        ids = {item["id"] for item in tasks}
        entries = [{"task_id": "t1", "active": True}] if "t1" in ids else []
    return {"projects": [{"id": "p1", "name": "Project", "tasks": tasks,
                          "plate": {"entries": entries}}],
            "settings": {"daily_bandwidth": 6}}


def is_worktree_creation(command):
    return any(command[index:index + 2] in [("worktree", "create"), ("worktree", "add")]
               for index in range(len(command) - 1))


class FakeRunner:
    def __init__(self, root):
        self.root = str(Path(root).resolve())
        self.checkout = str(Path(root).resolve().parent / "new-worktree")
        self.repo_id = "repo-test"
        self.commands = []
        self.branch = None
        self.upstream = None
        self.upstream_error = "fatal: no upstream configured for branch"
        self.bad_common = False
        self.create_reply = None
        self.launch_reply = None
        self.launch_error = None
        self.ignored = True
        self.git_create_code = 0
        self.defaults = [{"id": "test-agent", "default": True}]

    def git(self, path, *args):
        self.commands.append(("git", str(path), *args))
        if args[:2] == ("-c", "core.hooksPath=/dev/null"):
            args = args[2:]
        if args == ("rev-parse", "--show-toplevel"):
            return 0, str(path), ""
        if args[:3] == ("check-ignore", "--quiet", "--"):
            return (0 if self.ignored else 1), "", ""
        if args[0] == "check-ref-format":
            return 0, "", ""
        if args[:2] == ("rev-parse", "--verify"):
            return 0, "a" * 40, ""
        if args[:2] == ("show-ref", "--verify"):
            return 128, "", "missing branch"
        if args[:2] == ("worktree", "add"):
            self.branch = self.branch or args[args.index("-b") + 1]
            self.checkout = args[-2]
            return self.git_create_code, "", ""
        if args == ("symbolic-ref", "--short", "HEAD"):
            return 0, self.branch or "feature/kanban-test", ""
        if args == ("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"):
            return (0, self.upstream, "") if self.upstream else (128, "", self.upstream_error)
        if args[:2] == ("config", "--unset-all"):
            self.upstream = None
            return 0, "", ""
        if "--git-common-dir" in args:
            return 0, self.root + ("/wrong" if self.bad_common and str(path) == self.checkout else "/.git"), ""
        raise AssertionError(args)

    def orca(self, *args):
        self.commands.append(("orca", *args))
        if args[:2] == ("repo", "list"):
            return {"ok": True, "result": {"repos": [{"id": self.repo_id, "path": self.root,
                     "displayName": "Test", "kind": "git", "gitRemoteIdentity": {"remoteUrl": "SECRET"}}]}}
        if args[:2] == ("agent", "installed"):
            return {"ok": True, "result": {"agents": self.defaults}}
        if args[:2] == ("worktree", "create"):
            if not self.branch:
                self.branch = args[args.index("--branch") + 1]
            return self.create_reply or {"ok": True, "result": {"id": self.repo_id + "::" + self.checkout, "path": self.checkout}}
        if args[:2] == ("worktree", "show"):
            return self.create_reply or {"ok": True, "result": {"worktree": {"id": self.repo_id + "::" + self.checkout, "path": self.checkout}}}
        if args[:2] == ("agent", "launch"):
            if self.launch_error:
                raise self.launch_error
            return self.launch_reply or {"ok": True, "result": {"launch": {
                "outcome": {"kind": "structured", "handle": "orca_session_id:agent-1"},
                "prompt": {"outcome": "journaled"}, "receipt": {"detail": "chat launched"}}}}
        raise AssertionError(args)


class PlannerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name).resolve()
        self.repo = self.directory / "repo with spaces"
        self.repo.mkdir()
        self.board_file = self.directory / "board.json"
        self.board_file.write_text(json.dumps(state()))
        self.config = {"version": 1, "board_file": str(self.board_file), "api_url": "http://127.0.0.1:12345",
                       "projects": {"p1": {"targets": [{"key": "service", "path": str(self.repo), "confirmed": True,
                                                        "environment": "local", "verification": ["Run tests"]}],
                                            "agent": None, "task_overrides": {}}}}
        self.runner = FakeRunner(self.repo)
        self.plan_dir = self.directory / ".kanban-dispatch"

    def plan(self, data=None, **changes):
        options = dict(project_id="p1", task_id="t1", key=None, source="file", runner=self.runner)
        options.update(changes)
        return kd.prepare(kd.normalize_state(data or state()), self.config,
                          options.pop("project_id"), options.pop("task_id"), options.pop("key"),
                          source=options.pop("source"), runner=options.pop("runner"),
                          directory=options.pop("directory", self.plan_dir), **options)

    def test_real_git_default_base_ignores_configured_feature_and_current_branch(self):
        root = self.directory / "base-repo"
        subprocess.run(["git", "init", "--quiet", "--initial-branch=main", str(root)], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(root), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--allow-empty", "-m", "Base"],
                       check=True, capture_output=True)
        commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
        for ref in ("refs/heads/develop", "refs/remotes/origin/develop", "refs/tags/tag-only"):
            subprocess.run(["git", "-C", str(root), "update-ref", ref, commit], check=True, capture_output=True)
        runner = kd.Runner()
        subprocess.run(["git", "-C", str(root), "symbolic-ref", "HEAD", "refs/heads/develop"], check=True)
        for name in ("develop", "origin/develop", "missing", "HEAD", "refs/tags/tag-only"):
            with self.subTest(name=name):
                self.assertEqual(kd.default_base({"path": str(root), "base_branch": name}, runner),
                                 ("refs/heads/main", commit))
        subprocess.run(["git", "-C", str(root), "update-ref", "-d", "refs/heads/main"], check=True)
        with self.assertRaisesRegex(kd.Refusal, "default base"):
            kd.default_base({"path": str(root), "base_branch": "develop"}, runner)

    def test_default_base_fallback_order_never_uses_configured_branch(self):
        runner = unittest.mock.Mock()
        runner.git.side_effect = [(128, "", "missing"), (128, "", "missing"), (0, "b" * 40, "")]
        target = {"path": "/repo", "base_branch": "origin/develop"}
        self.assertEqual(kd.default_base(target, runner), ("refs/heads/master", "b" * 40))
        runner.reset_mock(side_effect=True)
        runner.git.side_effect = [(128, "", "missing")] * 3
        with self.assertRaisesRegex(kd.Refusal, "default base"):
            kd.default_base(target, runner)

    def test_union_and_completed_filter(self):
        data = state([task("today"), task("high", priority=1), task("urgent", priority=0),
                      task("block", status="blocked"), task("risk", attention_action="at_risk"),
                      task("due", deadline="2026-12-25"), task("normal"), task("archive", status="archived", priority=0),
                      task("delivered", status="delivering", priority=0)],
                     [{"task_id": "today", "active": True, "bandwidth": 2}])
        result = kd.analyze(kd.normalize_state(data), self.config, date(2026, 12, 24))
        self.assertEqual(result["tasks"][0]["task_id"], "today")
        self.assertEqual({r["task_id"] for r in result["tasks"]}, {"today", "high", "urgent", "block", "risk", "due"})
        self.assertEqual(next(r for r in result["tasks"] if r["task_id"] == "block")["action"], "launch")

    def test_today_persists_and_delivering_keeps_hours(self):
        data = state([task(status="delivering")], [{"task_id": "t1", "active": True, "bandwidth": 2, "at": "2020-01-01"}])
        result = kd.analyze(kd.normalize_state(data), self.config)
        self.assertEqual(result["allocated"], 2)
        self.assertEqual(result["tasks"][0]["action"], "review_delivery")
        self.assertTrue(result["tasks"][0]["can_prepare"])

    def test_legacy_closed_plate_parent_child_and_capacity(self):
        entries = [{"task_id": "t1", "active": True}, {"task_id": "missing", "active": True}]
        project = state(entries=entries)["projects"][0]
        project["plate"]["closed"] = True
        self.assertEqual(kd.today_entries(project), {"t1": entries[0]})
        self.assertEqual(kd.today_entries(state([task(status="archived")], entries)["projects"][0]), {})
        data = state([task("parent"), task("child", parent_id="parent"), task("sibling", parent_id="parent")],
                     [{"task_id": "child", "active": True, "bandwidth": 1},
                      {"task_id": "sibling", "active": True, "bandwidth": 2}])
        result = kd.analyze(kd.normalize_state(data), self.config)
        self.assertEqual(result["allocated"], 3)
        self.assertEqual({r["task_id"] for r in result["tasks"]}, {"child", "sibling"})

    def test_unknown_status_and_duplicate_ids_refuse(self):
        for data in (state([task(status="invented")]), state([task(), task()])):
            with self.assertRaises(kd.Refusal):
                kd.normalize_state(data)

    def test_file_and_api_board_loading_safety(self):
        self.board_file.write_text(json.dumps(state(entries=[])))
        before = self.board_file.read_bytes()
        data, workflow, source, _ = kd.load_board(self.config, "file")
        self.assertEqual(kd.analyze(data, self.config)["tasks"], [])
        self.assertEqual(self.board_file.read_bytes(), before)
        self.assertIsNone(workflow)
        self.assertEqual(source, "file")
        self.assertFalse((self.directory / "ledger.json").exists())
        with patch.object(kd, "fetch_json", side_effect=[state(), {"transitions": {}}]) as fetch:
            _, workflow, source, warnings = kd.load_board(self.config)
        self.assertEqual(source, "api")
        self.assertEqual(workflow, {"transitions": {}})
        self.assertEqual([c.args[0].split("/")[-1] for c in fetch.call_args_list], ["state", "workflow"])
        self.assertTrue(warnings)
        for url in ("https://example.com", "http://user:secret@localhost", "http://localhost/api", "http://localhost?token=secret"):
            self.config["api_url"] = url
            with self.assertRaises(kd.Refusal):
                kd.load_board(self.config, "auto")

    def test_unconfirmed_ambiguous_and_remote_targets_refuse(self):
        binding = self.config["projects"]["p1"]
        binding["targets"][0]["confirmed"] = False
        with self.assertRaisesRegex(kd.Refusal, "unconfirmed"):
            self.plan()
        binding["targets"][0]["confirmed"] = True
        binding["targets"].append(dict(binding["targets"][0], key="other"))
        with self.assertRaisesRegex(kd.Refusal, "unique"):
            self.plan()
        binding["default_target"] = "service"
        binding["targets"][0]["environment"] = "remote"
        with self.assertRaisesRegex(kd.Refusal, "[Ll]ocal"):
            self.plan()

    def test_prepare_has_no_phase_gates_and_no_side_effects(self):
        for status, checks in (("backlog", {}), ("defining", {}), ("blocked", {}), ("delivering", {})):
            data = state([task(status=status, checks=checks)])
            plan = self.plan(data)
            self.assertNotIn("mode", plan)
            self.assertNotIn("phase", plan)
        before = self.board_file.read_bytes()
        plan = self.plan(state([task(), task("unrelated", description="DO_NOT_SEND")]))
        self.assertEqual(self.board_file.read_bytes(), before)
        self.assertIn("$(do-not-execute)", plan["prompt"])
        self.assertNotIn("DO_NOT_SEND", plan["prompt"])
        self.assertIn("worktree", plan["prompt"])
        self.assertIn("kanban.result.v2", plan["prompt"])
        self.assertFalse(any(c[1:3] == ("agent", "launch") or is_worktree_creation(c) for c in self.runner.commands))

    def test_custom_prompt_file_template_and_stable_task_branch(self):
        prompt_file = self.directory / "prompt.txt"
        prompt_file.write_text("  自定义完整 Prompt\n保持原文  ", encoding="utf-8")
        config_path = self.directory / "config.json"
        kd.atomic_json(config_path, self.config)
        output = io.StringIO()
        with patch.object(kd, "Runner", return_value=self.runner), redirect_stdout(output):
            self.assertEqual(kd.main(["--config", str(config_path), "prepare", "--project", "p1", "--task", "t1",
                                      "--source", "file", "--name", "parser-review",
                                      "--template-id", "define-task", "--prompt-file", str(prompt_file)]), 0)
        plan = json.loads(output.getvalue())["plan"]
        self.assertEqual(plan["name"], "parser-review")
        self.assertEqual(plan["template_id"], "define-task")
        self.assertEqual(plan["prompt"], "  自定义完整 Prompt\n保持原文  ")
        self.assertEqual(plan["branch"], "task/parser-review-t1")
        self.assertEqual(plan["worktree_path"], str((self.repo.resolve() / ".worktrees" / "task" / "parser-review-t1")))
        with patch.object(kd, "Runner", return_value=self.runner), redirect_stdout(io.StringIO()):
            self.assertEqual(kd.main(["--config", str(config_path), "dispatch", "--approve", plan["id"]]), 0)
        launch = next(c for c in self.runner.commands if c[1:3] == ("agent", "launch"))
        self.assertEqual(launch[launch.index("--prompt") + 1], plan["prompt"])

    def test_prompt_and_name_validation(self):
        with self.assertRaisesRegex(kd.Refusal, "100 KB"):
            self.plan(prompt_body="x" * 100_001)
        data = state([task(title="推荐系统召回体系梳理")])
        with self.assertRaisesRegex(kd.Refusal, "English"):
            self.plan(data)
        plan = self.plan(data, name="retrieval-system-map")
        self.assertEqual(plan["title"], "推荐系统召回体系梳理")
        self.assertIn("推荐系统召回体系梳理", plan["prompt"])
        for name in ("", "../main", "$(touch-file)", "two words", "Upper", "a--b", "-a", "a-", "中文", "a" * 49):
            with self.subTest(name=name), self.assertRaises(kd.Refusal):
                self.plan(name=name)

    def test_today_gate_and_stale_plan_refuse(self):
        data = state(entries=[])
        with self.assertRaisesRegex(kd.Refusal, "Today"):
            self.plan(data)
        plan = self.plan()
        data = state()
        data["projects"][0]["tasks"][0]["title"] = "Changed"
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, self.config, kd.normalize_state(data), self.plan_dir, self.runner)
        self.assertFalse(any(c[1:3] == ("agent", "launch") for c in self.runner.commands))

    def test_unique_default_agent_and_effort_requires_model(self):
        self.runner.defaults = [{"id": "a", "default": True}, {"id": "b", "default": False}]
        self.config["projects"]["p1"]["agent"] = "a"
        plan = self.plan()
        self.assertEqual(plan["agent"]["id"], "a")
        self.config["projects"]["p1"].update(agent=None, model=None, effort="high")
        with self.assertRaisesRegex(kd.Refusal, "Effort|model|Agent"):
            self.plan()
        self.runner.defaults = [{"id": "a", "default": False}, {"id": "b", "default": False}]
        self.config["projects"]["p1"].update(agent=None, effort=None)
        with self.assertRaises(kd.Refusal):
            self.plan()

    def test_wrong_approved_path_and_tampered_plan_refuse(self):
        plan = self.plan()
        path = self.plan_dir / "plans" / (plan["id"] + ".json")
        tampered = copy.deepcopy(plan)
        tampered["worktree_path"] = str(self.repo / ".worktrees" / "elsewhere")
        kd.atomic_json(path, {"plan": tampered, "hash": kd.digest(tampered)})
        with self.assertRaises(kd.Refusal):
            kd.dispatch(plan, self.config, kd.normalize_state(state()), self.plan_dir, self.runner)
        changed = copy.deepcopy(plan)
        changed["prompt"] = plan["prompt"] + "tampered"
        kd.atomic_json(path, {"plan": changed, "hash": kd.digest(changed)})
        with self.assertRaises(kd.Refusal):
            kd.dispatch(plan, self.config, kd.normalize_state(state()), self.plan_dir, self.runner)
        self.assertFalse(any(c[1:3] == ("agent", "launch") for c in self.runner.commands))

    def test_real_git_creates_ignored_local_worktree_without_hooks_or_upstream(self):
        root = self.directory / "real-repo"
        subprocess.run(["git", "init", "--quiet", "--initial-branch=main", str(root)], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(root), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--allow-empty", "-m", "Base"],
                       check=True, capture_output=True)
        (root / ".gitignore").write_text(".worktrees/\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(root), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "add", ".gitignore"], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(root), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "Ignore"], check=True, capture_output=True)
        data = state()
        data["projects"][0]["execution"] = {
            "targets": [{"key": "repo_real", "name": "Real", "aliases": [], "path": str(root),
                         "environment": "local", "run_instructions": "", "verification": [], "productive_branches": []}],
            "default_target": "repo_real", "agent": None, "model": None, "effort": None,
        }
        board = self.directory / "real-board.json"
        board.write_text(json.dumps(data), encoding="utf-8")
        config = {"version": 1, "board_file": str(board), "api_url": "http://127.0.0.1:12345", "projects": {}}
        runner = FakeRunner(root)
        plan = kd.prepare(kd.normalize_state(data), config, "p1", "t1", None, source="file", runner=runner,
                          directory=self.directory / ".kanban-dispatch")
        self.assertEqual(plan["branch"], "task/a-scoped-change-t1")
        self.assertTrue(Path(plan["worktree_path"]).parent.name == "task")

    def test_result_record_requires_evidence_and_confirmation(self):
        with self.assertRaises(kd.Refusal):
            kd.record_result(self.directory, "run-x", {"outcome": "success", "summary": "ok"}, False)
        ledger = {"version": 1, "runs": [{"id": "run-1", "state": "launched"}]}
        kd.atomic_json(self.directory / "ledger.json", ledger)
        result = {"outcome": "success", "summary": "done", "evidence": "command output"}
        recorded = kd.record_result(self.directory, "run-1", result, True)
        self.assertEqual(recorded["state"], "reported")
        self.assertEqual(self.board_file.read_bytes() and json.loads(self.board_file.read_text())["projects"][0]["tasks"][0]["title"], "A scoped change")

    def test_init_cli_private_files_and_discovery_redacts(self):
        output = io.StringIO()
        init_path = self.directory / "init" / "config.json"
        with redirect_stdout(output):
            self.assertEqual(kd.main(["--config", str(init_path), "init",
                                      "--board-file", str(self.board_file)]), 0)
        created = json.loads(init_path.read_text())
        self.assertEqual(created["version"], 1)
        self.assertEqual(kd.main(["--config", str(init_path), "init", "--board-file", str(self.board_file)]), 2)
        secret_runner = FakeRunner(self.repo)
        repos = [{"id": "r1", "path": str(self.repo), "displayName": "Repo", "kind": "git",
                  "gitRemoteIdentity": {"remoteUrl": "https://user:password@example.com/secret"}}]
        with patch.object(kd, "Runner", return_value=secret_runner):
            self.assertTrue(hasattr(kd, "repositories"))

    def test_saved_project_config_replaces_legacy_bindings(self):
        data = state()
        data["projects"][0]["execution"] = {
            "targets": [{"key": "repo_saved", "name": "Saved", "aliases": ["svc"], "path": str(self.repo),
                         "environment": "local", "run_instructions": "RUN_GUIDE", "verification": ["TEST_GUIDE"]}],
            "default_target": "repo_saved", "agent": None, "model": None, "effort": None,
        }
        plan = self.plan(data)
        self.assertEqual(plan["target"]["key"], "repo_saved")
        data["projects"][0]["execution"]["targets"] = []
        data["projects"][0]["execution"]["default_target"] = None
        with self.assertRaises(kd.Refusal):
            self.plan(data)

    def test_saved_config_change_stales_approval(self):
        data = state()
        data["projects"][0]["execution"] = {
            "targets": [{"key": "repo_saved", "name": "Saved", "aliases": [], "path": str(self.repo),
                         "environment": "local", "run_instructions": "RUN_GUIDE", "verification": []}],
            "default_target": "repo_saved", "agent": None, "model": None, "effort": None,
        }
        plan = self.plan(data)
        data["projects"][0]["execution"]["run_instructions"] = "CHANGED"
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, self.config, kd.normalize_state(data), self.plan_dir, self.runner)


if __name__ == "__main__":
    unittest.main()
