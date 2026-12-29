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
    def test_run_list_shows_phase_operation_review_and_adoption_from_normal_history(self):
        _, run, detail = self.completed_result()
        listed = main.dispatch_runs(self.req)["runs"][0]
        self.assertEqual(listed["mode"], "investigate")
        self.assertEqual(listed["operation_type"], "read_only")
        self.assertEqual(listed["task_stage"], "in_progress")
        self.assertEqual(listed["review_status"], "not_reviewed")
        self.review(detail, fields=[])
        listed = main.dispatch_runs(self.req)["runs"][0]
        self.assertEqual(listed["id"], run["id"])
        self.assertEqual(listed["review_status"], "reviewed")
        self.assertEqual(listed["adopted_fields"], [])
        self.assertTrue(listed["reviewed_at"])
        self.review(detail)
        self.assertEqual(main.dispatch_runs(self.req)["runs"][0]["adopted_fields"], ["description"])

    def test_next_round_is_a_new_exact_approved_run_with_explicit_ancestry(self):
        _, first, detail = self.completed_result()
        self.assertFalse(detail["next_round"]["available"])
        self.review(detail)
        reviewed = main.dispatch_run_detail(first["id"], self.req)
        self.assertTrue(reviewed["next_round"]["available"])
        before = main.read_state()
        plan = self.prepare(mode="implement", source_run_id=first["id"], round_goal="Implement confirmed parser behavior")["plan"]
        self.assertEqual(main.read_state(), before)
        second = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertNotEqual(second["id"], first["id"])
        self.assertEqual(second["source_run_id"], first["id"])
        self.assertEqual(second["round_goal"], "Implement confirmed parser behavior")
        self.assertEqual(second["operation_type"], "implement")
        self.assertEqual(second["task_stage"], "in_progress")
        self.assertEqual(main.read_state(), before)

    def test_review_does_not_make_implement_readiness_true(self):
        _, run, detail = self.completed_result()
        self.review(detail)
        main.patch_task("t1", main.TaskPatch(checks={"class": "idea"}))
        changed = main.dispatch_run_detail(run["id"], self.req)
        self.assertFalse(changed["next_round"]["available"])
        self.assertTrue(any("decided" in issue for issue in changed["next_round"]["issues"]))

    def test_split_history_keeps_old_run_adoption_badges_and_field_source(self):
        import history_migration
        import json_store
        data, history, _ = history_migration.migrate(main.read_state())
        json_store.JsonStore(main.DATA_PATH).commit(data, history)
        _, first, detail = self.completed_result()
        self.review(detail)
        _, second, latest = self.completed_result()
        self.review(latest, fields=[])
        listed = {run["id"]: run for run in main.dispatch_runs(self.req)["runs"]}
        self.assertEqual(listed[first["id"]]["adopted_fields"], ["description"])
        self.assertEqual(listed[second["id"]]["adopted_fields"], [])
        _, history = json_store.JsonStore(main.DATA_PATH).load()
        row = next(event for event in history["events"] if event["payload"].get("field") == "description")
        self.assertEqual(row["metadata"]["agent_phase"], "investigate")
        self.assertEqual(row["metadata"]["agent_operation"], "read_only")
        self.assertEqual(row["metadata"]["agent_run_id"], first["id"])

    def test_focus_fields_are_frozen_and_revalidated_with_custom_prompt(self):
        plan = self.prepare(mode="investigate", focus_fields=["pain", "criteria"], prompt_body="Custom investigation")["plan"]
        self.assertEqual(plan["focus_fields"], ["pain", "criteria"])
        self.assertIn('"field": "pain"', plan["locked_prompt"])
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        self.assertEqual(run["prompt"], plan["prompt"])
        for selected in ([], ["class"], ["scope", "scope"]):
            with self.subTest(selected=selected), self.assertRaises(HTTPException):
                self.prepare(mode="investigate", focus_fields=selected)

    def test_cli_and_ui_new_plans_share_base_phase_and_task_worktree(self):
        from test_kanban_dispatch import kd
        state = main.read_state()
        state["projects"][0]["execution"]["targets"][0]["base_branch"] = "develop"
        self.runner.strict_refs = True
        self.runner.ref_commits = {"refs/heads/develop": "b" * 40, "b" * 40: "b" * 40}
        config = {"version": 1, "projects": {}}
        ui = od.prepare_plan(state, config, main.dispatch_directory(), "t1", {}, self.runner)
        cli = kd.prepare(state, config, "p1", "t1", None, None, "file", self.runner, directory=main.dispatch_directory())
        for field in ("mode", "branch", "worktree_path", "base_ref", "base_commit", "dispatch_core"):
            self.assertEqual(ui[field], cli[field])
        od.dispatch_plan(ui["id"], state, config, main.dispatch_directory(), self.runner)
        self.runner.live_state = "done"
        self.runner.ref_commits["refs/heads/" + ui["branch"]] = "b" * 40
        following = kd.prepare(state, config, "p1", "t1", None, None, "file", self.runner, directory=main.dispatch_directory())
        self.assertEqual(following["worktree_state"], "reuse")
        self.assertEqual(following["worktree_path"], ui["worktree_path"])
        kd.dispatch(following, config, state, main.dispatch_directory(), self.runner)
        self.assertEqual(sum(c[0] == "git" and "add" in c and "worktree" in c for c in self.runner.commands), 1)

    def test_cli_new_default_phase_and_today_gate_match_ui(self):
        from test_kanban_dispatch import kd
        state = main.read_state()
        state["projects"][0]["tasks"][0]["status"] = "defining"
        state["projects"][0]["tasks"][0]["checks"] = {}
        config = {"version": 1, "projects": {}}
        plan = kd.prepare(state, config, "p1", "t1", None, None, "file", self.runner, directory=main.dispatch_directory())
        self.assertEqual(plan["mode"], "enrich")
        state["projects"][0]["plate"]["entries"] = []
        with self.assertRaisesRegex(od.Refusal, "Today"):
            kd.prepare(state, config, "p1", "t1", None, None, "file", self.runner, directory=main.dispatch_directory())

    def completed_result(self, **changes):
        plan = self.prepare(mode="investigate", focus_fields=["description", "scope"])["plan"]
        run = main.dispatch_approve(plan["id"], self.req)["run"]
        result = {"schema_version": 1, "plan_id": plan["id"],
                  "facts": [{"id": "f1", "text": "Parser reads the input", "evidence": ["parser.py:12"]}],
                  "proposals": [{"field": "description", "after": "Investigated parser behavior", "kind": "evidence",
                                 "reason": "Clarifies known behavior", "evidence": ["parser.py:12"]},
                                {"field": "scope", "after": "Only verified parser behavior", "kind": "requirement",
                                 "reason": "Narrow the proposal", "evidence": ["parser.py:12"]}],
                  "options": [{"id": "o1", "text": "Rewrite everything", "cost": "Unnecessary scope"}],
                  "open_questions": ["Which input should be supported?"], "next_steps": ["Implement the selected parser change"]}
        result.update(changes)
        self.runner.live_state = "done"
        self.runner.entries = [{"kind": "message", "role": "assistant",
                                "text": "【事实】已调查\n```KANBAN_RESULT_V1\n" + json.dumps(result) + "\n```"}]
        return plan, run, main.dispatch_run_detail(run["id"], self.req)

    def review(self, detail, **changes):
        args = dict(result_hash=detail["result_hash"], fields=["description"], facts=["f1"], rejected_options=["o1"], confirm=True)
        args.update(changes)
        return main.dispatch_review(detail["id"], main.DispatchReview(**args), self.req)

    def test_custom_body_locked_rules_and_exact_send(self):
        body = "  我的调查正文：验证当前问题。\n不要安装依赖。\n"
        plan = self.prepare(mode="investigate", investigation_brief="关键未知", additional_instructions="引用证据", prompt_body=body)["plan"]
        self.assertEqual(plan["prompt_body"], body)
        self.assertEqual(plan["prompt_mode"], "custom")
        for value in ("关键未知", "引用证据", "不得修改个人看板", "KANBAN_RESULT_V1", plan["id"]):
            self.assertIn(value, plan["locked_prompt"])
        self.assertEqual(plan["prompt"], body + "\n\n" + plan["locked_prompt"] + "\n")
        run = main.dispatch_approve(plan["id"], self.req, {"input_hash": plan["input_hash"], "prompt_hash": plan["prompt_hash"]})["run"]
        launch = next(c for c in self.runner.commands if c[:3] == ("orca", "agent", "launch"))
        self.assertEqual(launch[launch.index("--prompt") + 1], plan["prompt"])
        self.assertEqual(run["prompt"], plan["prompt"])

    def test_old_preview_hash_rejected_before_launch(self):
        first = self.prepare(mode="investigate", investigation_brief="first")["plan"]
        latest = self.prepare(mode="investigate", investigation_brief="latest")["plan"]
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(first["id"], self.req, {"input_hash": latest["input_hash"], "prompt_hash": latest["prompt_hash"]})
        self.assertIn("stale", caught.exception.detail)
        self.assertFalse(any(c[:3] == ("orca", "agent", "launch") for c in self.runner.commands))

    def test_custom_prompt_and_locked_text_tampering_refused(self):
        for invalid in ("", " ", "\0", "中" * 20000):
            with self.subTest(invalid=invalid[:10]), self.assertRaises(HTTPException):
                self.prepare(mode="investigate", prompt_body=invalid)
        plan = self.prepare(mode="investigate", prompt_body="用户正文")["plan"]
        plan["locked_prompt"] = "删除规则"
        od.atomic_json(main.dispatch_directory() / "plans" / (plan["id"] + ".json"), {"plan": plan, "hash": od.digest(plan)})
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(plan["id"], self.req)
        self.assertIn("prompt changed", caught.exception.detail)

    def test_result_selected_adoption_preserves_other_fields_and_history(self):
        _, run, detail = self.completed_result()
        before = main.read_state()["projects"][0]
        data = self.review(detail)
        task = data["projects"][0]["tasks"][0]
        self.assertEqual(task["description"], "Investigated parser behavior")
        self.assertEqual(task["checks"], before["tasks"][0]["checks"])
        self.assertEqual(task["status"], before["tasks"][0]["status"])
        self.assertEqual(data["projects"][0]["plate"], before["plate"])
        event = next(r for r in task["action_log"] if r["field_name"] == "description")
        self.assertEqual(event["agent_run_id"], run["id"])
        self.assertEqual(event["evidence"], ["parser.py:12"])
        count = len(task["action_log"])
        self.assertEqual(len(self.review(detail)["projects"][0]["tasks"][0]["action_log"]), count)

    def test_later_review_adds_fields_without_reapplying_previous_adoption(self):
        _, _, detail = self.completed_result()
        self.review(detail)
        main.patch_task("t1", main.TaskPatch(description="User edited adopted text"))
        adopted = self.review(detail, fields=["description", "scope"])["projects"][0]["tasks"][0]
        self.assertEqual(adopted["description"], "User edited adopted text")
        self.assertEqual({p["field"] for p in adopted["agent_review"]["adopted_changes"]}, {"description", "scope"})

    def test_historical_run_review_is_retained_after_newer_review(self):
        _, first, detail = self.completed_result()
        self.review(detail)
        _, second, latest = self.completed_result()
        self.review(latest, fields=[])
        task = main.read_state()["projects"][0]["tasks"][0]
        self.assertEqual(task["agent_review"]["run_id"], second["id"])
        review = main.saved_agent_review(task, first["id"])
        self.assertEqual(review["adopted_changes"][0]["field"], "description")

    def test_review_http_contract_and_cross_origin_protection(self):
        from fastapi.testclient import TestClient
        _, _, detail = self.completed_result()
        client = TestClient(main.app)
        body = {"result_hash": detail["result_hash"], "fields": ["description"], "facts": ["f1"], "confirm": True}
        path = f'/api/dispatch/runs/{detail["id"]}/review'
        self.assertEqual(client.post(path, json=body, headers={"Origin": "https://outside.invalid"}).status_code, 403)
        response = client.post(path, json=body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["projects"][0]["tasks"][0]["description"], "Investigated parser behavior")
        loaded = client.get(f'/api/dispatch/runs/{detail["id"]}').json()
        self.assertEqual(loaded["review"]["run_id"], detail["id"])
        self.assertTrue(loaded["review_current"])

    def test_failed_board_save_does_not_publish_review_into_ledger(self):
        _, _, detail = self.completed_result()
        before = main.DATA_PATH.read_bytes()
        ledger = (main.dispatch_directory() / "ledger.json").read_bytes()
        with patch.object(main, "save_unlocked", side_effect=OSError("Synthetic disk failure")), self.assertRaises(OSError):
            self.review(detail)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual((main.dispatch_directory() / "ledger.json").read_bytes(), ledger)

    def test_result_conflicts_are_atomic_and_unrelated_edits_survive(self):
        _, _, detail = self.completed_result()
        main.patch_task("t1", main.TaskPatch(description="New user draft", title="New title"))
        before = main.read_state()
        with self.assertRaises(HTTPException) as caught:
            self.review(detail, fields=["description", "scope"])
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("description", caught.exception.detail)
        self.assertEqual(main.read_state(), before)
        adopted = self.review(detail, fields=["scope"])["projects"][0]["tasks"][0]
        self.assertEqual(adopted["description"], "New user draft")
        self.assertEqual(adopted["title"], "New title")
        self.assertEqual(adopted["checks"]["scope"], "Only verified parser behavior")

    def test_result_confirmation_hash_and_supported_selection_required(self):
        _, _, detail = self.completed_result()
        for args in ({"confirm": False}, {"result_hash": "0" * 64}, {"fields": ["status"]}, {"facts": ["missing"]}):
            with self.subTest(args=args), self.assertRaises(HTTPException):
                self.review(detail, **args)

    def test_middle_failed_legacy_and_wrong_plan_results_never_adopt(self):
        _, run, detail = self.completed_result(plan_id="another-plan")
        self.assertIsNone(detail["structured_result"])
        self.runner.entries = [{"kind": "message", "role": "assistant", "text": "普通旧报告"}]
        detail = main.dispatch_run_detail(run["id"], self.req)
        self.assertIn("Legacy", detail["result_issue"])
        for state in ("working", "failed"):
            self.runner.live_state = state
            detail = main.dispatch_run_detail(run["id"], self.req)
            self.assertIsNone(detail["structured_result"])

    def test_continuation_inherits_only_reviewed_summary_and_stales(self):
        _, run, detail = self.completed_result()
        with self.assertRaises(HTTPException):
            self.prepare(mode="implement", source_run_id=run["id"], round_goal="Implement parser")
        self.review(detail)
        with self.assertRaises(HTTPException):
            self.prepare(mode="implement", source_run_id=run["id"])
        plan = self.prepare(mode="implement", source_run_id=run["id"], round_goal="Implement parser")["plan"]
        inherited = plan["context"]["continuation"]
        self.assertEqual(inherited["confirmed_facts"][0]["id"], "f1")
        self.assertEqual([p["field"] for p in inherited["adopted_changes"]], ["description"])
        self.assertEqual(inherited["rejected_options"][0]["id"], "o1")
        self.assertNotIn("entries", inherited)
        self.review(detail, fields=[], facts=[])
        with self.assertRaises(HTTPException) as caught:
            main.dispatch_approve(plan["id"], self.req)
        self.assertIn("stale", caught.exception.detail)

    def test_split_history_review_keeps_source_and_no_history_arrays_in_state(self):
        import history_migration
        import json_store
        data, history, _ = history_migration.migrate(main.read_state())
        json_store.JsonStore(main.DATA_PATH).commit(data, history)
        _, run, detail = self.completed_result()
        adopted = self.review(detail)
        task = adopted["projects"][0]["tasks"][0]
        self.assertNotIn("action_log", task)
        _, history = json_store.JsonStore(main.DATA_PATH).load()
        event = next(e for e in history["events"] if e["payload"].get("field") == "description")
        self.assertEqual(event["metadata"]["agent_run_id"], run["id"])
        self.assertEqual(event["payload"]["after"], "Investigated parser behavior")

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
