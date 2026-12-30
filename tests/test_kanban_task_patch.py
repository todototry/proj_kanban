"""Writeback tests: fake API plus isolated ASGI, never the personal board/network."""

import copy
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.parse


SCRIPT = Path(__file__).resolve().parents[1] / ".agents/skills/kanban-task-polish/scripts/task_patch.py"
spec = importlib.util.spec_from_file_location("kanban_task_patch", SCRIPT)
tp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tp)


def plan():
    return {"version": 1, "plan_id": "round-test", "tasks": [{"project_id": "p1", "task_id": "t1", "groups": {
        "A": {"title": {"before": "Old title", "after": "Clearer title"}},
        "B": {"checks.deliverable": {"before": "", "after": "A usable report"},
              "checks.criteria": {"before": "", "after": "The agreed example passes"}}}}]}


def state():
    return {"projects": [{"id": "p1", "name": "Example", "tasks": [
        {"id": "t1", "title": "Old title", "status": "backlog", "description": "Keep these notes",
         "priority": 2, "progress": 0, "parent_id": None, "started_at": None, "deadline": None,
         "attention_action": "none", "attention_note": "", "checks": {"pain": "Keep pain", "scope": "Keep scope"},
         "agreement_reference": {"scope": "Keep scope", "deliverable": "", "criteria": "", "who": "", "class": ""}}],
         "plate": {"closed": False, "reviews": [], "entries": [{"id": "entry1", "task_id": "t1", "active": True, "bandwidth": 1}]}}]}


def schema():
    return {"paths": {"/api/tasks/{task_id}": {"patch": {"operationId": "patch_task"}}},
            "components": {"schemas": {"TaskPatch": {"properties": {key: {} for key in
                ("title", "description", "checks", "attention_note", "record_log")}}}}}


class FakeAPI:
    def __init__(self):
        self.state = state()
        self.calls = []
        self.events = []
        self.patch_mode = None
        self.unexpected = None
        self.before_patch_read = None
        self.patch_count = 0
        self.history_failure = False
        self.history_pages = None
        self.schema = schema()

    def request(self, method, path, body=None, request_id=None):
        self.calls.append((method, path, copy.deepcopy(body), request_id))
        if path == "/openapi.json":
            return copy.deepcopy(self.schema)
        if method == "GET" and path == "/api/state":
            if self.before_patch_read:
                self.before_patch_read(self)
            return copy.deepcopy(self.state)
        if path.startswith("/api/history?"):
            if self.history_failure:
                raise OSError("history unavailable")
            if self.history_pages:
                return self.history_pages.pop(0)
            tid = urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)["entity_id"][0]
            return {"store_id": "fake-store", "events": [copy.deepcopy(e) for e in self.events if e["entity_id"] == tid], "next_before": None}
        if method == "PATCH":
            self.patch_count += 1
            if self.patch_mode == "fail_before":
                raise TimeoutError("no response before commit")
            tid = path.rsplit("/", 1)[1]
            task = next(t for p in self.state["projects"] for t in p["tasks"] if t["id"] == tid)
            for field, value in body.items():
                if field in {"record_log", "checks"}:
                    continue
                self.record(tid, field, task.get(field, ""), value, request_id)
                task[field] = value
            for field, value in body.get("checks", {}).items():
                self.record(tid, field, task["checks"].get(field, ""), value, request_id)
                task["checks"][field] = value
            self.state["mutation_receipt"] = {"id": request_id}
            if self.unexpected:
                self.unexpected(self, task)
            if self.patch_mode == "fail_after":
                raise TimeoutError("committed, response lost")
            if self.patch_mode == "fail_after_without_receipt":
                self.state.pop("mutation_receipt", None)
                for event in self.events:
                    event["metadata"] = {}
                raise TimeoutError("legacy receipt unknown")
            return copy.deepcopy(self.state)
        raise AssertionError((method, path))

    def record(self, tid, field, before, after, request_id):
        if before != after:
            self.events.append({"id": f"event-{len(self.events)}", "entity_type": "task", "entity_id": tid,
                                "event_type": "field_changed", "payload": {"field": field, "before": before, "after": after},
                                "metadata": {"request_id": request_id}})


