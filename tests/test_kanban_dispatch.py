"""Round-one tests: no personal board, network or actual Orca mutation."""

import copy
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from datetime import date
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error


SCRIPT = Path(__file__).resolve().parents[1] / ".agents/skills/kanban-dispatch/scripts/kanban_dispatch.py"
spec = importlib.util.spec_from_file_location("kanban_dispatch", SCRIPT)
kd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kd)


def task(task_id="t1", **changes):
    value = {"id": task_id, "title": "A scoped change", "status": "in_progress", "priority": 2,
             "description": "A literal $(do-not-execute) `task`", "attention_action": "none",
             "checks": {"class": "decided", "scope": "Only the parser", "deliverable": "A tested parser",
                        "criteria": "Regression test passes", "who": "Owner"}}
    value.update(changes)
    return value


def state(tasks=None, entries=None, closed=False):
    return {"projects": [{"id": "p1", "name": "Project", "tasks": tasks or [task()],
                          "plate": {"closed": closed, "entries": entries or []}}],
            "settings": {"daily_bandwidth": 6}}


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
        self.defaults = [{"id": "test-agent", "default": True}]

    def git(self, path, *args):
        self.commands.append(("git", str(path), *args))
        if args == ("rev-parse", "--show-toplevel"):
            return 0, str(path), ""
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
        self.directory = Path(temporary.name)
        self.repo = self.directory / "repo with spaces"
        self.repo.mkdir()
        self.board_file = self.directory / "board.json"
        self.board_file.write_text(json.dumps(state()))
        self.config = {"version": 1, "board_file": str(self.board_file), "api_url": "http://127.0.0.1:12345",
                       "projects": {"p1": {"targets": [{"key": "service", "path": str(self.repo), "confirmed": True,
                                                        "environment": "local", "verification": ["Run tests"]}],
                                            "agent": None, "task_overrides": {}}}}
        self.runner = FakeRunner(self.repo)

    def plan(self, data=None, **changes):
        options = dict(project_id="p1", task_id="t1", key=None, mode=None, source="file", runner=self.runner)
        options.update(changes)
        return kd.prepare(kd.normalize_state(data or state()), self.config, **options)

    def test_union_and_completed_filter(self):
        data = state([task("today"), task("high", priority=1), task("urgent", priority=0),
                      task("block", status="blocked"), task("risk", attention_action="at_risk"),
                      task("due", deadline="2026-12-25"), task("normal"), task("archive", status="archived", priority=0),
                      task("delivered", status="delivering", priority=0)],
                     [{"task_id": "today", "active": True, "bandwidth": 2}])
        result = kd.analyze(kd.normalize_state(data), self.config, date(2026, 12, 24))
        self.assertEqual(result["tasks"][0]["task_id"], "today")
        self.assertEqual({r["task_id"] for r in result["tasks"]}, {"today", "high", "urgent", "block", "risk", "due"})
        self.assertEqual(next(r for r in result["tasks"] if r["task_id"] == "block")["action"], "follow_up_dependency")

    def test_today_persists_and_delivering_keeps_hours(self):
        data = state([task(status="delivering")], [{"task_id": "t1", "active": True, "bandwidth": 2, "at": "2020-01-01"}])
        result = kd.analyze(kd.normalize_state(data), self.config)
        self.assertEqual(result["allocated"], 2)
        self.assertEqual(result["tasks"][0]["action"], "review_delivery")
        self.assertFalse(result["tasks"][0]["can_prepare"])

    def test_closed_plate_and_invalid_references(self):
        entries = [{"task_id": "t1", "active": True}, {"task_id": "missing", "active": True}]
        self.assertEqual(kd.today_entries(state(entries=entries, closed=True)["projects"][0]), {})
        self.assertEqual(kd.today_entries(state([task(status="archived")], entries)["projects"][0]), {})

    def test_parent_child_and_duplicate_today_deduplication(self):
        data = state([task("parent"), task("child", parent_id="parent"), task("sibling", parent_id="parent")],
                     [{"task_id": "child", "active": True, "bandwidth": 1},
                      {"task_id": "child", "active": True, "bandwidth": 8},
                      {"task_id": "parent", "active": True, "bandwidth": 8},
                      {"task_id": "sibling", "active": True, "bandwidth": 2}])
        result = kd.analyze(kd.normalize_state(data), self.config)
        self.assertEqual(result["allocated"], 3)
        self.assertEqual({r["task_id"] for r in result["tasks"]}, {"child", "sibling"})

    def test_global_capacity_and_missing_allocation(self):
        data = state(entries=[{"task_id": "t1", "active": True, "bandwidth": 4}])
        other = state([task("t2")], [{"task_id": "t2", "active": True, "bandwidth": 3}])["projects"][0]
        other["id"] = "p2"
        data["projects"].append(other)
        result = kd.analyze(kd.normalize_state(data), self.config)
        self.assertEqual(result["remaining"], -1)
        self.assertTrue(result["over_capacity"])
        for value in (None, True, float("nan"), -1, 25):
            data["projects"][0]["plate"]["entries"][0]["bandwidth"] = value
            self.assertEqual(kd.analyze(kd.normalize_state(data), self.config)["unallocated_entries"], 1)

    def test_legacy_normalized_only_in_memory(self):
        original = state([task(status="doing", attention_action=None, stress_type="unknown-old", block_reason="Old note")])
        before = copy.deepcopy(original)
        value = kd.normalize_state(original)["projects"][0]["tasks"][0]
        self.assertEqual(original, before)
        self.assertEqual(value["status"], "in_progress")
        self.assertEqual(value["attention_action"], "at_risk")
        self.assertEqual(value["attention_note"], "Old note")

    def test_canonical_attention_precedence_and_all_legacy_labels(self):
        for alias, expected in kd.ATTENTION_ALIASES.items():
            legacy = task(stress_type=alias)
            del legacy["attention_action"]
            self.assertEqual(kd.normalize_state(state([legacy]))["projects"][0]["tasks"][0]["attention_action"], expected)
        current = task(attention_action="clarify", attention_note="", stress_type="challenge", block_reason="stale")
        normalized = kd.normalize_state(state([current]))["projects"][0]["tasks"][0]
        self.assertEqual(normalized["attention_action"], "clarify")
        self.assertEqual(normalized["attention_note"], "")
        current["delivery_risk"] = True
        self.assertEqual(kd.normalize_state(state([current]))["projects"][0]["tasks"][0]["attention_action"], "at_risk")

    def test_no_checks_snapshot_can_prepare_investigation(self):
        value = task()
        del value["checks"]
        self.assertEqual(self.plan(state([value]), mode="investigate")["mode"], "investigate")

    def test_unconfirmed_candidate_addresses_are_visible_but_not_ready(self):
        self.config["projects"]["p1"]["targets"][0]["confirmed"] = False
        result = kd.analyze(kd.normalize_state(state([task(priority=1)])), self.config)["tasks"][0]
        self.assertEqual(result["repo_candidates"][0]["path"], str(self.repo))
        self.assertFalse(result["can_prepare"])

    def test_large_prompt_refuses_instead_of_truncating(self):
        with self.assertRaisesRegex(kd.Refusal, "100 KB"):
            self.plan(state([task(description="x" * 100_001)]))

    def test_unknown_status_and_duplicate_ids_refuse(self):
        for data in (state([task(status="invented")]), state([task(), task()])):
            with self.assertRaises(kd.Refusal):
                kd.normalize_state(data)

    def test_file_analysis_no_board_or_ledger_write(self):
        before = self.board_file.read_bytes()
        data, workflow, source, _ = kd.load_board(self.config, "file")
        self.assertEqual(kd.analyze(data, self.config)["tasks"], [])
        self.assertEqual(self.board_file.read_bytes(), before)
        self.assertIsNone(workflow)
        self.assertEqual(source, "file")
        self.assertFalse((self.directory / "ledger.json").exists())

    def test_loopback_only_and_no_credential_url(self):
        for url in ("https://example.com", "http://user:secret@localhost", "http://localhost/api", "http://localhost?token=secret"):
            self.config["api_url"] = url
            with self.assertRaises(kd.Refusal):
                kd.load_board(self.config, "auto")

    def test_api_success_uses_workflow(self):
        with patch.object(kd, "fetch_json", side_effect=[state(), {"transitions": {}}]) as fetch:
            _, workflow, source, warnings = kd.load_board(self.config)
        self.assertEqual(source, "api")
        self.assertEqual(workflow, {"transitions": {}})
        self.assertEqual([c.args[0].split("/")[-1] for c in fetch.call_args_list], ["state", "workflow"])
        self.assertTrue(warnings)

    def test_connection_fallback_but_never_http_error(self):
        with patch.object(kd, "fetch_json", side_effect=urllib.error.URLError(ConnectionRefusedError())):
            self.assertEqual(kd.load_board(self.config, "auto")[2], "file")
            with self.assertRaises(kd.Refusal):
                kd.load_board(self.config, "api")
        for code in (302, 404, 500):
            with patch.object(kd, "fetch_json", side_effect=urllib.error.HTTPError("url", code, "failure", {}, None)):
                with self.assertRaisesRegex(kd.Refusal, "no file fallback"):
                    kd.load_board(self.config, "auto")

    def test_invalid_workflow_and_tls_failure_never_fallback(self):
        with patch.object(kd, "fetch_json", side_effect=[state(), {}]):
            with self.assertRaisesRegex(kd.Refusal, "workflow"):
                kd.load_board(self.config)
        with patch.object(kd, "fetch_json", side_effect=urllib.error.URLError("certificate verify failed")):
            with self.assertRaises(kd.Refusal):
                kd.load_board(self.config)

    def test_unconfirmed_ambiguous_remote_refuse(self):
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
        with self.assertRaisesRegex(kd.Refusal, "local"):
            self.plan()

    def test_task_override_and_explicit_repo_precedence(self):
        binding = self.config["projects"]["p1"]
        binding["targets"].append(dict(binding["targets"][0], key="other"))
        binding["default_target"] = "service"
        binding["task_overrides"] = {"t1": {"repo": "other", "mode": "investigate"}}
        self.assertEqual(self.plan()["target"]["key"], "other")
        self.assertEqual(self.plan(key="service")["target"]["key"], "service")

    def test_missing_agreement_blocked_and_completed_never_implement(self):
        for data in (state([task(checks={})]), state([task(status="blocked")]), state([task(status="backlog")]),
                     state([task(checks=dict(task()["checks"], **{"class": "idea"}))])):
            with self.assertRaises(kd.Refusal):
                self.plan(data)
        self.assertIn("Read-only investigation", self.plan(state([task(status="blocked", checks={})]), mode="investigate")["prompt"])
        for status in ("delivering", "archived"):
            with self.assertRaises(kd.Refusal):
                self.plan(state([task(status=status)]), mode="investigate")

    def test_prompt_is_bounded_literal_and_prepare_never_launches(self):
        plan = self.plan(state([task(), task("unrelated", description="DO_NOT_SEND")]))
        self.assertIn("$(do-not-execute)", plan["prompt"])
        self.assertNotIn("DO_NOT_SEND", plan["prompt"])
        self.assertIn("Run tests", plan["prompt"])
        self.assertIn("Do not modify the personal kanban", plan["prompt"])
        self.assertFalse(any(c[1:3] in [("agent", "launch"), ("worktree", "create")] for c in self.runner.commands))

    def test_discovery_redacts_metadata(self):
        result = kd.repositories(self.runner)
        self.assertNotIn("SECRET", json.dumps(result))
        self.assertEqual(set(result[0]), {"id", "path", "name", "kind"})

    def test_unique_default_agent_and_effort_requires_model(self):
        self.runner.defaults = []
        with self.assertRaises(kd.Refusal):
            self.plan()
        self.runner.defaults = [{"id": "chosen", "default": False}]
        self.config["projects"]["p1"]["agent"] = "chosen"
        self.assertEqual(self.plan()["agent"]["id"], "chosen")
        self.config["projects"]["p1"]["effort"] = "high"
        with self.assertRaises(kd.Refusal):
            self.plan()

    def test_safe_dispatch_unsets_upstream_before_launch_never_focuses(self):
        plan = self.plan()
        self.runner.upstream = "origin/main"
        before = self.board_file.read_bytes()
        run = kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)
        self.assertEqual(run["state"], "launched")
        self.assertEqual(run["agent_handle"], "orca_session_id:agent-1")
        launch = next(c for c in self.runner.commands if c[1:3] == ("agent", "launch"))
        create = next(c for c in self.runner.commands if c[1:3] == ("worktree", "create"))
        self.assertIn("id:repo-test", create)
        self.assertIn("--no-parent", create)
        self.assertIn("skip", create)
        self.assertNotIn("--agent", create)
        self.assertNotIn("--activate", create)
        self.assertNotIn("--focus", launch)
        self.assertEqual(launch[-1], plan["prompt"])
        unsets = [c for c in self.runner.commands if "--unset-all" in c]
        self.assertEqual(len(unsets), 2)
        self.assertLess(self.runner.commands.index(unsets[-1]), self.runner.commands.index(launch))
        self.assertEqual(self.board_file.read_bytes(), before)

    def test_stale_task_and_config_refuse_before_mutation(self):
        plan = self.plan()
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, self.config, kd.normalize_state(state([task(title="Changed")])), self.directory, self.runner)
        other = copy.deepcopy(self.config)
        other["projects"]["p1"]["agent"] = "another"
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, other, kd.normalize_state(state()), self.directory, self.runner)
        self.assertFalse(any(c[1:3] == ("worktree", "create") for c in self.runner.commands))

    def test_changed_child_invalidates_approval(self):
        data = state([task(), task("child", parent_id="t1")])
        plan = self.plan(data)
        data["projects"][0]["tasks"][1]["title"] = "Changed child"
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, self.config, kd.normalize_state(data), self.directory, self.runner)

    def test_duplicates_and_family_overlap_refuse(self):
        data = kd.normalize_state(state([task(), task("child", parent_id="t1")]))
        plan = self.plan(data)
        kd.dispatch(plan, self.config, data, self.directory, self.runner)
        for second in (plan, self.plan(data), self.plan(data, task_id="child")):
            with self.assertRaises(kd.Refusal):
                kd.dispatch(second, self.config, data, self.directory, self.runner)
        self.assertEqual(sum(c[1:3] == ("worktree", "create") for c in self.runner.commands), 1)

    def test_concurrent_dispatches_reserve_task_only_once(self):
        plans = [self.plan(), self.plan()]

        def attempt(plan):
            try:
                return kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)["state"]
            except kd.Refusal:
                return "refused"

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(attempt, plans)), ["launched", "refused"])
        self.assertEqual(len(kd.load_ledger(self.directory)["runs"]), 1)
        self.assertEqual(sum(c[1:3] == ("worktree", "create") for c in self.runner.commands), 1)

    def test_unsafe_git_never_launches(self):
        plan = self.plan()
        for problem in ("branch", "common", "upstream"):
            directory = self.directory / problem
            runner = FakeRunner(self.repo)
            if problem == "branch":
                runner.branch = "main"
            if problem == "common":
                runner.bad_common = True
            if problem == "upstream":
                runner.upstream_error = "fatal: other error"
            with self.assertRaisesRegex(kd.Refusal, "reconciliation"):
                kd.dispatch(plan, self.config, kd.normalize_state(state()), directory, runner)
            self.assertFalse(any(c[1:3] == ("agent", "launch") for c in runner.commands))
            self.assertEqual(kd.load_ledger(directory)["runs"][0]["state"], "unknown")

    def test_lost_reply_retains_reservation_and_recovery_id(self):
        plan = self.plan()
        self.runner.launch_reply = {"ok": False, "error": {"operationId": "operation-keep", "message": "lost reply"}}
        with self.assertRaises(kd.Refusal):
            kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)
        run = kd.load_ledger(self.directory)["runs"][0]
        self.assertEqual(run["state"], "unknown")
        self.assertIn("operation-keep", json.dumps(run))
        with self.assertRaises(kd.Refusal):
            kd.dispatch(self.plan(), self.config, kd.normalize_state(state()), self.directory, self.runner)
        self.assertEqual(sum(c[1:3] == ("agent", "launch") for c in self.runner.commands), 1)

    def test_unproven_prompt_and_timeout_are_not_success(self):
        plan = self.plan()
        for problem in ("prompt", "timeout"):
            runner = FakeRunner(self.repo)
            if problem == "prompt":
                runner.launch_reply = {"ok": True, "result": {"outcome": {"handle": "agent", "kind": "structured"}}}
            else:
                runner.launch_error = kd.Refusal("timeout")
            with self.assertRaises(kd.Refusal):
                kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory / problem, runner)

    def test_terminal_prompt_receipt_is_supported(self):
        plan = self.plan()
        self.runner.launch_reply = {"ok": True, "result": {"outcome": {"kind": "terminal", "handle": "terminal-handle"},
                                                          "prompt": {"outcome": "handed-to-terminal"}}}
        result = kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)
        self.assertEqual(result["agent_kind"], "terminal")

    def test_create_error_never_launches_and_retains_request_id(self):
        plan = self.plan()
        self.runner.create_reply = {"ok": False, "error": {"requestId": "request-keep"}}
        with self.assertRaises(kd.Refusal):
            kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)
        self.assertIn("request-keep", json.dumps(kd.load_ledger(self.directory)))
        self.assertFalse(any(c[1:3] == ("agent", "launch") for c in self.runner.commands))

    def test_tampered_plan_cli_refuses_before_orca(self):
        config_path = self.directory / "config.json"
        kd.atomic_json(config_path, self.config)
        plan = self.plan()
        envelope = {"plan": plan, "hash": kd.digest(plan)}
        plan["prompt"] = "Tampered"
        kd.atomic_json(self.directory / "plans" / (plan["id"] + ".json"), envelope)
        with patch.object(kd, "Runner") as runner, redirect_stderr(io.StringIO()):
            self.assertEqual(kd.main(["--config", str(config_path), "dispatch", "--approve", plan["id"]]), 2)
        runner.assert_not_called()

    def test_result_needs_evidence_confirmation_and_never_changes_board(self):
        plan = self.plan()
        run = kd.dispatch(plan, self.config, kd.normalize_state(state()), self.directory, self.runner)
        before = self.board_file.read_bytes()
        result = {"outcome": "success", "summary": "Tests passed; awaiting acceptance", "evidence": "Verified worker ended"}
        with self.assertRaises(kd.Refusal):
            kd.record_result(self.directory, run["id"], result, False)
        with self.assertRaises(kd.Refusal):
            kd.record_result(self.directory, run["id"], dict(result, evidence=""), True)
        self.assertEqual(kd.record_result(self.directory, run["id"], result, True)["state"], "reported")
        self.assertEqual(self.board_file.read_bytes(), before)
        with self.assertRaises(kd.Refusal):
            kd.record_result(self.directory, run["id"], result, True)

    def test_init_cli_private_files_no_overwrite_and_no_ledger(self):
        config_path = self.directory / "local" / "config.json"
        args = ["--config", str(config_path), "init", "--board-file", str(self.board_file)]
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(kd.main(args), 0)
            self.assertEqual(kd.main(args), 2)
            self.assertEqual(kd.main(["--config", str(config_path), "analyze", "--source", "file"]), 0)
        self.assertEqual(config_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(kd.read_json(config_path)["projects"]["p1"]["targets"], [])
        self.assertFalse((config_path.parent / "ledger.json").exists())

    def test_confirm_candidate_is_explicit_and_preserves_path(self):
        config_path = self.directory / "config.json"
        self.config["projects"]["p1"]["targets"][0]["confirmed"] = False
        kd.atomic_json(config_path, self.config)
        before = self.board_file.read_bytes()
        with patch.object(kd, "Runner", return_value=self.runner), redirect_stdout(io.StringIO()):
            self.assertEqual(kd.main(["--config", str(config_path), "confirm-target", "--project", "p1", "--key", "service", "--default"]), 0)
        binding = kd.read_json(config_path)["projects"]["p1"]
        self.assertTrue(binding["targets"][0]["confirmed"])
        self.assertEqual(binding["targets"][0]["path"], str(self.repo))
        self.assertEqual(binding["default_target"], "service")
        self.assertEqual(self.board_file.read_bytes(), before)
        self.assertFalse(any(c[1:3] == ("worktree", "create") for c in self.runner.commands))

    def test_discovery_cli_query_and_pagination(self):
        output = io.StringIO()
        with patch.object(kd, "Runner", return_value=self.runner), redirect_stdout(output):
            self.assertEqual(kd.main(["discover", "--query", "Test", "--limit", "1"]), 0)
        result = json.loads(output.getvalue())
        self.assertEqual(result["total"], 1)
        self.assertIsNone(result["next_offset"])
        self.assertNotIn("SECRET", output.getvalue())

    def test_orca_selection_never_falls_back(self):
        with patch.dict(kd.os.environ, {"ORCA_CLI_COMMAND": "/exact/orca"}):
            with patch.object(kd.subprocess, "run", side_effect=FileNotFoundError("missing")) as call:
                with self.assertRaisesRegex(kd.Refusal, "/exact/orca"):
                    kd.Runner().orca("repo", "list")
            self.assertEqual(call.call_args.args[0], ["/exact/orca", "repo", "list", "--environment", "local", "--json"])

    def saved_state(self, tasks=None):
        data = state(tasks)
        data["projects"][0]["execution"] = {
            "targets": [{"key": "repo_saved", "name": "CPS Service", "aliases": ["svc"], "path": str(self.repo),
                         "environment": "local", "run_instructions": "RUN_GUIDE", "verification": ["TEST_GUIDE"]}],
            "default_target": "repo_saved", "agent": None, "model": None, "effort": None,
        }
        return kd.normalize_state(data)

    def test_saved_project_config_replaces_legacy_bindings_and_overrides(self):
        self.config["projects"]["p1"]["task_overrides"] = {"t1": {"repo": "service", "mode": "investigate"}}
        data = self.saved_state()
        plan = self.plan(data)
        self.assertEqual(plan["target"]["key"], "repo_saved")
        self.assertEqual(plan["mode"], "implement")
        self.assertIn("RUN_GUIDE", plan["prompt"])
        self.assertIn("TEST_GUIDE", plan["prompt"])
        self.assertEqual(kd.effective_config(data, self.config)["projects"]["p1"]["binding_source"], "project")
        self.assertEqual(self.config["projects"]["p1"]["targets"][0]["key"], "service")

    def test_explicit_empty_project_config_never_falls_back(self):
        data = self.saved_state([task(priority=1)])
        data["projects"][0]["execution"] = {"targets": [], "default_target": None}
        report = kd.analyze(data, self.config)["tasks"][0]
        self.assertEqual(report["repo_candidates"], [])
        self.assertEqual(report["mapping_source"], "project")
        self.assertFalse(report["can_prepare"])
        with self.assertRaises(kd.Refusal):
            self.plan(data)

    def test_project_repo_name_alias_and_default_selection(self):
        data = self.saved_state([task(title="Investigate SVC parser", priority=1)])
        report = kd.analyze(data, self.config)["tasks"][0]
        self.assertEqual(report["target"]["selection"], "task_alias")
        self.assertEqual(self.plan(data, key="svc")["target"]["key"], "repo_saved")
        self.assertEqual(self.plan(data, key="CPS Service")["target"]["key"], "repo_saved")
        data["projects"][0]["tasks"][0]["title"] = "svcparser is not the alias"
        self.assertEqual(kd.analyze(data, self.config)["tasks"][0]["target"]["selection"], "default")

    def test_multiple_alias_mentions_refuse_even_when_default_exists(self):
        data = self.saved_state([task(title="Compare svc and bench", priority=1)])
        other = self.directory / "benchmark"
        other.mkdir()
        data["projects"][0]["execution"]["targets"].append({"key": "repo_bench", "name": "Benchmark", "aliases": ["bench"], "path": str(other)})
        report = kd.analyze(data, self.config)["tasks"][0]
        self.assertIn("multiple", report["mapping_error"])
        self.assertIsNone(report["target"])
        self.assertEqual(self.plan(data, key="svc")["target"]["key"], "repo_saved")

    def test_saved_repo_rename_keeps_identity_and_default(self):
        data = self.saved_state()
        data["projects"][0]["execution"]["targets"][0].update(name="Renamed repo", aliases=["new-alias"])
        plan = self.plan(data, key="new-alias")
        self.assertEqual(plan["target"]["key"], "repo_saved")

    def test_saved_config_change_stales_approval_but_old_binding_change_does_not(self):
        data = self.saved_state()
        plan = self.plan(data)
        altered = copy.deepcopy(data)
        altered["projects"][0]["execution"]["targets"][0]["run_instructions"] = "Changed requirements"
        with self.assertRaisesRegex(kd.Refusal, "stale"):
            kd.dispatch(plan, self.config, altered, self.directory, self.runner)
        local = copy.deepcopy(self.config)
        local["projects"]["p1"]["targets"] = []
        self.assertEqual(kd.dispatch(plan, local, data, self.directory, self.runner)["state"], "launched")

    def test_invalid_saved_config_refuses_without_legacy_fallback(self):
        data = self.saved_state()
        data["projects"][0]["execution"] = None
        with self.assertRaisesRegex(kd.Refusal, "no legacy fallback"):
            kd.analyze(data, self.config)

    def test_legacy_confirm_refuses_configured_project_without_writing(self):
        self.board_file.write_text(json.dumps(self.saved_state()))
        config_path = self.directory / "config.json"
        kd.atomic_json(config_path, self.config)
        before = config_path.read_bytes()
        output = io.StringIO()
        with patch.object(kd, "Runner", return_value=self.runner), redirect_stderr(output):
            self.assertEqual(kd.main(["--config", str(config_path), "confirm-target", "--project", "p1", "--key", "service"]), 2)
        self.assertIn("Project settings", output.getvalue())
        self.assertEqual(config_path.read_bytes(), before)

    def test_page_configured_project_analyzes_without_legacy_file(self):
        data = self.saved_state([task(priority=1)])
        (self.directory / "data.json").write_text(json.dumps(data))
        output = io.StringIO()
        with patch.object(kd, "ROOT", self.directory), redirect_stdout(output):
            self.assertEqual(kd.main(["analyze", "--source", "file"]), 0)
        report = json.loads(output.getvalue())
        self.assertEqual(report["tasks"][0]["mapping_source"], "project")
        self.assertTrue(report["tasks"][0]["can_prepare"])
        self.assertFalse((self.directory / ".kanban-dispatch").exists())


if __name__ == "__main__":
    unittest.main()
