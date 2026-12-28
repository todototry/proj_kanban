"""Reorg skill: pure CLI safety and real API on isolated legacy/split stores only."""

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


SCRIPT = Path(__file__).resolve().parents[1] / ".agents/skills/kanban-task-reorg/scripts/task_reorg.py"
spec = importlib.util.spec_from_file_location("kanban_task_reorg", SCRIPT)
tr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tr)


def plan(*operations):
    return {"version": 1, "plan_id": "round-example", "operations": list(operations or [patch_op()])}


def patch_op(oid="clarify", tid="child"):
    return {"id": oid, "kind": "patch", "project_id": "p", "task_id": tid,
            "changes": {"title": {"before": "Export", "after": "Implement agreed export fields"}}}


def create_op():
    return {"id": "new_parent", "kind": "create", "project_id": "p", "body": {
        "title": "Deliver usable export", "status": "defining", "description": "Keep source task history",
        "checks": {"scope": "Export, not import", "deliverable": "Usable export", "criteria": "Agreed sample passes"}}}


def move_op(parent="parent", before=None, tid="child", oid="attach"):
    return {"id": oid, "kind": "reparent", "project_id": "p", "task_id": tid,
            "before_parent_id": before, "after_parent_id": parent, "status": "defining"}


def state():
    return {"projects": [{"id": "p", "name": "Example", "tasks": [
        {"id": "parent", "title": "Deliver export", "status": "defining", "parent_id": None,
         "checks": {}, "priority": 2, "progress": 0, "started_at": None, "deadline": None},
        {"id": "child", "title": "Export", "status": "defining", "parent_id": None,
         "description": "Preserve original work", "checks": {"scope": "Export"}, "priority": 2,
         "progress": 0, "started_at": None, "deadline": None}]}]}


