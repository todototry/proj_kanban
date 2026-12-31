"""Execution outcomes stay separate from pending suggestions and Agent adoption."""
import asyncio
import tempfile
import unittest
from pathlib import Path

import ai_inbox
from inbox_store import InboxStore
from llm_client import AiError


class ExecutionNotificationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.store = InboxStore(self.directory)
        def seed(state):
            state["snapshot"] = {"items": [{
                "id": "item-1", "key": "task:t1", "kind": "task", "task_id": "t1",
                "project_id": "p1", "project_name": "Project One", "title": "Task One",
                "source_revision": "v1", "action": {"type": "draft"},
            }]}
            state["results"]["task:t1"] = {"draft": {
                "id": "draft-1", "state": "pending", "task_id": "t1", "source_revision": "v1",
                "changes": [
                    {"field": "title", "before": "Task One", "after": "Clear title", "kind": "wording"},
                    {"field": "checks.scope", "before": "", "after": "New requirement", "kind": "proposal"},
                ],
            }}
        self.store.mutate(seed)

    def tearDown(self):
        self.temp.cleanup()

    def test_partial_apply_produces_view_notification_and_remaining_proposal(self):
        writes = []
        def apply(draft, fields):
            writes.append(fields)
            return {"projects": []}
        asyncio.run(ai_inbox.apply_draft_job(self.directory, "item-1", {"fields": ["title"]}, apply, trigger="auto"))
        view = ai_inbox.project_state(self.store.load())
        original = next(item for item in view["items"] if item["kind"] == "task")
        notification = next(item for item in view["items"] if item["kind"] == "execution_notification")
        self.assertEqual(writes, [["title"]])
        self.assertEqual(original["state"], "open")
        self.assertEqual(original["result"]["draft"]["state"], "pending")
        self.assertEqual([row["field"] for row in original["result"]["draft"]["changes"]], ["checks.scope"])
        self.assertEqual(notification["action"]["type"], "view_task")
        self.assertEqual(notification["focus"]["fields"], ["title"])
        self.assertEqual(notification["task_id"], "t1")
        self.assertIn("Applied 1", notification["execution"]["changes"])
        self.assertEqual(view["summary"]["pending_suggestions"], 1)
        found, _ = ai_inbox.find_item(self.store.load(), notification["id"])
        self.assertEqual(found["kind"], "execution_notification")

    def test_failure_notification_does_not_report_success_or_remove_draft(self):
        def fail(draft, fields):
            raise AiError("conflict", "Task changed; nothing applied.", 409)
        with self.assertRaises(AiError):
            asyncio.run(ai_inbox.apply_draft_job(self.directory, "item-1", {"fields": ["title"]}, fail, trigger="auto"))
        state = self.store.load()
        notification = state["notifications"][0]
        self.assertEqual(notification["action"]["type"], "view_execution")
        self.assertEqual(notification["execution"]["status"], "failed")
        self.assertIn("Task changed", notification["execution"]["changes"])
        self.assertEqual(state["results"]["task:t1"]["draft"]["state"], "pending")

    def test_manual_apply_does_not_create_automatic_notification(self):
        asyncio.run(ai_inbox.apply_draft_job(self.directory, "item-1", {}, lambda *_: {}, trigger="manual"))
        self.assertEqual(self.store.load()["notifications"], [])

    def test_unconfirmed_launch_notification_is_failure_with_existing_run_pointer(self):
        async def launch(run):
            return {"id": "agent-run-1", "state": "unknown"}
        asyncio.run(ai_inbox.execute_job(self.directory, "approve_plan", "auto", "task:t1", "item-1", launch))
        notification = self.store.load()["notifications"][0]
        self.assertEqual(notification["execution"]["status"], "failed")
        self.assertEqual(notification["action"]["label"], "View details")
        self.assertEqual(notification["run_id"], "agent-run-1")

    def test_launch_notification_and_result_adoption_remain_distinct(self):
        async def launch(run):
            return {"id": "agent-run-1", "state": "launched"}
        asyncio.run(ai_inbox.execute_job(self.directory, "approve_plan", "auto", "task:t1", "item-1", launch))
        notification = self.store.load()["notifications"][0]
        self.assertEqual(notification["run_id"], "agent-run-1")
        self.assertEqual(notification["action"]["type"], "view_run")
        self.assertNotIn("decision", notification)
        self.assertEqual(notification["task_id"], "t1")

    def test_created_insight_uses_new_destination_task_and_preserves_source(self):
        async def create(run):
            return {"applied": {"task": {"task_id": "new-task", "project_id": "p2", "project_name": "Collection"}}}
        asyncio.run(ai_inbox.execute_job(self.directory, "create_task", "auto", "task:t1", "item-1", create))
        notification = self.store.load()["notifications"][0]
        self.assertEqual(notification["task_id"], "new-task")
        self.assertEqual(notification["project_id"], "p2")
        self.assertEqual(notification["action"]["label"], "View task")

    def test_handled_notification_is_not_duplicated_or_counted_as_suggestion(self):
        async def launch(run):
            return {"id": "agent-run-1", "state": "launched"}
        asyncio.run(ai_inbox.execute_job(self.directory, "approve_plan", "auto", "task:t1", "item-1", launch))
        notification = self.store.load()["notifications"][0]
        ai_inbox.ignore_item(self.directory, notification["id"])
        view = ai_inbox.project_state(self.store.load())
        self.assertEqual(len([item for item in view["items"] if item["kind"] == "execution_notification"]), 1)
        self.assertEqual(view["summary"]["pending_suggestions"], 1)