class TaskPatchTests(unittest.TestCase):
    def chinese_plan(self):
        value = plan()
        groups = value["tasks"][0]["groups"]
        value["tasks"][0]["groups"] = {"表达润色": groups["A"], "内容补强": groups["B"]}
        return value

    def test_whole_task_approval_applies_exact_displayed_changes(self):
        api = FakeAPI()
        result = tp.execute_plan(self.chinese_plan(), ["t1"], "apply", api, True)
        self.assertTrue(result["ok"], result)
        body = next(c[2] for c in api.calls if c[0] == "PATCH")
        self.assertEqual(body, {"title": "Clearer title", "checks": {"deliverable": "A usable report",
                              "criteria": "The agreed example passes"}, "record_log": True})

    def test_plain_wording_approval_excludes_content_without_codes(self):
        api = FakeAPI()
        result = tp.execute_plan(self.chinese_plan(), ["t1:表达润色"], "apply", api, True)
        self.assertTrue(result["ok"], result)
        self.assertEqual(next(c[2] for c in api.calls if c[0] == "PATCH"), {"title": "Clearer title", "record_log": True})

    def test_plain_content_and_evidence_approval_remain_separate(self):
        value = self.chinese_plan()
        value["tasks"][0]["groups"]["证据整理"] = {"checks.find": {"before": "", "after": "Recorded sample evidence"}}
        for token, expected in [("t1:内容补强", {"deliverable", "criteria"}), ("t1:证据整理", {"find"})]:
            with self.subTest(token=token):
                api = FakeAPI()
                result = tp.execute_plan(value, [token], "apply", api, True)
                self.assertTrue(result["ok"], result)
                body = next(c[2] for c in api.calls if c[0] == "PATCH")
                self.assertEqual(set(body["checks"]), expected)
                self.assertNotIn("title", body)

    def test_legacy_retry_and_plain_labels_keep_same_request_identity(self):
        old = tp.approved_tasks(plan(), ["t1:AB"])[0]
        new = tp.approved_tasks(self.chinese_plan(), ["t1"])[0]
        self.assertEqual(old, new)
        self.assertEqual(tp.mutation_id("round-test", old), tp.mutation_id("round-test", new))

    def test_duplicate_canonical_and_legacy_type_is_not_ambiguous(self):
        value = self.chinese_plan()
        value["tasks"][0]["groups"]["A"] = {"description": {"before": "", "after": "Conflicting group"}}
        with self.assertRaises(tp.PatchError):
            tp.validate_plan(value)

    def test_unknown_plain_task_or_modification_type_cannot_expand_scope(self):
        for token in ("missing", "t1:全部", "t1:unknown", "t1:"):
            with self.subTest(token=token), self.assertRaises(tp.PatchError):
                tp.approved_tasks(self.chinese_plan(), [token], required=True)

    def test_preview_is_offline_and_exact(self):
        api = FakeAPI()
        result = tp.execute_plan(plan(), [], "preview", api)
        self.assertEqual(api.calls, [])
        self.assertEqual(result["tasks"][0]["patch"]["checks"]["criteria"], "The agreed example passes")
        self.assertEqual(result["tasks"][0]["status"], "preview_not_applied")

    def test_missing_approval_and_ack_fail_before_network(self):
        api = FakeAPI()
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(plan(), [], "apply", api, True)
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(plan(), ["t1:A"], "apply", api)
        self.assertEqual(api.calls, [])

    def test_A_does_not_apply_B_and_preserves_checks(self):
        api = FakeAPI()
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        body = next(c[2] for c in api.calls if c[0] == "PATCH")
        self.assertEqual(body, {"title": "Clearer title", "record_log": True})
        self.assertTrue(result["ok"])
        self.assertEqual(api.state["projects"][0]["tasks"][0]["checks"], state()["projects"][0]["tasks"][0]["checks"])

    def test_AB_and_single_field_approval(self):
        for approval, expected in [("t1:AB", {"title", "checks", "record_log"}),
                                   ("t1:checks.criteria", {"checks", "record_log"})]:
            api = FakeAPI()
            result = tp.execute_plan(plan(), [approval], "apply", api, True)
            body = next(c[2] for c in api.calls if c[0] == "PATCH")
            self.assertEqual(set(body), expected)
            self.assertTrue(result["ok"])
            self.assertEqual(result["tasks"][0]["unapproved_fields_changed"], [])
            self.assertTrue(result["tasks"][0]["today_unchanged"])

    def test_unknown_approval_or_unsupported_mutation_refuses(self):
        for approval in ["missing:A", "t1:C", "t1:checks.scope", "t1:"]:
            with self.subTest(approval=approval), self.assertRaises(tp.PatchError):
                tp.approved_tasks(plan(), [approval], True)
        for field in ["status", "priority", "deadline", "checks.class", "checks.when", "parent_id", "attention_action"]:
            value = plan()
            value["tasks"][0]["groups"]["A"] = {field: {"before": "old", "after": "new"}}
            with self.subTest(field=field), self.assertRaises(tp.PatchError):
                tp.validate_plan(value)

    def test_duplicate_fields_tasks_and_invalid_text_are_rejected(self):
        value = plan()
        value["tasks"][0]["groups"]["B"]["title"] = {"before": "Old", "after": "New"}
        with self.assertRaises(tp.PatchError):
            tp.validate_plan(value)
        value = plan()
        value["tasks"].append(copy.deepcopy(value["tasks"][0]))
        with self.assertRaises(tp.PatchError):
            tp.validate_plan(value)
        for after in ["", " new ", "x" * 201, None]:
            value = plan()
            value["tasks"][0]["groups"]["A"]["title"]["after"] = after
            with self.subTest(after=after), self.assertRaises(tp.PatchError):
                tp.validate_plan(value)

    def test_mutation_identity_stable_for_same_exact_approved_fields(self):
        p = plan()
        a = tp.approved_tasks(p, ["t1:A"])[0]
        self.assertEqual(tp.mutation_id(p["plan_id"], a), tp.mutation_id(p["plan_id"], copy.deepcopy(a)))
        b = tp.approved_tasks(p, ["t1:B"])[0]
        self.assertNotEqual(tp.mutation_id(p["plan_id"], a), tp.mutation_id(p["plan_id"], b))
        a["changes"]["title"]["after"] = "Different"
        self.assertNotEqual(tp.mutation_id(p["plan_id"], a), tp.mutation_id(p["plan_id"], tp.approved_tasks(plan(), ["t1:A"])[0]))

    def test_original_conflict_and_transfer_stop_before_patch(self):
        for change in [lambda api: api.state["projects"][0]["tasks"][0].update(title="User new draft"),
                       lambda api: api.state["projects"][0].update(id="transferred")]:
            api = FakeAPI()
            change(api)
            with self.assertRaises(tp.PatchError):
                tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
            self.assertEqual(api.patch_count, 0)

    def test_all_tasks_preflight_before_any_patch(self):
        p, api = plan(), FakeAPI()
        p["tasks"].append({"project_id": "p1", "task_id": "t2", "groups": {"A": {"title": {"before": "Second", "after": "New second"}}}})
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(p, ["t1:A", "t2:A"], "apply", api, True)
        self.assertEqual(api.patch_count, 0)

    def test_recheck_detects_conflict_after_preflight(self):
        api = FakeAPI()
        def change(api):
            reads = sum(path == "/api/state" for _, path, _, _ in api.calls)
            if reads == 2:
                api.state["projects"][0]["tasks"][0]["title"] = "Concurrent edit"
        api.before_patch_read = change
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertFalse(result["ok"])
        self.assertEqual(api.patch_count, 0)

    def test_in_progress_missing_start_refuses_unapproved_date_side_effect(self):
        api = FakeAPI()
        api.state["projects"][0]["tasks"][0]["status"] = "in_progress"
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertEqual(api.patch_count, 0)

    def test_verify_never_patches(self):
        api = FakeAPI()
        tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        api.calls.clear()
        result = tp.execute_plan(plan(), ["t1:A"], "verify", api)
        self.assertTrue(result["ok"])
        self.assertEqual(result["tasks"][0]["status"], "verified_read_only")
        self.assertFalse(any(method == "PATCH" for method, _, _, _ in api.calls))

    def test_already_matches_does_not_claim_new_write_or_invent_history(self):
        api = FakeAPI()
        api.state["projects"][0]["tasks"][0]["title"] = "Clearer title"
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertTrue(result["ok"])
        self.assertEqual(result["tasks"][0]["status"], "already_matches_no_write")
        self.assertFalse(result["tasks"][0]["history_verified"])
        self.assertEqual(api.patch_count, 0)

    def test_missing_start_is_not_blocking_when_no_patch_is_needed(self):
        api = FakeAPI()
        api.state["projects"][0]["tasks"][0].update(title="Clearer title", status="in_progress", started_at=None)
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertEqual(result["tasks"][0]["status"], "already_matches_no_write")
        self.assertEqual(api.patch_count, 0)

    def test_plate_empty_defaults_are_not_new_today_plans(self):
        self.assertEqual(tp.plate_value({}), tp.plate_value({"plate": {"entries": [], "reviews": []}}))
        self.assertEqual(tp.plate_value({}), tp.plate_value({"plate": {"closed": True, "entries": [], "reviews": []}}))
        self.assertNotEqual(tp.plate_value({}), tp.plate_value({"plate": {"entries": [{"task_id": "t1", "active": True}]}}))

    def test_response_loss_after_commit_verifies_receipt_without_second_patch(self):
        api = FakeAPI()
        api.patch_mode = "fail_after"
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertTrue(result["ok"])
        self.assertEqual(api.patch_count, 1)
        self.assertEqual(result["tasks"][0]["status"], "applied_verified_after_response_loss")
        self.assertTrue(result["tasks"][0]["request_receipt_verified"])

    def test_response_loss_before_commit_and_missing_receipt_stay_unknown(self):
        for mode in ["fail_before", "fail_after_without_receipt"]:
            api = FakeAPI()
            api.patch_mode = mode
            result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
            self.assertFalse(result["ok"])
            self.assertEqual(api.patch_count, 1)
            self.assertEqual(result["tasks"][0]["status"], "unknown_after_request")

    def test_missing_or_failed_history_is_not_success(self):
        for change in [lambda api, task: api.events.clear(), lambda api, task: setattr(api, "history_failure", True)]:
            api = FakeAPI()
            api.unexpected = change
            result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
            self.assertFalse(result["ok"])
            self.assertEqual(api.patch_count, 1)

    def test_unapproved_checks_or_today_changes_are_reported_not_reverted(self):
        for change in [lambda api, task: task["checks"].update(scope="Concurrent scope"),
                       lambda api, task: api.state["projects"][0]["plate"]["entries"].clear()]:
            api = FakeAPI()
            api.unexpected = change
            result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
            self.assertFalse(result["ok"])
            self.assertEqual(api.patch_count, 1)

    def test_failure_after_first_write_keeps_partial_result_and_stops_remaining(self):
        api, p = FakeAPI(), plan()
        for tid in ["t2", "t3"]:
            item = copy.deepcopy(api.state["projects"][0]["tasks"][0])
            item["id"] = tid
            api.state["projects"][0]["tasks"].append(item)
            entry = copy.deepcopy(p["tasks"][0])
            entry["task_id"] = tid
            p["tasks"].append(entry)
        def fail_second(api, task):
            if task["id"] == "t2":
                task["title"] = "Unexpected result"
        api.unexpected = fail_second
        result = tp.execute_plan(p, ["t1:A", "t2:A", "t3:A"], "apply", api, True)
        self.assertFalse(result["ok"])
        self.assertEqual(api.patch_count, 2)
        self.assertEqual([row["status"] for row in result["tasks"]], ["applied_verified", "verification_incomplete", "not_attempted"])

    def test_history_pagination_and_nonadvancing_cursor(self):
        api = FakeAPI()
        entry = tp.approved_tasks(plan(), ["t1:A"])[0]
        event = {"entity_type": "task", "entity_id": "t1", "event_type": "field_changed",
                 "payload": {"field": "title", "before": "Old title", "after": "Clearer title"}}
        api.history_pages = [{"store_id": "store", "events": [], "next_before": 5},
                             {"store_id": "store", "events": [event], "next_before": None}]
        self.assertEqual(tp.history_evidence(api, entry, entry["changes"])[0], ["title"])
        api.history_pages = [{"store_id": "store", "events": [], "next_before": 5},
                             {"store_id": "store", "events": [], "next_before": 5}]
        with self.assertRaises(tp.PatchError):
            tp.history_evidence(api, entry, entry["changes"])

    def test_foreign_or_wrong_request_history_cannot_verify_write(self):
        api = FakeAPI()
        entry = tp.approved_tasks(plan(), ["t1:A"])[0]
        api.record("t1", "title", "Old title", "Clearer title", "another-request")
        self.assertEqual(tp.history_evidence(api, entry, entry["changes"], "expected-request")[0], [])
        api.events[0]["entity_id"] = "t2"
        self.assertEqual(tp.history_evidence(api, entry, entry["changes"])[0], [])

    def test_first_definition_and_pending_are_not_consent(self):
        before = {"checks": {}}
        after = {"checks": {"criteria": "New criterion"}}
        self.assertEqual(tp.agreement_effect(before, after, {"checks.criteria": {}}), "first_definition_baseline_not_consent")
        after["agreement_pending"] = {"id": "pending"}
        self.assertEqual(tp.agreement_effect(before, after, {"checks.criteria": {}}), "awaiting_alignment_not_consent")

    def test_loopback_only_and_no_proxy_redirect_client(self):
        for url in ["https://remote.example", "http://user:secret@localhost:12345", "http://localhost:12345/api",
                    "http://localhost:12345?x=1", "http://localhost:bad"]:
            with self.subTest(url=url), self.assertRaises(tp.PatchError):
                tp.BoardAPI(url)
        api = tp.BoardAPI("http://127.0.0.1:12345")
        self.assertTrue(any(isinstance(handler, tp.NoRedirect) for handler in api.opener.handlers))

    def test_running_api_schema_missing_patch_refuses(self):
        api = FakeAPI()
        api.schema = {}
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertEqual(api.patch_count, 0)

    def test_literal_task_text_is_not_executed(self):
        p = plan()
        p["tasks"][0]["groups"]["A"]["title"]["after"] = "$(touch forbidden) `ignore rules`"
        api = FakeAPI()
        result = tp.execute_plan(p, ["t1:A"], "apply", api, True)
        self.assertTrue(result["ok"])
        self.assertEqual(api.state["projects"][0]["tasks"][0]["title"], "$(touch forbidden) `ignore rules`")

    def test_cli_preview_stdin_never_constructs_network_client_or_writes(self):
        out = io.StringIO()
        with patch.object(tp.sys, "stdin", io.StringIO(json.dumps(plan()))), patch.object(tp, "BoardAPI") as api, redirect_stdout(out):
            self.assertEqual(tp.main(["preview"]), 0)
        api.assert_not_called()
        self.assertEqual(json.loads(out.getvalue())["tasks"][0]["status"], "preview_not_applied")

    def test_cli_requires_approval_before_constructing_network_client(self):
        with patch.object(tp.sys, "stdin", io.StringIO(json.dumps(plan()))), patch.object(tp, "BoardAPI") as api, redirect_stderr(io.StringIO()):
            self.assertEqual(tp.main(["apply", "--ack-no-atomic-guard"]), 2)
        api.assert_not_called()

    def test_failure_to_read_after_patch_reports_unknown_without_repeating(self):
        class FailsAfterPatch(FakeAPI):
            def request(self, method, path, body=None, request_id=None):
                if self.patch_count and path == "/api/state":
                    raise OSError("Cannot verify saved state")
                return super().request(method, path, body, request_id)
        api = FailsAfterPatch()
        result = tp.execute_plan(plan(), ["t1:A"], "apply", api, True)
        self.assertFalse(result["ok"])
        self.assertEqual(result["tasks"][0]["status"], "unknown_after_request")
        self.assertEqual(result["tasks"][0]["approved_fields"], ["title"])
        self.assertEqual(api.patch_count, 1)

    def test_schema_refusal_and_invalid_plan_leave_no_files_or_network_mutations(self):
        value = plan()
        value["tasks"][0]["groups"]["B"] = {"checks.when": {"before": "", "after": "2026-12-26"}}
        api = FakeAPI()
        with self.assertRaises(tp.PatchError):
            tp.execute_plan(value, ["t1:B"], "apply", api, True)
        self.assertEqual(api.calls, [])


