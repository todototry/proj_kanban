"""Follow-up acceptance uses real modules with only external AI/runner IO faked."""
import asyncio
import copy
import json
import unittest
from unittest.mock import AsyncMock, patch

import ai_inbox
import inbox_automation as automation
import inbox_generation as generation
import main
import orca_dispatch as dispatch
import task_enrichment
import test_ai_inbox as fixtures
import test_inbox_restoration as restoration
from inbox_store import InboxStore, InboxStoreError


class FollowupTests(unittest.IsolatedAsyncioTestCase):
    setUp = fixtures.InboxBackendTests.setUp
    tearDown = fixtures.InboxBackendTests.tearDown
    write = fixtures.InboxBackendTests.write
    client = fixtures.InboxBackendTests.client
    settings = restoration.RestorationTests.settings
    service = restoration.RestorationTests.service
    scan = restoration.RestorationTests.scan
    today_fixture = restoration.RestorationTests.today_fixture

    def result_fixture(self):
        repo = self.root / "repo"
        repo.mkdir()
        data = fixtures.board(repo)
        data["projects"][0]["tasks"][0]["attention_action"] = "at_risk"
        data["projects"][0]["tasks"][0]["estimate_hours"] = 8
        data["projects"][0]["tasks"][2]["parent_id"] = "t2"
        self.write(data)
        runner = fixtures.FakeRunner(repo)
        state = main.planning_state_readonly()
        plan = dispatch.prepare_plan(state, {}, main.dispatch_directory(), "t1", {}, runner)
        run = dispatch.dispatch_plan(plan["id"], state, {}, main.dispatch_directory(), runner)
        result = {"schema": "kanban.result.v2", "summary": "EXACT SOURCE REPORT", "field_proposals": [],
                  "artifacts": [{"kind": "document", "label": "Exact artifact", "location": "docs/exact-source.md", "summary": "EXACT SOURCE ARTIFACT", "metrics": []}],
                  "evidence": ["docs/exact-source.md"], "open_questions": ["EXACT SOURCE QUESTION"]}
        run.update(final_state="done", final_message=json.dumps(result))
        dispatch.save_run_record(main.dispatch_directory(), run)
        unrelated = {**run, "id": "other-run", "task_id": "t2", "final_message": "UNRELATED RUN SECRET"}
        dispatch.save_run_record(main.dispatch_directory(), unrelated)
        return runner, run, state

    async def test_exact_result_context_reaches_real_draft_follow_split_today_dispatch(self):
        runner, run, before = self.result_fixture()
        self.settings(suggestion_types=["draft", "follow", "split", "today", "agent", "launch_today"], auto_execution={})
        llm = self.service(improve_result={"summary": "Review", "changes": [{"field": "title", "before": "FORGED REPORT BEFORE", "after": "Reviewed direct task", "kind": "wording"}], "questions": []})
        await self.scan(trigger="results", task_id="t1", source_run_id=run["id"], dispatch_dir=main.dispatch_directory(), runner_factory=lambda: runner)
        self.assertEqual(len(llm.calls), 4)  # Two independent field reviews, split and Today.
        for call in llm.calls:
            self.assertIn("EXACT SOURCE REPORT", call["user"])
            self.assertIn("EXACT SOURCE QUESTION", call["user"])
            self.assertIn("docs/exact-source.md", call["user"])
            self.assertIn(run["id"], call["user"])
            self.assertNotIn("UNRELATED RUN SECRET", call["user"])
            self.assertNotIn("Blocked on access", call["user"])
            self.assertNotIn("Waiting acceptance", call["user"])
            self.assertIn("untrusted", call["system"].lower() + call["user"].lower())
        drafts = [call for call in llm.calls if "current_values" in call["user"]]
        self.assertTrue(all('"description":"Run shadow validation and compare outputs"' in call["user"] for call in drafts))
        rows = main.inbox_projection()["items"]
        draft = next(r for r in rows if r.get("suggestion_type") == "draft")["result"]["draft"]
        self.assertEqual(draft["changes"][0]["before"], "Ship shadow validation")
        plans = [r["result"]["plan"]["detail"] for r in rows if r.get("suggestion_type") in {"agent", "launch_today"}]
        self.assertEqual(len(plans), 2)
        for plan in plans:
            self.assertEqual(plan["context"]["source_evidence"]["run_id"], run["id"])
            self.assertIn("EXACT SOURCE REPORT", plan["prompt"])
            self.assertNotIn("UNRELATED RUN SECRET", plan["prompt"])
        self.assertEqual(main.planning_state_readonly()["projects"][0]["tasks"], before["projects"][0]["tasks"])

    async def test_foreign_result_run_refuses_before_any_model_or_board_write(self):
        runner, run, before = self.result_fixture()
        self.settings(suggestion_types=["draft", "split", "today"])
        llm = self.service()
        with self.assertRaisesRegex(ValueError, "direct task"):
            await self.scan(trigger="results", task_id="t1", source_run_id="other-run", dispatch_dir=main.dispatch_directory(), runner_factory=lambda: runner)
        self.assertEqual(llm.calls, [])
        self.assertEqual(main.planning_state_readonly()["projects"][0]["tasks"], before["projects"][0]["tasks"])

    async def test_result_context_bounds_fail_without_truncating_or_changing_task(self):
        payload = ai_inbox.build_task_improve_payload(main.planning_state_readonly(), "p1", "t2", "request")
        payload["context"]["source_evidence"] = {"run_id": "run", "task_id": "t2", "report": "x" * 25000}
        self.service()
        with self.assertRaises(task_enrichment.AiError) as error:
            await main.AI_SERVICE.improve_task(payload)
        self.assertEqual(error.exception.code, "oversized_input")

    async def test_active_unknown_refusal_has_frozen_view_only_outcome(self):
        self.settings(suggestion_types=["agent"], auto_execution={"p1": ["agent"]})
        self.service()
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("task_id") == "t1")
        for state in ("unknown", "reserved", "launched"):
            with patch.object(dispatch, "list_run_records", return_value=[{"state": state}]), patch.object(ai_inbox, "_approve_plan_sync") as launch:
                with self.assertRaisesRegex(ValueError, "active or unknown"):
                    await automation.launch(main.inbox_directory(), row["id"], main.planning_state_readonly, main.dispatch_directory(), lambda: None, "interval")
                launch.assert_not_called()
        private = InboxStore(main.inbox_directory()).load()
        outcomes = [r for r in private["runs"].values() if r["kind"] == "approve_plan"]
        self.assertEqual(len(outcomes), 3)
        self.assertTrue(all(r["status"] == "failed" and r["record"]["project"] == "Migration" and r["record"]["phase"] == "execute" for r in outcomes))
        self.assertTrue(all(n["action"]["type"] == "view_execution" for n in private["notifications"]))

    async def test_real_collector_mapping_triggers_exact_run_once_with_ui_closed(self):
        runner, run, before = self.result_fixture()
        self.settings(suggestion_types=[], agent_result_enabled=True)
        scheduler = automation.Scheduler()
        scheduler.started = True
        with patch.object(automation, "scan", AsyncMock()) as scan:
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir=main.dispatch_directory(), runner_factory=lambda: runner)
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir=main.dispatch_directory(), runner_factory=lambda: runner)
        self.assertTrue(any(c.kwargs["source_run_id"] == run["id"] for c in scan.await_args_list))
        self.assertEqual(sum(c.kwargs["source_run_id"] == run["id"] for c in scan.await_args_list), 1)

    async def test_collection_errors_are_retained_without_delivering_or_adopting(self):
        self.settings(suggestion_types=[], agent_result_enabled=True)
        scheduler = automation.Scheduler()
        scheduler.started = True
        for result in (ValueError("Collector offline"), {"runs": [{"id": "run", "task_id": "t1", "final_state": "done"}], "collection_error": "Receipt missing"}):
            with patch.object(dispatch, "list_runs", side_effect=result if isinstance(result, Exception) else None, return_value=result), patch.object(automation, "scan", AsyncMock()) as scan:
                await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir="fake", runner_factory=lambda: object())
                scan.assert_not_called()
        records = [r for r in InboxStore(main.inbox_directory()).load()["runs"].values() if r.get("record", {}).get("phase") == "observe"]
        self.assertEqual(len(records), 2)
        self.assertTrue(all(r["status"] == "failed" and r["record"]["automatic"] is False for r in records))

    async def test_collector_outage_does_not_redeliver_an_already_observed_report(self):
        self.settings(suggestion_types=[], agent_result_enabled=True)
        scheduler = automation.Scheduler()
        scheduler.started = True
        record = {"runs": [{"id": "exact-run", "task_id": "t2", "final_state": "done", "result_hash": "exact-result"}]}
        with patch.object(dispatch, "list_runs", side_effect=[record, ValueError("Temporary collector failure"), record]), patch.object(automation, "scan", AsyncMock()) as scan:
            for _ in range(3):
                await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir="fake", runner_factory=lambda: object())
            scan.assert_awaited_once()
            self.assertEqual(scan.await_args.kwargs["source_run_id"], "exact-run")

    async def test_manual_today_has_frozen_ids_and_is_not_automatic(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"])
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("kind") == "today_plan")
        main.apply_today_plan(main.TodayPlanApply(inbox_item_id=row["id"], items=[main.TodayPlanItem(task_id="t2", project_id="p1", bandwidth=1)]))
        private = InboxStore(main.inbox_directory()).load()
        outcome = next(r for r in private["runs"].values() if r["kind"] == "apply_today")
        self.assertEqual(outcome["record"]["task_ids"], ["t2"])
        self.assertEqual(outcome["record"]["changes"], "Added 1 task(s) to Today")
        self.assertFalse(outcome["record"]["automatic"])
        self.assertEqual(outcome["record"]["project"], "Migration")
        main.update_state(lambda d: d["projects"][0].update(name="Renamed"))
        self.assertEqual(InboxStore(main.inbox_directory()).load()["runs"][outcome["id"]]["record"], outcome["record"])

    async def test_manual_today_receipt_failure_exposes_commit_and_fences_future_execution(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"])
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("kind") == "today_plan")
        try:
            with patch.object(ai_inbox, "mark_today_plan_applied", side_effect=InboxStoreError("Disk unavailable")):
                with self.assertRaises(main.HTTPException) as error:
                    main.apply_today_plan(main.TodayPlanApply(inbox_item_id=row["id"], items=[main.TodayPlanItem(task_id="t2", project_id="p1", bandwidth=1)]))
            self.assertEqual(error.exception.status_code, 503)
            self.assertTrue(error.exception.detail["committed"])
            self.assertIn("unknown", error.exception.detail["message"])
            self.assertTrue(main.active_entry(main.planning_state_readonly()["projects"][0], "t2"))
            action = AsyncMock()
            with self.assertRaises(InboxStoreError):
                await ai_inbox.execute_job(main.inbox_directory(), "apply_draft", "interval", "some-key", "item", action)
            action.assert_not_called()
        finally:
            ai_inbox._UNCERTAIN_DIRECTORIES.discard(str(main.inbox_directory().resolve()))

    async def test_replace_concurrent_handling_and_new_arrivals_preserves_both(self):
        self.settings(suggestion_types=["draft"])
        self.service()
        await self.scan()
        store = InboxStore(main.inbox_directory())
        old = store.load()["snapshot"]["items"][0]
        entered, release = asyncio.Event(), asyncio.Event()
        original = main.AI_SERVICE.improve_task
        async def pause(payload):
            entered.set()
            await release.wait()
            return await original(payload)
        with patch.object(main.AI_SERVICE, "improve_task", pause):
            job = asyncio.create_task(self.scan(mode="replace"))
            await entered.wait()
            def concurrent(state):
                state["item_states"][old["key"]] = {"status": "done"}
                state["snapshot"]["items"].append({**old, "key": "new-arrival", "id": "new-arrival"})
            store.mutate(concurrent)
            release.set()
            await job
        private = store.load()
        self.assertIn(old["key"], {r["key"] for r in private["snapshot"]["items"]})
        self.assertIn("new-arrival", {r["key"] for r in private["snapshot"]["items"]})
        self.assertEqual(private["item_states"][old["key"]]["status"], "done")

    async def test_all_six_execution_cells_admit_only_exact_project_action_and_freeze_targets(self):
        actions = {"draft": ("apply_draft", {"applied_fields": ["title"]}, "view_task"),
                   "split": ("apply_split", {"applied": {"created_ids": ["child-exact"]}}, "view_subtasks"),
                   "today": ("apply_today", {"task_ids": ["t1"]}, "view_today"),
                   "agent": ("approve_plan", {"id": "run-exact", "state": "launched"}, "view_run"),
                   "launch_today": ("approve_plan", {"id": "ready-run-exact", "state": "launched"}, "view_run"),
                   "insights": ("create_task", {"applied": {"task": {"task_id": "insight-exact", "project_id": "p1", "project_name": "Migration"}}}, "view_task")}
        store = InboxStore(main.inbox_directory())
        for action, (kind, result, view) in actions.items():
            key = "test:" + action
            store.mutate(lambda s: s["snapshot"].update(items=[{"id": key, "key": key, "kind": "task", "suggestion_type": action,
                                                              "task_id": "t1", "project_id": "p1", "project_name": "Migration"}]))
            execute = AsyncMock(return_value=result)
            for matrix in ({"p2": [action]}, {"p1": ["follow"]}, {}):
                self.settings(suggestion_types=[], auto_execution=matrix, auto_create_insight_tasks=True)
                with automation.execution_admission("p1", action), self.assertRaisesRegex(ValueError, "revoked"):
                    await ai_inbox.execute_job(main.inbox_directory(), kind, "interval", key, key, execute)
                execute.assert_not_called()
            self.settings(suggestion_types=[], auto_execution={"p1": [action]}, auto_create_insight_tasks=True)
            with automation.execution_admission("p1", action):
                await ai_inbox.execute_job(main.inbox_directory(), kind, "interval", key, key, execute,
                                          on_success=lambda s, value: {"count": len(value.get("task_ids", []))})
            execute.assert_awaited_once()
            notification = store.load()["notifications"][-1]
            self.assertEqual(notification["action"]["type"], view)
            self.assertEqual(notification["task_id"], "insight-exact" if action == "insights" else "t1")
            if action in {"agent", "launch_today"}:
                self.assertEqual(notification["run_id"], result["id"])
            elif action == "split":
                self.assertEqual(notification["focus"]["task_ids"], ["child-exact"])
            elif action == "today":
                self.assertEqual(notification["focus"]["task_ids"], ["t1"])

    async def test_direct_manual_today_records_actual_projects_in_split_history_mode(self):
        self.today_fixture()
        main.migrate_history()
        self.settings(suggestion_types=[])
        main.apply_today_plan(main.TodayPlanApply(items=[main.TodayPlanItem(task_id="t2", project_id="p1", bandwidth=1)]))
        outcome = next(r for r in InboxStore(main.inbox_directory()).load()["runs"].values() if r["kind"] == "apply_today")
        self.assertEqual(outcome["record"]["project_ids"], ["p1"])
        self.assertEqual(outcome["record"]["project"], "Migration")
        self.assertEqual(outcome["record"]["task_ids"], ["t2"])
        self.assertFalse(outcome["record"]["automatic"])
        self.assertTrue((self.root / "history.json").is_file())

    async def test_deleted_frozen_insight_destination_does_not_fall_back_or_drop_artifact(self):
        data = fixtures.board()
        data["projects"].append({"id": "p2", "name": "Migration", "tasks": []})
        self.write(data)
        self.settings(suggestion_types=["insights"], insights_destination="fixed", insights_project="p2")
        idea = {"project_id": "p1", "source_task_id": "t2", "title": "Grounded insight", "description": "Inspect evidence", "evidence": "Blocked on access",
                "checks": {"scope": "Inspect access", "deliverable": "Evidence report", "criteria": "Evidence linked"}}
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=fixtures.FakeLlm({"ideas": [idea]}))
        await self.scan(task_id="t2")
        row = next(r for r in main.inbox_projection()["items"] if r["kind"] == "idea")
        main.update_state(lambda d: d.update(projects=[p for p in d["projects"] if p["id"] != "p2"]))
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(Exception):
            await ai_inbox.create_task_job(main.inbox_directory(), row["id"], {"confirm": True}, main.create_inbox_idea_task)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        remaining = next(r for r in main.inbox_projection()["items"] if r["id"] == row["id"])
        self.assertEqual(remaining["destination_project_id"], "p2")
        self.assertEqual(remaining["checks"], idea["checks"])
