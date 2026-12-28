"""New-task skill: private drafts, exact approval, one-shot API and isolated board safety."""

import copy
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch


SCRIPT = Path(__file__).resolve().parents[1] / ".agents/skills/kanban-task-create/scripts/task_create.py"
spec = importlib.util.spec_from_file_location("kanban_task_create", SCRIPT)
tc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tc)


def draft(**overrides):
    values = {"草稿 ID": "create_example", "项目 ID": "p", "初始状态": "backlog",
              "标题": "验证导出映射并给出可用性结论", "描述": "保留已有数据；研究导出是否可用。",
              "Scope": "- 检查约定样例的导出字段。\n- 不含导入。", "Criteria": "说明结果及尚未验证的边界。",
              "原始描述": "想验证导出。", "补充说明": "Scope 是建议，不宣称已约定。", "待确认问题": ""}
    values.update(overrides)
    return "# 新任务草稿\n\n" + "\n".join("## " + k + "\n" + v + "\n" for k, v in values.items())


def board():
    return {"projects": [{"id": "p", "name": "Example", "tasks": [
        {"id": "original", "title": "保留原任务", "status": "backlog", "parent_id": None,
         "description": "Original text", "checks": {}, "priority": 2, "progress": 0,
         "started_at": None, "deadline": None}], "milestones": [], "stakeholders": []}]}


class PrivateFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.addCleanup(patch.stopall)
        patch.object(tc, "ROOT", root).start()
        patch.object(tc, "PRIVATE", root / ".kanban-task-create").start()
        tc.PRIVATE.mkdir()
        self.path = tc.PRIVATE / "example.md"
        self.path.write_text(draft(), encoding="utf-8")

    def preview(self):
        return tc.run("preview", self.path)