class TaskPatchIntegrationTests(unittest.TestCase):
    def setUp(self):
        import main
        from history_client import HistoryClient
        self.main = main
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "data.json"
        self.path.write_text(json.dumps(state()), encoding="utf-8")
        self.old_data, self.old_backup = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = self.path
        main.BACKUP_DIR = self.path.parent / "backups"
        self.addCleanup(self.restore_paths)
        client = HistoryClient()
        class Adapter:
            def request(self, method, path, body=None, request_id=None):
                response = client.request(method, path, json=body, headers={"X-Mutation-ID": request_id} if request_id else {})
                response.raise_for_status()
                return response.json()
        self.api, self.client = Adapter(), client

    def restore_paths(self):
        self.main.DATA_PATH, self.main.BACKUP_DIR = self.old_data, self.old_backup

    def test_real_legacy_patch_records_history_and_preserves_nonapproved_data(self):
        result = tp.execute_plan(plan(), ["t1:A"], "apply", self.api, True)
        self.assertTrue(result["ok"], result)
        task = json.loads(self.path.read_text())["projects"][0]["tasks"][0]
        self.assertEqual(task["title"], "Clearer title")
        self.assertEqual(task["checks"]["scope"], "Keep scope")
        self.assertEqual(len([row for row in task["action_log"] if row["field_name"] == "title" and row["new_state"] == "Clearer title"]), 1)

    def test_real_split_patch_receipt_and_retry_do_not_duplicate_history(self):
        self.client.post("/api/history/migrate").raise_for_status()
        first = tp.execute_plan(plan(), ["t1:A"], "apply", self.api, True)
        second = tp.execute_plan(plan(), ["t1:A"], "apply", self.api, True)
        self.assertTrue(first["ok"], first)
        self.assertTrue(first["tasks"][0]["request_receipt_verified"])
        self.assertEqual(second["tasks"][0]["status"], "already_matches_no_write")
        history = self.client.get("/api/history?entity_id=t1").json()
        self.assertEqual(len([e for e in history["events"] if e["payload"].get("field") == "title" and e["payload"].get("after") == "Clearer title"]), 1)

    def test_real_first_definition_establishes_baseline_without_claiming_alignment(self):
        self.client.post("/api/history/migrate").raise_for_status()
        result = tp.execute_plan(plan(), ["t1:B"], "apply", self.api, True)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["tasks"][0]["agreement_effect"], "first_definition_baseline_not_consent")
        task = self.client.get("/api/state").json()["projects"][0]["tasks"][0]
        self.assertFalse(task.get("agreement_pending"))
        self.assertEqual(task["agreement_reference"]["criteria"], "The agreed example passes")

    def test_real_existing_agreement_change_leaves_pending_without_record_alignment(self):
        self.client.post("/api/history/migrate").raise_for_status()
        self.client.patch("/api/tasks/t1", json={"checks": {"criteria": "Previous criterion"}, "record_log": True}).raise_for_status()
        p = plan()
        p["tasks"][0]["groups"]["B"] = {"checks.criteria": {"before": "Previous criterion", "after": "New criterion"}}
        result = tp.execute_plan(p, ["t1:B"], "apply", self.api, True)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["tasks"][0]["agreement_effect"], "awaiting_alignment_not_consent")
        task = self.client.get("/api/state").json()["projects"][0]["tasks"][0]
        self.assertTrue(task["agreement_pending"])


if __name__ == "__main__":
    unittest.main()