class PureTests(unittest.TestCase):
    def test_preview_no_api_and_exact_approval_subset(self):
        api = unittest.mock.Mock()
        value = plan(patch_op(), create_op())
        result = tr.execute_plan(value, ["clarify"], "preview", api)
        api.request.assert_not_called()
        self.assertEqual(len(result["operations"]), 1)
        self.assertEqual(result["operations"][0]["changes"], patch_op()["changes"])

    def test_missing_approval_or_ack_before_any_api(self):
        api = unittest.mock.Mock()
        for approvals, ack in [([], True), (["clarify"], False), (["unknown"], True)]:
            with self.subTest(approvals=approvals), self.assertRaises(tr.ReorgError):
                tr.execute_plan(plan(), approvals, "apply", api, ack)
        api.request.assert_not_called()

    def test_create_reference_needs_explicit_approval_not_implicit_expansion(self):
        value = plan(create_op(), move_op("$new_parent"))
        with self.assertRaises(tr.ReorgError):
            tr.selected_operations(value, ["attach"], True)
        self.assertEqual(len(tr.selected_operations(value, ["new_parent", "attach"], True)), 2)

    def test_invalid_forward_cross_project_reference(self):
        for value in [plan(move_op("$new_parent"), create_op()),
                      plan(create_op(), {**move_op("$new_parent"), "project_id": "other"})]:
            with self.assertRaises(tr.ReorgError):
                tr.validate_plan(value)

    def test_disallowed_fields_and_creation_defaults(self):
        for field in ["parent_id", "status", "priority", "checks.class", "checks.when", "stakeholders"]:
            op = patch_op()
            op["changes"] = {field: {"before": "", "after": "value"}}
            with self.subTest(field=field), self.assertRaises(tr.ReorgError):
                tr.validate_plan(plan(op))
        for field, value in [("status", "in_progress"), ("parent_id", "parent"), ("priority", 0)]:
            op = create_op()
            op["body"][field] = value
            with self.subTest(field=field), self.assertRaises(tr.ReorgError):
                tr.validate_plan(plan(op))

    def test_exact_plan_and_lengths_duplicate_ids(self):
        for value in [plan(patch_op(), patch_op()), {**plan(), "extra": True}]:
            with self.assertRaises(tr.ReorgError):
                tr.validate_plan(value)
        for text in ["", " padded ", "x" * 201, None]:
            op = patch_op()
            op["changes"]["title"]["after"] = text
            with self.assertRaises(tr.ReorgError):
                tr.validate_plan(plan(op))
        with self.assertRaises(tr.ReorgError):
            tr.validate_plan(plan({**patch_op(), "task_id": None}))

    def test_client_loopback_and_redirect_safety(self):
        for url in ["https://remote.example", "http://user:secret@localhost", "http://localhost/api",
                    "http://localhost?query=1", "http://localhost:bad"]:
            with self.subTest(url=url), self.assertRaises(tr.ReorgError):
                tr.BoardAPI(url)
        api = tr.BoardAPI("http://127.0.0.1:12345")
        self.assertTrue(any(isinstance(h, tr.NoRedirect) for h in api.opener.handlers))

    def test_cli_preview_and_read_require_explicit_scope(self):
        with patch.object(tr.sys, "stdin", io.StringIO(json.dumps(plan()))), patch.object(tr, "BoardAPI") as api, redirect_stdout(io.StringIO()):
            self.assertEqual(tr.main(["preview"]), 0)
        api.assert_not_called()
        with patch.object(tr, "BoardAPI") as api, redirect_stderr(io.StringIO()):
            self.assertEqual(tr.main(["read"]), 2)
            self.assertEqual(tr.main(["apply"]), 2)
        api.assert_not_called()

    def test_parent_detach_query_and_patch_minimal_body(self):
        method, path, body = tr.mutation(move_op(None, "parent"), {})
        self.assertEqual(method, "POST")
        self.assertIn("parent_id=", path)
        self.assertIn("new_status=defining", path)
        self.assertEqual(body, {"update_subtasks": False})
        self.assertEqual(tr.mutation(patch_op(), {})[2], {"title": "Implement agreed export fields", "record_log": True})

    def test_history_cursor_and_revision_fail_closed(self):
        for pages in [
            [{"store_id": "s", "revision": 1, "events": [], "next_before": 5},
             {"store_id": "s", "revision": 2, "events": [], "next_before": None}],
            [{"store_id": "s", "revision": 1, "events": [], "next_before": 5},
             {"store_id": "s", "revision": 1, "events": [], "next_before": 5}]]:
            api = unittest.mock.Mock()
            api.request.side_effect = pages
            with self.assertRaises(tr.ReorgError):
                tr.history(api, {})
        api = unittest.mock.Mock()
        api.request.return_value = {"store_id": "s", "revision": 1, "events": [], "next_before": 5}
        self.assertFalse(tr.history(api, {}, 1)["complete"])

    def test_candidate_is_not_a_merge_and_stays_same_project(self):
        value = state()
        p = value["projects"][0]
        duplicate = {**p["tasks"][1], "id": "other"}
        result = tr.similarity_candidates([(p, p["tasks"][1]), (p, duplicate), ({"id": "q"}, duplicate)])
        self.assertFalse(result["semantic_judgment"])
        self.assertEqual(result["candidate_total"], 1)

    def test_creation_default_boundary_does_not_allow_unapproved_initial_properties(self):
        op = create_op()
        task = {"checks": op["body"]["checks"], **op["body"]}
        self.assertTrue(tr.creation_defaults_match(task, op))
        self.assertFalse(tr.creation_defaults_match({**task, "parent_id": "unapproved"}, op))
        self.assertFalse(tr.creation_defaults_match({**task, "deadline": "2027-01-04"}, op))

    def test_sort_changes_outside_destination_siblings_are_not_hidden(self):
        before = state()
        before["projects"].append({"id": "q", "tasks": [{"id": "other", "title": "Other", "status": "defining"}]})
        after = copy.deepcopy(before)
        after["projects"][0]["tasks"][1].update(parent_id="parent", sort_order=0)
        after["projects"][1]["tasks"][0]["sort_order"] = 1
        diff = tr.business_diff(before, after, move_op(), {}, "child")
        self.assertEqual(diff, ["other:sort_order"])

    def test_selection_zero_unknown_ambiguous_and_archived(self):
        args = unittest.mock.Mock(project=[], task=[], include_archived=False, children=False, offset=0)
        value = state()
        value["projects"][0]["tasks"][0]["status"] = "archived"
        self.assertEqual(len(tr.select_tasks(value, args)), 1)
        args.task = ["parent"]
        self.assertEqual(len(tr.select_tasks(value, args)), 1)
        args.task = ["unknown"]
        with self.assertRaises(tr.ReorgError):
            tr.select_tasks(value, args)
        args.task, args.project = [], ["missing"]
        with self.assertRaises(tr.ReorgError):
            tr.select_tasks(value, args)
        args.project = ["Example"]
        value["projects"].append({"id": "q", "name": "Example", "tasks": []})
        with self.assertRaises(tr.ReorgError):
            tr.select_tasks(value, args)

    def test_relationship_report_legacy_records_are_not_invented_snapshots(self):
        event = {"id": "e", "entity_id": "child", "payload": {"field": "parent_id", "before": "", "after": "parent"},
                 "metadata": {}}
        report = tr.relationship_report({"events": [event], "complete": False, "next_before": 4})
        self.assertFalse(report["complete"])
        self.assertFalse(report["relationships"][0]["snapshot_available"])
        self.assertEqual(report["relationships"][0]["legacy_change"], {"before": "", "after": "parent"})

    def test_relationship_report_groups_correlated_rows_but_rejects_conflicting_snapshots(self):
        change = {"operation_id": "same", "child": {"id": "child", "title": "Frozen child"}}
        first = {"id": "e1", "entity_id": "child", "payload": {"field": "parent_id"}, "metadata": {"parent_change": change}}
        second = {"id": "e2", "entity_id": "parent", "payload": {"field": "Subtask moved in"}, "metadata": {"parent_change": change}}
        report = tr.relationship_report({"events": [first, second], "complete": True})
        self.assertEqual(len(report["relationships"]), 1)
        self.assertEqual(len(report["relationships"][0]["event_references"]), 2)
        broken = copy.deepcopy(second)
        broken["metadata"]["parent_change"]["child"]["title"] = "Different"
        with self.assertRaises(tr.ReorgError):
            tr.relationship_report({"events": [first, broken], "complete": True})


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        import main
        from history_client import HistoryClient
        self.main = main
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.old_paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.addCleanup(self.restore_paths)
        main.DATA_PATH.write_text(json.dumps(state()), encoding="utf-8")
        self.client = HistoryClient()
        self.calls = []
        self.fail_mode = None
        self.unexpected = None
        owner = self

        class Adapter:
            def request(self, method, path, body=None, request_id=None):
                owner.calls.append((method, path, copy.deepcopy(body), request_id))
                if method != "GET" and owner.fail_mode == "before":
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

    def restore_paths(self):
        self.main.DATA_PATH, self.main.BACKUP_DIR = self.old_paths

    def split(self):
        self.client.post("/api/history/migrate").raise_for_status()

    def apply(self, value):
        return tr.execute_plan(value, [op["id"] for op in value["operations"]], "apply", self.api, True)

    def current(self, tid):
        return tr.locate(self.client.get("/api/state").json(), "p", tid)[1]

    def event_rows(self, tid):
        return self.client.get("/api/history?entity_type=task&entity_id=" + tid).json()["events"]

    def writes(self):
        return [c for c in self.calls if c[0] != "GET"]

    def test_legacy_reads_history_supported_but_no_automatic_migration_or_write(self):
        args = unittest.mock.Mock(project=["Example"], task=[], include_archived=False, children=False,
                                  offset=0, limit=30, list_projects=False, full=False, candidates=True)
        result = tr.read_report(self.api, args)
        self.assertEqual(result["selected_total"], 2)
        self.assertTrue(tr.history(self.api, {"entity_id": "child"})["complete"])
        with self.assertRaises(tr.ReorgError):
            self.apply(plan())
        self.assertEqual(self.writes(), [])
        self.assertFalse((Path(self.temp.name) / "history.json").exists())

    def test_text_patch_real_history_and_preserved_source(self):
        self.split()
        result = self.apply(plan())
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.current("child")["description"], "Preserve original work")
        self.assertTrue(result["operations"][0]["history_verified"])
        self.assertTrue(any(e["payload"].get("after") == "Implement agreed export fields" for e in self.event_rows("child")))

    def test_create_and_attach_reference_resume_without_duplicates(self):
        self.split()
        value = plan(create_op(), move_op("$new_parent"))
        first = self.apply(value)
        self.assertTrue(first["ok"], first)
        parent = first["created_ids"]["new_parent"]
        self.assertEqual(self.current("child")["parent_id"], parent)
        self.assertEqual(self.current("child")["status"], "defining")
        self.assertTrue(any(e["payload"].get("field") == "parent_id" for e in self.event_rows("child")))
        count = len(self.writes())
        second = self.apply(value)
        self.assertTrue(second["ok"], second)
        self.assertEqual(len(self.writes()), count)
        self.assertEqual(second["created_ids"]["new_parent"], parent)

    def test_detach_keeps_status_and_history(self):
        self.split()
        self.assertTrue(self.apply(plan(move_op()))["ok"])
        value = plan(move_op(None, "parent", oid="detach"))
        result = self.apply(value)
        self.assertTrue(result["ok"], result)
        self.assertIsNone(self.current("child")["parent_id"])
        self.assertEqual(self.current("child")["status"], "defining")

    def test_reparent_verifies_child_old_and_new_parent_snapshots(self):
        self.split()
        self.assertTrue(self.apply(plan(move_op()))["ok"])
        new = self.client.post("/api/tasks", json={"project_id": "p", "title": "New parent", "status": "defining"}).json()
        new_id = next(t["id"] for t in new["projects"][0]["tasks"] if t["title"] == "New parent")
        result = self.apply(plan(move_op(new_id, "parent", oid="reparent")))
        self.assertTrue(result["ok"], result)
        evidence = result["operations"][0]["relationship_history"]
        self.assertTrue(evidence["verified"])
        self.assertEqual(evidence["entity_ids"], ["child", "parent", new_id])
        self.assertEqual(evidence["parent_change"]["old_parent"], {"id": "parent", "title": "Deliver export"})
        self.assertEqual(evidence["parent_change"]["reason"], "reparent")

    def test_relationship_history_read_on_old_parent_preserves_deleted_renamed_names(self):
        self.split()
        self.assertTrue(self.apply(plan(move_op()))["ok"])
        self.assertTrue(self.apply(plan(move_op(None, "parent", oid="detach")))["ok"])
        self.client.patch("/api/tasks/parent", json={"title": "Renamed parent", "record_log": True}).raise_for_status()
        self.client.delete("/api/tasks/parent").raise_for_status()
        page = tr.history(self.api, {"entity_type": "task", "entity_id": "parent"})
        report = tr.relationship_report(page)
        self.assertEqual(len(report["relationships"]), 2)
        detach = next(r["parent_change"] for r in report["relationships"] if r["parent_change"]["reason"] == "detach")
        self.assertEqual(detach["old_parent"]["title"], "Deliver export")
        self.assertIsNone(detach["new_parent"])

    def test_missing_or_inconsistent_parent_history_stops_without_second_mutation(self):
        self.split()
        real = self.api.request
        def request(method, path, body=None, request_id=None):
            result = real(method, path, body, request_id)
            params = urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)
            if path.startswith("/api/history?") and params.get("entity_id") == ["parent"]:
                result["events"] = [e for e in result["events"] if not e.get("metadata", {}).get("parent_change")]
            return result
        self.api.request = request
        result = self.apply(plan(move_op(), patch_op()))
        self.assertFalse(result["ok"])
        self.assertFalse(result["operations"][0]["relationship_history"]["verified"])
        self.assertEqual(result["operations"][1]["status"], "not_attempted")
        self.assertEqual(len(self.writes()), 1)

    def test_plain_parent_field_without_new_snapshot_is_not_complete_relationship_proof(self):
        self.split()
        real = self.api.request
        def request(method, path, body=None, request_id=None):
            result = real(method, path, body, request_id)
            if path.startswith("/api/history?"):
                for event in result["events"]:
                    event.get("metadata", {}).pop("parent_change", None)
            return result
        self.api.request = request
        result = self.apply(plan(move_op()))
        self.assertFalse(result["ok"])
        self.assertEqual(result["operations"][0]["history_fields"], ["parent_id"])
        self.assertFalse(result["operations"][0]["relationship_history"]["verified"])

    def test_verify_never_writes(self):
        self.split()
        value = plan(create_op(), move_op("$new_parent"), patch_op())
        self.assertTrue(self.apply(value)["ok"])
        self.calls.clear()
        result = tr.execute_plan(value, [], "verify", self.api)
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.writes(), [])

    def test_all_originals_checked_before_any_mutation(self):
        self.split()
        value = plan(patch_op(), patch_op("missing", "missing"))
        with self.assertRaises(tr.ReorgError):
            self.apply(value)
        self.assertEqual(self.writes(), [])

    def test_cross_project_and_two_level_refused(self):
        self.split()
        for value in [plan(move_op("missing")), plan(move_op("child", tid="child"))]:
            with self.assertRaises(tr.ReorgError):
                self.apply(value)
        self.assertTrue(self.apply(plan(move_op()))["ok"])
        self.calls.clear()
        with self.assertRaises(tr.ReorgError):
            self.apply(plan(move_op("child", tid="parent")))
        self.assertEqual(self.writes(), [])

    def test_status_and_concurrent_original_changes_refused(self):
        self.split()
        self.client.patch("/api/tasks/child", json={"title": "User changed"}).raise_for_status()
        with self.assertRaises(tr.ReorgError):
            self.apply(plan())
        self.assertEqual(self.writes(), [])

    def test_foreign_parent_refused_before_write(self):
        value = state()
        value["projects"].append({"id": "q", "name": "Other", "tasks": [
            {"id": "foreign", "title": "Other", "status": "defining", "parent_id": None, "checks": {}}]})
        self.main.DATA_PATH.write_text(json.dumps(value))
        self.split()
        with self.assertRaises(tr.ReorgError):
            self.apply(plan(move_op("foreign")))
        self.assertEqual(self.writes(), [])

    def test_today_related_reparent_refused_without_losing_reference(self):
        data = state()
        data["projects"][0]["plate"] = {"closed": False, "entries": [
            {"id": "entry", "task_id": "child", "active": True, "bandwidth": 1}], "reviews": []}
        self.main.DATA_PATH.write_text(json.dumps(data))
        self.split()
        with self.assertRaises(tr.ReorgError):
            self.apply(plan(move_op()))
        self.assertEqual(self.writes(), [])

    def test_date_effects_need_exact_approval_and_have_history(self):
        data = state()
        data["projects"][0]["tasks"][1].update(started_at="2027-01-04", deadline="2027-01-08")
        self.main.DATA_PATH.write_text(json.dumps(data))
        self.split()
        with self.assertRaises(tr.ReorgError):
            self.apply(plan(move_op()))
        self.assertEqual(self.writes(), [])
        op = move_op()
        op["effects"] = [{"task_id": "parent", "changes": {
            "started_at": {"before": None, "after": "2027-01-04"},
            "deadline": {"before": None, "after": "2027-01-08"}}}]
        result = self.apply(plan(op))
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.current("parent")["deadline"], "2027-01-08")

    def test_dependency_date_effects_are_predicted_verified_not_unlogged_link_edits(self):
        value = state()
        project = value["projects"][0]
        project["tasks"][1].update(started_at="2027-01-04", deadline="2027-01-08")
        project["tasks"].append({"id": "consumer", "title": "Use export", "status": "defining", "parent_id": None,
                                 "checks": {}, "predecessor_ids": ["parent"], "started_at": "2027-01-05", "deadline": "2027-01-06"})
        self.main.DATA_PATH.write_text(json.dumps(value))
        self.split()
        op = move_op()
        op["effects"] = [
            {"task_id": "parent", "changes": {"started_at": {"before": None, "after": "2027-01-04"},
                                                 "deadline": {"before": None, "after": "2027-01-08"}}},
            {"task_id": "consumer", "changes": {"started_at": {"before": "2027-01-05", "after": "2027-01-09"},
                                                   "deadline": {"before": "2027-01-06", "after": "2027-01-10"}}}]
        result = self.apply(plan(op))
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.current("consumer")["predecessor_ids"], ["parent"])
        self.assertEqual(self.current("consumer")["deadline"], "2027-01-10")

    def test_create_response_loss_recovered_by_request_not_title(self):
        self.split()
        self.fail_mode = "after"
        result = self.apply(plan(create_op()))
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(result["operations"][0]["status"], "applied_verified_after_response_loss")

    def test_response_loss_before_commit_no_resend_stops_rest(self):
        self.split()
        self.fail_mode = "before"
        result = self.apply(plan(create_op(), patch_op()))
        self.assertFalse(result["ok"])
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(result["operations"][0]["status"], "unknown_after_request")
        self.assertEqual(result["operations"][1]["status"], "not_attempted")

    def test_patch_response_loss_after_commit_no_duplicate_history(self):
        self.split()
        self.fail_mode = "after"
        result = self.apply(plan())
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(len([e for e in self.event_rows("child") if e["payload"].get("after") == "Implement agreed export fields"]), 1)

    def test_reparent_response_loss_after_commit_verified_without_second_move(self):
        self.split()
        self.fail_mode = "after"
        result = self.apply(plan(move_op()))
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(self.current("child")["parent_id"], "parent")

    def test_matching_current_value_without_this_plan_history_not_claimed_success(self):
        self.split()
        self.client.patch("/api/tasks/child", json={"title": "Implement agreed export fields", "record_log": True}).raise_for_status()
        result = self.apply(plan())
        self.assertFalse(result["ok"])
        self.assertEqual(self.writes(), [])
        self.assertFalse(result["operations"][0]["history_verified"])

    def test_unapproved_other_task_change_reported_not_reverted(self):
        self.split()
        self.unexpected = lambda: self.client.patch("/api/tasks/parent", json={"description": "Concurrent edit"}).raise_for_status()
        result = self.apply(plan())
        self.assertFalse(result["ok"])
        self.assertIn("parent:description", result["operations"][0]["unapproved_changes"])
        self.assertEqual(self.current("parent")["description"], "Concurrent edit")

    def test_history_failure_after_write_is_unknown_and_stops(self):
        self.split()
        owner = self
        real = self.api.request
        def request(method, path, body=None, request_id=None):
            if owner.writes() and path.startswith("/api/history?"):
                raise OSError("History unavailable")
            return real(method, path, body, request_id)
        self.api.request = request
        result = self.apply(plan(patch_op(), create_op()))
        self.assertFalse(result["ok"])
        self.assertEqual(result["operations"][1]["status"], "not_attempted")


if __name__ == "__main__":
    unittest.main()