class PrivateDraftTests(PrivateFixture):
    def test_preview_exact_payload_no_network_or_file_writes(self):
        before = {p: p.read_bytes() for p in tc.PRIVATE.iterdir()}
        with patch.object(tc.reorg, "BoardAPI") as api:
            result = self.preview()
        api.assert_not_called()
        self.assertEqual(before, {p: p.read_bytes() for p in tc.PRIVATE.iterdir()})
        self.assertTrue(result["ready_for_confirmation"])
        self.assertEqual(result["payload"]["checks"]["scope"], "- 检查约定样例的导出字段。\n- 不含导入。")
        self.assertNotIn("原始描述", result["payload"])
        self.assertNotIn("补充说明", result["payload"])
        self.assertEqual(result["defaults"]["priority"], 2)
        self.assertFalse(result["defaults"]["Today"])

    def test_init_exclusive_private_no_api(self):
        with patch.object(tc.reorg, "BoardAPI") as api, redirect_stdout(io.StringIO()):
            self.assertEqual(tc.main(["init", "--draft", "new.md"]), 0)
        api.assert_not_called()
        new = tc.PRIVATE / "new.md"
        self.assertIn("## 原始描述", new.read_text())
        self.assertEqual(new.stat().st_mode & 0o777, 0o600)
        original = new.read_bytes()
        with redirect_stderr(io.StringIO()):
            self.assertEqual(tc.main(["init", "--draft", "new.md"]), 2)
        self.assertEqual(new.read_bytes(), original)

    def test_apply_needs_exact_approval_ack_and_resolved_questions_before_api(self):
        digest = self.preview()["draft_sha256"]
        for approved, ack in [(None, True), ("0" * 64, True), (digest, False)]:
            with patch.object(tc.reorg, "BoardAPI") as api, self.assertRaises(tc.Error):
                tc.run("apply", self.path, approved, ack)
            api.assert_not_called()
        self.path.write_text(draft(**{"待确认问题": "接收方是谁？"}))
        result = self.preview()
        self.assertFalse(result["ready_for_confirmation"])
        with patch.object(tc.reorg, "BoardAPI") as api, self.assertRaises(tc.Error):
            tc.run("apply", self.path, result["draft_sha256"], True)
        api.assert_not_called()

    def test_any_edit_invalidates_confirmation_including_notes(self):
        digest = self.preview()["draft_sha256"]
        self.path.write_text(draft(**{"补充说明": "用户的新编辑"}))
        with patch.object(tc.reorg, "BoardAPI") as api, self.assertRaises(tc.Error):
            tc.run("apply", self.path, digest, True)
        api.assert_not_called()

    def test_paths_escape_env_and_symlink_rejected(self):
        (tc.PRIVATE / "link.md").symlink_to(self.path)
        for path in [tc.ROOT / "data.json", tc.ROOT / "history.json", "../outside.md", ".env.local",
                     "link.md", tc.PRIVATE / "../outside.md"]:
            with self.subTest(path=path), self.assertRaises(tc.Error):
                tc.private_path(path, ".md")
        self.assertEqual(tc.private_path("example.md", ".md"), self.path)
        self.assertEqual(tc.private_path(".kanban-task-create/example.md", ".md"), self.path)

    def test_parent_symlink_rejected(self):
        (tc.PRIVATE / "linked").symlink_to(tc.ROOT, target_is_directory=True)
        with self.assertRaises(tc.Error):
            tc.private_path("linked/new.md", ".md")

    def test_unknown_duplicate_and_disallowed_fields_rejected(self):
        for text in [draft() + "\n## 标题\nSecond", draft() + "\n## priority\n0",
                     draft() + "\n## Parent ID\noriginal", draft() + "\n## When\n2027-01-01",
                     draft().replace("## 标题", "## Title"), draft() + "\n##\n"]:
            with self.subTest(text=text[-50:]), self.assertRaises(tc.Error):
                tc.parse_draft(text)

    def test_invalid_id_title_status_and_lengths(self):
        for field, value in [("草稿 ID", "../bad"), ("项目 ID", ""), ("标题", ""),
                             ("标题", "x" * 201), ("标题", "one\ntwo"), ("描述", "x" * 4001),
                             ("Attention note", "x" * 501), ("Scope", "x" * 4001),
                             ("初始状态", "in_progress"), ("初始状态", "done")]:
            with self.subTest(field=field), self.assertRaises(tc.Error):
                tc.parse_draft(draft(**{field: value}))
        with self.assertRaises(tc.Error):
            tc.parse_draft(draft() + "x" * (256 * 1024))

    def test_empty_optional_fields_omitted_and_internal_heading_preserved(self):
        plan, questions = tc.parse_draft(draft(**{"描述": "", "Scope": "### 边界\n- 保留。"}))
        self.assertNotIn("description", plan["operations"][0]["body"])
        self.assertEqual(plan["operations"][0]["body"]["checks"]["scope"], "### 边界\n- 保留。")
        self.assertEqual(questions, "")

    def test_corrupt_or_mismatched_attempt_fails_closed(self):
        plan, _, digest = tc.read_draft(self.path)
        path = tc.record_path(plan)
        path.parent.mkdir()
        for record in [None, {}, {"version": 1, "plan": plan, "draft_sha256": "other"}]:
            path.write_text(json.dumps(record))
            api = Mock()
            with self.subTest(record=record), self.assertRaises(tc.Error):
                tc.run("apply", self.path, digest, True, api=api)
            api.request.assert_not_called()
        path.write_text("partial")
        with self.assertRaises(ValueError):
            tc.run("verify", self.path, api=Mock())


