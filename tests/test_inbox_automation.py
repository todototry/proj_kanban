"""Simplified production automation with isolated stores and fake AI/executors."""
import copy
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import ai_inbox
import inbox_automation as automation
from inbox_store import InboxStore


class AutomationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = self.temp.name
        self.store = InboxStore(self.directory)
        self.data = {"projects": [{"id": "p1", "name": "One", "tasks": [{"id": "t1", "title": "Task"}]},
                                  {"id": "p2", "name": "Two", "tasks": [{"id": "t2", "title": "Other"}]}]}
        self.raw = [{"id": "original", "key": "task:t1", "kind": "task", "task_id": "t1", "project_id": "p1",
                     "project_name": "One", "title": "Task", "source_revision": "revision", "actions": [{"type": "draft"}],
                     "action": {"type": "draft"}}]
        self.deterministic = patch.object(ai_inbox, "deterministic_scan", side_effect=lambda *a, **kw: {
            "items": copy.deepcopy(self.raw), "scan": {}, "summary": {}, "warnings": []})
        self.deterministic.start()
        self.addCleanup(self.deterministic.stop)
        self.enrich = AsyncMock(return_value={"enrichment": {}, "ideas": [], "model_items": 0})
        self.enrichment = patch.object(ai_inbox, "enrich_items_with_ai", self.enrich)
        self.enrichment.start()
        self.addCleanup(self.enrichment.stop)
        self.generate = AsyncMock(return_value={})
        self.generator = patch.object(ai_inbox, "generate_draft_job", self.generate)
        self.generator.start()
        self.addCleanup(self.generator.stop)
        self.settings(suggestion_types=["draft"], automation_enabled=True)

    def settings(self, **values):
        self.store.mutate(lambda state: state["settings"].update(values))

    async def scan(self, **kwargs):
        return await automation.scan(self.directory, lambda: copy.deepcopy(self.data), None, **kwargs)

    async def test_append_never_deduplicates_repeated_task_suggestions(self):
        await self.scan()
        await self.scan(trigger="interval")
        rows = self.store.load()["snapshot"]["items"]
        self.assertEqual(len(rows), 2)
        self.assertNotEqual(rows[0]["key"], rows[1]["key"])
        self.assertEqual([r["task_id"] for r in rows], ["t1", "t1"])

    async def test_manual_does_not_execute_permitted_cell(self):
        self.settings(auto_execution={"p1": ["draft"]})
        with patch.object(automation, "apply_draft", AsyncMock()) as apply:
            await self.scan()
            apply.assert_not_called()
            await self.scan(trigger="changes", task_id="t1")
            apply.assert_awaited_once()

    async def test_project_and_action_permissions_are_independent(self):
        for matrix in ({"p2": ["draft"]}, {"p1": ["split"]}, {}):
            self.settings(auto_execution=matrix)
            with patch.object(automation, "apply_draft", AsyncMock()) as apply:
                await self.scan(trigger="interval")
                apply.assert_not_called()

    async def test_disable_during_generation_prevents_write(self):
        self.settings(auto_execution={"p1": ["draft"]})
        async def generate(*args, **kwargs):
            self.settings(automation_enabled=False)
        self.generate.side_effect = generate
        with patch.object(automation, "apply_draft", AsyncMock()) as apply:
            await self.scan(trigger="interval")
            apply.assert_not_called()

    async def test_failed_replace_retains_previous_queue_and_handled_records(self):
        await self.scan()
        before = copy.deepcopy(self.store.load()["snapshot"]["items"])
        self.generate.side_effect = ValueError("AI unavailable")
        await self.scan(mode="replace")
        self.assertEqual(self.store.load()["snapshot"]["items"], before)

    async def test_all_artifact_generators_failed_does_not_replace_old_suggestions(self):
        await self.scan()
        before = self.store.load()["snapshot"]["items"]
        self.generate.side_effect = ValueError("generation failed")
        await self.scan(mode="replace")
        self.assertEqual(self.store.load()["snapshot"]["items"], before)

    async def test_today_permission_creates_separate_notification_with_actual_targets(self):
        self.settings(suggestion_types=["today"], auto_execution={"p1": ["today"]})
        class Service:
            async def plan_today(self, request, provider):
                return {"schema_version": 2, "board": {"remaining": 6.0}, "urgent": [], "candidates": [
                    {"task_id": "t1", "project_id": "p1", "hours": 1.0},
                    {"task_id": "t2", "project_id": "p2", "hours": 2.0}]}
        calls = []
        await automation.scan(self.directory, lambda: self.data, Service(), trigger="interval", apply_today_callback=calls.append)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["items"], [{"task_id": "t1", "project_id": "p1", "bandwidth": 1.0}])
        self.assertFalse(calls[0]["replace_related"])
        self.assertFalse(calls[0]["force"])
        self.assertTrue(calls[0]["inbox_item_id"])
        notice = self.store.load()["notifications"][0]
        self.assertEqual(notice["action"]["type"], "view_today")
        self.assertEqual(notice["focus"]["task_ids"], ["t1"])
        self.assertEqual(notice["why_now"], "Added 1 task(s) to Today")

    async def test_auto_launch_never_repeats_unknown_or_active_run(self):
        await self.scan()
        item = self.store.load()["snapshot"]["items"][0]
        for run in ({"state": "unknown"}, {"state": "launched", "final_state": None}):
            with patch.object(automation.orca_dispatch, "list_run_records", return_value=[run]), patch.object(ai_inbox, "prepare_plan_job", AsyncMock()) as prepare:
                with self.assertRaisesRegex(ValueError, "active or unknown"):
                    await automation.launch(self.directory, item["id"], lambda: self.data, "fake", lambda: None, "interval")
                prepare.assert_not_called()

    async def test_successful_replace_keeps_handled_and_notifications(self):
        await self.scan()
        await self.scan()
        rows = self.store.load()["snapshot"]["items"]
        self.store.mutate(lambda s: s["item_states"].update({rows[0]["key"]: {"status": "done"}}))
        self.store.mutate(lambda s: s["notifications"].append({"id": "notice"}))
        await self.scan(mode="replace")
        after = self.store.load()
        self.assertEqual(len(after["snapshot"]["items"]), 2)
        self.assertEqual(after["snapshot"]["items"][0]["key"], rows[0]["key"])
        self.assertEqual(after["notifications"], [{"id": "notice"}])

    async def test_task_local_target_and_project_scope(self):
        self.raw.append({**self.raw[0], "key": "task:t2", "task_id": "t2", "project_id": "p2"})
        await self.scan(trigger="changes", task_id="t1")
        self.assertEqual([r["task_id"] for r in self.store.load()["snapshot"]["items"]], ["t1"])
        data = automation.scoped_state(self.data, {"project_scope": "p2"}, "t1")
        self.assertEqual(data["projects"], [])

    async def test_automatic_disabled_never_calls_ai(self):
        self.settings(automation_enabled=False)
        await self.scan(trigger="startup")
        self.enrich.assert_not_called()

    async def test_insights_route_by_destination_and_require_both_permissions(self):
        self.settings(suggestion_types=["insights"], insights_destination="fixed", insights_project="p2",
                      auto_create_insight_tasks=True, auto_execution={"p1": ["insights"]})
        with patch("inbox_generation.generate_insights", AsyncMock(return_value=[{"title": "Insight", "project_id": "p1", "description": "Finding"}])), patch.object(ai_inbox, "create_task_job", AsyncMock()) as create:
            await self.scan(trigger="interval", create_task_callback=lambda item: item)
            create.assert_not_called()
            self.store.mutate(lambda s: s.update(last_insights_at=(datetime.now().astimezone() - timedelta(days=2)).isoformat()))
            self.settings(auto_execution={"p2": ["insights"]})
            await self.scan(trigger="interval", create_task_callback=lambda item: item)
            create.assert_awaited_once()
        idea = list(self.store.load()["ideas"].values())[-1]
        self.settings(insights_project="p1")
        self.assertEqual(idea["destination_project_id"], "p2")
        projected = ai_inbox._idea_raw_item(idea, [])
        self.assertEqual(projected["destination_project_id"], "p2")

    async def test_today_plan_is_one_global_item_for_all_projects(self):
        self.settings(suggestion_types=["today"])
        class Service:
            async def plan_today(self, request, provider):
                return {"schema_version": 2, "board": {"remaining": 6.0}, "urgent": [], "candidates": [
                    {"task_id": "t1", "project_id": "p1", "hours": 1.0},
                    {"task_id": "t2", "project_id": "p2", "hours": 2.0}]}
        await automation.scan(self.directory, lambda: self.data, Service(), trigger="interval")
        rows = [row for row in self.store.load()["snapshot"]["items"] if row.get("suggestion_type") == "today"]
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]["project_id"])
        self.assertEqual(rows[0]["project_name"], "All projects")
        self.assertTrue(rows[0]["key"].startswith("today:all:"))
        self.assertEqual({entry["project_id"] for entry in rows[0]["today_plan"]["candidates"]}, {"p1", "p2"})
        projected = [item for item in ai_inbox.project_state(self.store.load())["items"]
                     if item.get("suggestion_type") == "today"]
        self.assertEqual(len(projected), 1)
        self.assertEqual(projected[0]["project_name"], "All projects")

    async def test_open_queue_is_capped_to_ten_items(self):
        self.raw[:] = [{**self.raw[0], "id": f"item-{index}", "key": f"task:t{index}", "task_id": f"t{index}",
                        "title": f"Task {index}"} for index in range(15)]
        await self.scan(mode="replace")
        self.assertEqual(len(self.store.load()["snapshot"]["items"]), 10)
        await self.scan(mode="append")
        rows = self.store.load()["snapshot"]["items"]
        self.assertEqual(len(rows), 10)
        projection = ai_inbox.project_state(self.store.load())
        self.assertEqual(len([item for item in projection["items"] if item["state"] == "open"]), 10)
        self.assertEqual(projection["summary"]["open"], 10)

    async def test_projection_caps_preexisting_open_items_at_ten(self):
        raw = [{"id": f"item-{index}", "key": f"task:t{index}", "kind": "task", "task_id": f"t{index}",
                "project_id": "p1", "project_name": "One", "title": f"Task {index}",
                "severity": "urgent" if index < 2 else "normal", "score": float(index),
                "source_revision": "rev", "action": {"type": "open_task"}} for index in range(15)]
        self.store.mutate(lambda state: state.update(snapshot={"items": raw}))
        projection = ai_inbox.project_state(self.store.load())
        open_items = [item for item in projection["items"] if item["state"] == "open"]
        self.assertEqual(len(open_items), 10)
        self.assertEqual(projection["summary"]["open"], 10)
        self.assertEqual({item["key"] for item in open_items}, {"task:t0", "task:t1"} | {f"task:t{index}" for index in range(7, 15)})

    async def test_insights_generation_is_limited_to_once_per_interval(self):
        self.settings(suggestion_types=["insights"])
        generate = AsyncMock(return_value=[])
        with patch("inbox_generation.generate_insights", generate):
            await self.scan(trigger="interval")
            self.assertEqual(generate.await_count, 1)
            await self.scan(trigger="interval")
            self.assertEqual(generate.await_count, 1)
            warnings = self.store.load()["snapshot"]["warnings"]
            self.assertTrue(any("Insights generation is limited" in warning for warning in warnings))
            self.store.mutate(lambda state: state.update(last_insights_at=(datetime.now().astimezone() - timedelta(hours=25)).isoformat()))
            await self.scan(trigger="interval")
            self.assertEqual(generate.await_count, 2)

    async def test_scheduler_startup_interval_and_direct_task_change(self):
        self.settings(startup_enabled=True, interval_enabled=True, task_change_enabled=True, scan_interval_minutes=1)
        scheduler = automation.Scheduler()
        now = datetime.now().astimezone()
        with patch.object(automation, "scan", AsyncMock()) as scan:
            await scheduler.tick(self.directory, lambda: self.data, None, now=now)
            self.assertEqual([c.kwargs["trigger"] for c in scan.await_args_list], ["startup"])
            scan.reset_mock()
            await scheduler.tick(self.directory, lambda: self.data, None, now=now + timedelta(seconds=30))
            scan.assert_not_called()
            self.data["projects"][0]["tasks"][0]["title"] = "Changed"
            await scheduler.tick(self.directory, lambda: self.data, None, now=now + timedelta(seconds=61))
            self.assertEqual([(c.kwargs["trigger"], c.kwargs["task_id"]) for c in scan.await_args_list], [("changes", "t1"), ("interval", None)])

    async def test_scheduler_agent_result_targets_only_its_task(self):
        self.settings(agent_result_enabled=True)
        scheduler = automation.Scheduler()
        with patch.object(automation, "scan", AsyncMock()) as scan, patch.object(automation.orca_dispatch, "list_run_records", return_value=[]) as records:
            await scheduler.tick(self.directory, lambda: self.data, None, dispatch_dir="fake")
            records.return_value = [{"id": "r1", "task_id": "t2", "final_state": "done"}]
            await scheduler.tick(self.directory, lambda: self.data, None, dispatch_dir="fake")
            scan.assert_awaited_once()
            self.assertEqual(scan.await_args.kwargs["trigger"], "results")
            self.assertEqual(scan.await_args.kwargs["task_id"], "t2")
