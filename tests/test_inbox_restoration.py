"""Restoration acceptance through real modules with fake external AI/runner IO."""
import asyncio
import copy
import json
import unittest
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import ai_inbox
import inbox_automation as automation
import inbox_generation as generation
import main
import task_enrichment
import test_ai_inbox as fixtures
from inbox_store import InboxStore, InboxStoreError


class RestorationTests(unittest.IsolatedAsyncioTestCase):
    setUp = fixtures.InboxBackendTests.setUp
    tearDown = fixtures.InboxBackendTests.tearDown
    write = fixtures.InboxBackendTests.write
    client = fixtures.InboxBackendTests.client

    def settings(self, **values):
        InboxStore(main.inbox_directory()).mutate(lambda s: s["settings"].update(simplified_configured=True, automation_enabled=True, **values))

    def service(self, **values):
        client = fixtures.RoutingLlm(**values)
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=client)
        return client

    async def scan(self, **options):
        return await automation.scan(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE,
            apply_draft_callback=main.apply_inbox_draft_to_board, apply_split_callback=main.apply_inbox_split_to_board,
            create_task_callback=main.create_inbox_idea_task, **options)

    async def test_follow_prepares_distinct_field_artifact_and_never_executes(self):
        self.settings(suggestion_types=["draft", "follow"], auto_execution={"p1": ["draft"]})
        llm = self.service(improve_result={"summary": "Next step", "changes": [{"field": "checks.next", "before": "", "after": "Ask for access evidence", "reason": "Blocked", "kind": "proposal"}], "questions": []})
        await self.scan(task_id="t2", trigger="changes")
        rows = main.inbox_projection()["items"]
        self.assertEqual({r["suggestion_type"] for r in rows}, {"draft", "follow"})
        follow = next(r for r in rows if r["suggestion_type"] == "follow")
        self.assertEqual(follow["result"]["draft"]["changes"][0]["field"], "checks.next")
        self.assertEqual(follow["state"], "open")
        for call in llm.calls:
            self.assertNotIn("Ship shadow validation", call["user"])
            self.assertNotIn("Waiting acceptance", call["user"])

    async def test_ready_today_prepares_without_permission_and_without_launch(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(fixtures.board(repo))
        runner = fixtures.FakeRunner(repo)
        self.settings(suggestion_types=["agent", "launch_today"], auto_execution={})
        await self.scan(dispatch_dir=main.dispatch_directory(), runner_factory=lambda: runner)
        rows = main.inbox_projection()["items"]
        ready = next(r for r in rows if r["suggestion_type"] == "launch_today")
        self.assertEqual(ready["result"]["plan"]["state"], "prepared")
        self.assertIn("kanban.result.v2", ready["result"]["plan"]["detail"]["prompt"])
        self.assertFalse(any(command[0] == "git" and "worktree" in command for command in runner.commands))
        self.assertTrue(any(r["suggestion_type"] == "agent" for r in rows))

    async def test_scoped_today_uses_global_occupancy_without_other_task_text(self):
        data = main.planning_state_readonly()
        data["projects"][0]["plate"]["entries"] = []
        data["projects"].append({"id": "p2", "name": "Other", "tasks": [{"id": "other", "title": "PRIVATE UNRELATED TEXT", "status": "in_progress"}], "plate": {"entries": [{"task_id": "other", "active": True, "bandwidth": 5}]}})
        scoped = generation.scoped_snapshot(data, {"project_scope": "p1"})
        prepared = task_enrichment.today_planner.build_plan_prompt(scoped)
        self.assertEqual(prepared["scan"]["remaining"], 1)
        self.assertNotIn("PRIVATE UNRELATED TEXT", prepared["user_prompt"])
        self.assertNotIn('"other"', prepared["user_prompt"])

    async def test_partial_generation_failure_does_not_block_draft_or_replace_on_all_failure(self):
        self.settings(suggestion_types=["draft", "today"])
        self.service()
        async def fail(*args):
            raise ValueError("Today provider offline")
        with patch.object(main.AI_SERVICE, "plan_today", fail):
            result = await self.scan(mode="replace")
        self.assertGreater(result["prepared"], 0)
        self.assertEqual(result["failures"], 1)
        self.assertTrue(any(r["result"]["draft"] for r in main.inbox_projection()["items"]))
        self.assertEqual(main.inbox_projection()["scan"]["status"], "partial")

    async def test_cancelled_staged_generation_keeps_visible_queue(self):
        self.settings(suggestion_types=["draft"])
        self.service()
        await self.scan()
        before = InboxStore(main.inbox_directory()).load()["snapshot"]["items"]
        started = asyncio.Event()
        async def wait(*args):
            started.set()
            await asyncio.Future()
        with patch.object(main.AI_SERVICE, "improve_task", wait):
            job = asyncio.create_task(self.scan(mode="replace"))
            await started.wait()
            job.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await job
        self.assertEqual(InboxStore(main.inbox_directory()).load()["snapshot"]["items"], before)

    async def test_insight_checks_source_destination_and_real_created_id(self):
        data = fixtures.board()
        data["projects"].append({"id": "p2", "name": "Migration", "tasks": []})
        self.write(data)
        self.settings(suggestion_types=["insights"], insights_destination="fixed", insights_project="p2", auto_create_insight_tasks=True, auto_execution={"p2": ["insights"]})
        idea = {"project_id": "p1", "source_task_id": "t2", "title": "Investigate access gaps", "description": "Validate missing access evidence", "evidence": "Blocked on access", "checks": {"scope": "Validate access evidence", "deliverable": "Gap report", "criteria": "Evidence linked"}}
        llm = fixtures.FakeLlm({"ideas": [idea]})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        await self.scan(task_id="t2", trigger="changes")
        projection = main.inbox_projection()
        insight = next(r for r in projection["items"] if r["kind"] == "idea")
        created = insight["result"]["created_task"]
        self.assertEqual(created["project_id"], "p2")
        stored = main.planning_state_readonly()
        target = next(t for p in stored["projects"] if p["id"] == "p2" for t in p["tasks"] if t["id"] == created["task_id"])
        self.assertEqual(target["checks"]["scope"], idea["checks"]["scope"])
        self.assertEqual(target["checks"]["deliverable"], "Gap report")
        self.assertEqual(target["status"], "backlog")
        self.assertIn("source_task_id: t2", target["description"])
        self.assertEqual(insight["source_task_id"], "t2")
        self.assertEqual(insight["destination_project_id"], "p2")
        record = next(r["record"] for r in projection["runs"] if r["kind"] == "create_task")
        self.assertEqual(record["project_id"], "p2")

    async def test_get_does_not_merge_legacy_insights_or_replace_batches(self):
        self.settings(suggestion_types=["draft"])
        self.service()
        await self.scan()
        await self.scan()
        with patch.object(ai_inbox, "refresh_run_notifications", side_effect=AssertionError("Legacy side effect")):
            rows = main.inbox_projection()["items"]
            self.assertGreater(len(rows), 1)

    async def test_run_facts_survive_rename_and_item_removal(self):
        self.settings(suggestion_types=["draft"])
        self.service()
        await self.scan()
        store = InboxStore(main.inbox_directory())
        before = [r["record"] for r in store.load()["runs"].values()]
        main.update_state(lambda data: data["projects"][0].update(name="Renamed"))
        store.mutate(lambda s: s["snapshot"].update(items=[]))
        self.assertEqual([r["record"] for r in store.load()["runs"].values()], before)
        self.assertTrue(any(r["project"] == "Migration" for r in before))

    async def test_user_edit_during_scan_is_observed_on_next_tick(self):
        self.settings(suggestion_types=["draft"], startup_enabled=True, task_change_enabled=True)
        scheduler = automation.Scheduler()
        now = datetime.now().astimezone()
        async def first(*args, **kwargs):
            main.update_state(lambda data: data["projects"][0]["tasks"][1].update(title="User edit during scan"))
        with patch.object(automation, "scan", AsyncMock(side_effect=first)):
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, now=now)
        with patch.object(automation, "scan", AsyncMock()) as scan:
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, now=now + timedelta(seconds=15))
            self.assertTrue(any(c.kwargs.get("task_id") == "t2" for c in scan.await_args_list))

    async def test_automatic_write_does_not_recursively_trigger_task_change(self):
        self.settings(suggestion_types=["draft"], task_change_enabled=True)
        scheduler = automation.Scheduler()
        await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None)
        with automation.automatic_origin():
            main.update_state(lambda data: data["projects"][0]["tasks"][1].update(title="Automatic edit"))
        with patch.object(automation, "scan", AsyncMock()) as scan:
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None)
            scan.assert_not_called()

    async def test_live_result_collection_delivers_exact_source_run_with_ui_closed(self):
        self.settings(suggestion_types=[], agent_result_enabled=True)
        scheduler = automation.Scheduler()
        with patch.object(automation, "scan", AsyncMock()) as scan, patch.object(automation.orca_dispatch, "list_runs", return_value=[]) as collect:
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir="fake", runner_factory=lambda: object())
            collect.return_value = [{"id": "run-1", "task_id": "t2", "state": "launched", "final_state": "done"}]
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir="fake", runner_factory=lambda: object())
            scan.assert_awaited_once()
            self.assertEqual(scan.await_args.kwargs["source_run_id"], "run-1")
            await scheduler.tick(main.inbox_directory(), main.planning_state_readonly, None, dispatch_dir="fake", runner_factory=lambda: object())
            self.assertEqual(scan.await_count, 1)

    async def test_open_insights_and_split_artifacts_survive_legacy_retention_caps(self):
        store = InboxStore(main.inbox_directory())
        def seed(s):
            for i in range(220):
                key = f"idea:batch:{i}"
                s["ideas"][key] = {"key": key, "title": f"Idea {i}"}
                s["results"][key] = {"split": {"state": "pending", "subtasks": [{"title": "Child"}]}}
        store.mutate(seed)
        state = store.load()
        self.assertEqual(len(state["ideas"]), 220)
        self.assertEqual(len(state["results"]), 220)

    def today_fixture(self):
        data = fixtures.board()
        data["projects"][0]["plate"]["entries"] = []
        data["projects"].append({"id": "p2", "name": "Other", "tasks": [{"id": "other", "title": "Other candidate", "status": "defining"}]})
        self.write(data)
        plan = {"schema_version": 2, "urgent": [], "candidates": [
            {"task_id": "t2", "project_id": "p1", "hours": 1},
            {"task_id": "t3", "project_id": "p1", "hours": 1},
            {"task_id": "other", "project_id": "p2", "hours": 1}]}
        class Service:
            async def plan_today(self, request, provider):
                return copy.deepcopy(plan)
        main.AI_SERVICE = Service()
        return plan

    async def test_today_stale_and_invalid_selection_reject_without_board_write(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"])
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("kind") == "today_plan")
        main.update_state(lambda d: None)  # Publish fixture migrations before byte-level mutation assertions.
        before = main.DATA_PATH.read_bytes()
        async with self.client() as client:
            response = await client.post("/api/today-plan/apply", json={"inbox_item_id": row["id"], "items": [{"task_id": "t1", "project_id": "p1", "bandwidth": 1.0}]})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "invalid_today_selection")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        main.update_state(lambda d: d["projects"][0]["tasks"][1].update(title="Changed candidate"))
        before = main.DATA_PATH.read_bytes()
        async with self.client() as client:
            response = await client.post("/api/today-plan/apply", json={"inbox_item_id": row["id"], "items": [{"task_id": "t2", "project_id": "p1", "bandwidth": 1.0}]})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "stale_today_plan")
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    async def test_today_global_plan_applies_selected_tasks_across_projects(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"])
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("kind") == "today_plan")
        main.apply_today_plan(main.TodayPlanApply(inbox_item_id=row["id"], items=[
            main.TodayPlanItem(task_id="t2", project_id="p1", bandwidth=1.0),
            main.TodayPlanItem(task_id="other", project_id="p2", bandwidth=1.0)]))
        data = main.planning_state_readonly()
        self.assertEqual({e["task_id"] for e in data["projects"][0]["plate"]["entries"] if e["active"]}, {"t2"})
        self.assertEqual({e["task_id"] for e in data["projects"][1]["plate"]["entries"] if e["active"]}, {"other"})
        remaining = next(r for r in main.inbox_projection()["items"] if r["id"] == row["id"])
        self.assertEqual(remaining["state"], "open")
        self.assertEqual([e["task_id"] for e in remaining["today_plan"]["candidates"]], ["t3"])

    async def test_today_partial_application_preserves_unselected_and_other_project(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"])
        await self.scan()
        row = next(r for r in main.inbox_projection()["items"] if r.get("kind") == "today_plan")
        main.apply_today_plan(main.TodayPlanApply(inbox_item_id=row["id"], items=[main.TodayPlanItem(task_id="t2", project_id="p1", bandwidth=1.0)]))
        rows = main.inbox_projection()["items"]
        remaining = next(r for r in rows if r["id"] == row["id"])
        self.assertEqual(remaining["state"], "open")
        self.assertEqual([e["task_id"] for e in remaining["today_plan"]["candidates"]], ["t3", "other"])
        self.assertTrue(remaining["today_stale"])
        self.assertFalse(main.planning_state_readonly()["projects"][1]["plate"]["entries"])

    async def test_today_earlier_project_write_stales_later_frozen_plan(self):
        self.today_fixture()
        self.settings(suggestion_types=["today"], auto_execution={"p1": ["today"]})
        await self.scan(trigger="interval", apply_today_callback=lambda body: main.apply_today_plan(main.TodayPlanApply(**body)))
        data = main.planning_state_readonly()
        self.assertEqual({e["task_id"] for e in data["projects"][0]["plate"]["entries"] if e["active"]}, {"t2", "t3"})
        self.assertFalse(data["projects"][1]["plate"]["entries"])
        rows = main.inbox_projection()["items"]
        later = next(r for r in rows if r.get("kind") == "today_plan")
        self.assertEqual(later["state"], "open")
        self.assertTrue(later["today_stale"])
        self.assertEqual([e["task_id"] for e in later["today_plan"]["candidates"]], ["other"])

    async def test_execution_admission_rechecks_permission_after_outer_check(self):
        self.settings(suggestion_types=[], auto_execution={"p1": ["draft"]})
        invoked = []
        async def action(run):
            invoked.append(run)
        with automation.execution_admission("p1", "draft"):
            self.settings(suggestion_types=[], auto_execution={})
            with self.assertRaisesRegex(ValueError, "revoked before admission"):
                await ai_inbox.execute_job(main.inbox_directory(), "apply_draft", "interval", "task:t2", "item", action)
        self.assertFalse(invoked)
        self.assertFalse(InboxStore(main.inbox_directory()).load()["runs"])

    async def test_failed_receipt_after_board_commit_never_replays_or_continues(self):
        self.settings(suggestion_types=["draft"], auto_execution={"p1": ["draft"]})
        self.service(improve_result={"summary": "Edit", "changes": [{"field": "title", "before": "Waiting access", "after": "Waiting for access", "reason": "Clear wording", "kind": "wording"}], "questions": []})
        original = InboxStore.mutate
        committed = []
        def apply(draft, fields):
            result = main.apply_inbox_draft_to_board(draft, fields)
            committed.append(result)
            return result
        def mutate(store, callback):
            if committed and store.path.parent == main.inbox_directory():
                raise InboxStoreError("Simulated receipt publication failure")
            return original(store, callback)
        with patch.object(InboxStore, "mutate", mutate):
            with self.assertRaises(InboxStoreError):
                await automation.scan(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE, trigger="changes", task_id="t2", apply_draft_callback=apply)
        self.assertEqual(len(committed), 1)
        self.assertEqual(next(t for t in main.planning_state_readonly()["projects"][0]["tasks"] if t["id"] == "t2")["title"], "Waiting for access")
        ai_inbox.recover_interrupted(main.inbox_directory())
        runs = InboxStore(main.inbox_directory()).load()["runs"].values()
        interrupted = next(r for r in runs if r["kind"] == "apply_draft")
        self.assertEqual(interrupted["error"]["code"], "outcome_unknown")

    async def test_run_insight_evidence_is_grounded_in_exact_report(self):
        client = fixtures.FakeLlm({"ideas": [{"project_id": "p1", "source_task_id": "t2", "title": "Check missing log", "description": "Collect evidence", "evidence": "Missing trace log", "checks": {"scope": "Trace log", "deliverable": "Report", "criteria": "Evidence checked"}}]})
        service = task_enrichment.EnrichmentService(client=client)
        scoped = generation.scoped_snapshot(main.planning_state_readonly(), {"project_scope": "all"}, "t2")
        ideas = await generation.generate_insights(service, scoped, task_id="t2", source_run_id="run-1", run_evidence={"run_id": "run-1", "result": {"open_questions": ["Missing trace log"]}})
        self.assertEqual(len(ideas), 1)
        self.assertEqual(ideas[0]["source_run_id"], "run-1")
        self.assertNotIn("Ship shadow validation", client.calls[0]["user"])