class IsolatedAPITests(PrivateFixture):
    # Keep all runtime I/O inside this temporary fixture, never the personal board.
    def setUp(self):
        super().setUp()
        import main
        from history_client import HistoryClient
        self.main = main
        old = main.DATA_PATH, main.BACKUP_DIR
        self.addCleanup(lambda: self.restore(old))
        main.DATA_PATH, main.BACKUP_DIR = tc.ROOT / "data.json", tc.ROOT / "backups"
        main.DATA_PATH.write_text(json.dumps(board()), encoding="utf-8")
        self.client = HistoryClient()
        self.calls, self.fail_mode, self.unexpected = [], None, None
        owner = self

        class Adapter:
            def request(self, method, path, body=None, request_id=None):
                owner.calls.append((method, path, copy.deepcopy(body), request_id))
                if method != "GET":
                    plan, _, digest = tc.read_draft(owner.path)
                    record = json.loads(tc.record_path(plan).read_text())
                    assert record["draft_sha256"] == digest
                    assert record["mutation_id"] == request_id
                    if owner.fail_mode == "before":
                        raise TimeoutError("Before commit")
                response = owner.client.request(method, path, json=body,
                                                headers={"X-Mutation-ID": request_id} if request_id else {})
                response.raise_for_status()
                if method != "GET" and owner.unexpected:
                    owner.unexpected()
                if method != "GET" and owner.fail_mode == "after":
                    raise TimeoutError("After commit")
                return response.json()

        self.api = Adapter()

    def restore(self, old):
        self.main.DATA_PATH, self.main.BACKUP_DIR = old

    def split(self):
        self.client.post("/api/history/migrate").raise_for_status()

    def apply(self):
        return tc.run("apply", self.path, self.preview()["draft_sha256"], True, api=self.api)

    def writes(self):
        return [call for call in self.calls if call[0] != "GET"]

    def test_real_create_fields_history_and_other_content_preserved(self):
        self.split()
        before = self.client.get("/api/state").json()
        result = self.apply()
        self.assertTrue(result["ok"], result)
        row = result["operations"][0]
        self.assertTrue(row["history_verified"])
        self.assertEqual(row["unapproved_changes"], [])
        after = self.client.get("/api/state").json()
        new = next(t for t in after["projects"][0]["tasks"] if t["id"] == row["task_id"])
        self.assertEqual(new["description"], self.preview()["payload"]["description"])
        self.assertEqual(new["checks"], self.preview()["payload"]["checks"])
        self.assertEqual(new["status"], "backlog")
        self.assertIsNone(new["parent_id"])
        self.assertIsNone(new["deadline"])
        self.assertEqual(new["progress"], 0)
        self.assertEqual(len(self.writes()), 1)
        op = tc.read_draft(self.path)[0]["operations"][0]
        diff = tc.reorg.business_diff(before, after, op, {}, row["task_id"])
        self.assertEqual(diff, [])

    def test_repeated_apply_and_verify_only_read_never_duplicate(self):
        self.split()
        first = self.apply()
        self.calls.clear()
        second = self.apply()
        third = tc.run("verify", self.path, api=self.api)
        self.assertTrue(second["ok"], second)
        self.assertTrue(third["ok"], third)
        self.assertTrue(second["existing_attempt_read_only"])
        self.assertEqual(first["created_ids"], second["created_ids"])
        self.assertEqual(self.writes(), [])

    def test_timeout_after_commit_is_verified_and_never_reposted(self):
        self.split()
        self.fail_mode = "after"
        first = self.apply()
        self.assertTrue(first["ok"], first)
        self.assertEqual(first["operations"][0]["status"], "applied_verified_after_response_loss")
        self.calls.clear()
        self.assertTrue(self.apply()["ok"])
        self.assertEqual(self.writes(), [])

    def test_timeout_before_commit_stays_unknown_on_repeat_even_when_request_recovers(self):
        self.split()
        self.fail_mode = "before"
        self.assertFalse(self.apply()["ok"])
        self.fail_mode = None
        self.calls.clear()
        result = self.apply()
        self.assertFalse(result["ok"], result)
        self.assertTrue(result["existing_attempt_read_only"])
        self.assertEqual(self.writes(), [])
        self.assertEqual(len(self.client.get("/api/state").json()["projects"][0]["tasks"]), 1)

    def test_changed_attempted_draft_or_origin_refuses_before_any_api(self):
        self.split()
        self.assertTrue(self.apply()["ok"])
        self.calls.clear()
        self.path.write_text(draft(**{"标题": "Different approved text"}))
        with self.assertRaises(tc.Error):
            self.apply()
        self.assertEqual(self.calls, [])
        self.path.write_text(draft())
        with self.assertRaises(tc.Error):
            tc.run("verify", self.path, origin="http://127.0.0.1:12346", api=self.api)
        self.assertEqual(self.calls, [])

    def test_history_store_change_refuses_and_never_posts(self):
        self.split()
        self.assertTrue(self.apply()["ok"])
        original = self.api.request
        def changed(method, path, body=None, request_id=None):
            result = original(method, path, body, request_id)
            if path == "/api/history/status":
                result["history_ref"]["store_id"] = "different-store"
            return result
        self.api.request = changed
        self.calls.clear()
        with self.assertRaises(tc.Error):
            self.apply()
        self.assertEqual(self.writes(), [])

    def test_legacy_rejected_without_migration_or_creation(self):
        with self.assertRaises(tc.Error):
            self.apply()
        self.assertEqual(self.writes(), [])
        self.assertFalse((tc.ROOT / "history.json").exists())
        self.assertFalse(tc.record_path(tc.read_draft(self.path)[0]).exists())

    def test_unknown_project_stops_before_request_record(self):
        self.split()
        self.path.write_text(draft(**{"项目 ID": "missing"}))
        with self.assertRaises(tc.Error):
            self.apply()
        self.assertEqual(self.writes(), [])
        self.assertFalse(tc.record_path(tc.read_draft(self.path)[0]).exists())

    def test_store_switch_during_preflight_stops_before_post(self):
        self.split()
        original = self.api.request
        def switched(method, path, body=None, request_id=None):
            result = original(method, path, body, request_id)
            if path == "/api/state":
                result["history_ref"]["store_id"] = "different-store"
            return result
        self.api.request = switched
        with self.assertRaises(tc.Error):
            self.apply()
        self.assertEqual(self.writes(), [])

    def test_exclusive_attempt_reservation_prevents_second_post(self):
        self.split()
        original = tc.exclusive_write
        def reserve_first(path, text):
            original(path, text)
            # Another invocation wins the reservation before this invocation can post.
            original(path, text)
        with patch.object(tc, "exclusive_write", side_effect=reserve_first):
            result = self.apply()
        self.assertFalse(result["ok"])
        self.assertFalse(result["operations"][0]["request_attempted"])
        self.assertEqual(self.writes(), [])
        result = self.apply()
        self.assertFalse(result["ok"])
        self.assertTrue(result["existing_attempt_read_only"])
        self.assertEqual(self.writes(), [])

    def test_record_write_failure_or_draft_change_before_post_does_not_create(self):
        self.split()
        with patch.object(tc, "exclusive_write", side_effect=OSError("disk failure")):
            result = self.apply()
        self.assertFalse(result["ok"])
        self.assertEqual(self.writes(), [])
        original = self.api.request
        def edit(method, path, body=None, request_id=None):
            result = original(method, path, body, request_id)
            if path == "/api/state":
                self.path.write_text(draft(**{"描述": "Concurrent draft edit"}))
            return result
        self.api.request = edit
        result = self.apply()
        self.assertFalse(result["ok"])
        self.assertEqual(self.writes(), [])

    def test_backup_failure_stops_before_create_and_preserves_bytes(self):
        self.split()
        before = self.main.DATA_PATH.read_bytes(), (tc.ROOT / "history.json").read_bytes()
        with patch.object(self.main, "ensure_daily_backup_unlocked", side_effect=OSError("backup failure")):
            with self.assertRaises(OSError):
                self.apply()
        self.assertEqual(self.writes(), [])
        self.assertEqual(before, (self.main.DATA_PATH.read_bytes(), (tc.ROOT / "history.json").read_bytes()))

    def test_unrelated_edit_detected_without_rollback(self):
        self.split()
        self.unexpected = lambda: self.client.patch("/api/tasks/original", json={"description": "User edit"}).raise_for_status()
        result = self.apply()
        self.assertFalse(result["ok"])
        self.assertIn("original:description", result["operations"][0]["unapproved_changes"])
        self.assertEqual(len(self.writes()), 1)
        tasks = self.client.get("/api/state").json()["projects"][0]["tasks"]
        self.assertEqual(next(t["description"] for t in tasks if t["id"] == "original"), "User edit")
        self.assertEqual(len(tasks), 2)

    def test_missing_history_does_not_guess_task_by_title(self):
        self.split()
        original = self.api.request
        def hide(method, path, body=None, request_id=None):
            result = original(method, path, body, request_id)
            if path.startswith("/api/history?"):
                result["events"] = []
            return result
        self.api.request = hide
        result = self.apply()
        self.assertFalse(result["ok"])
        self.calls.clear()
        self.assertFalse(self.apply()["ok"])
        self.assertEqual(self.writes(), [])


if __name__ == "__main__":
    unittest.main()
