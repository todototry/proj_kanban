"""Global AI Inbox: deterministic scan, opt-in background/AI, drafts, plans and safety."""

import asyncio
import copy
import json
import os
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import httpx

import ai_inbox
import ai_settings
import inbox_store
import main
import orca_dispatch as od
import task_enrichment
from llm_client import AiError


class FakeLlm:
    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls = []

    async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
        self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
        if self.error:
            raise self.error
        return copy.deepcopy(self.result)


class RoutingLlm:
    def __init__(self, split_result=None, today_result=None, improve_result=None):
        self.split_result = split_result
        self.today_result = today_result
        self.improve_result = improve_result
        self.calls = []

    async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
        self.calls.append({"system": system_prompt, "user": user_prompt})
        if "AI Inbox assistant" in system_prompt:
            return {"items": [], "ideas": []}
        if "Today Planner" in system_prompt:
            return copy.deepcopy(self.today_result if self.today_result is not None else {"reads": {}, "candidates": [], "decisions": []})
        if "definition_fields" in user_prompt:
            return copy.deepcopy(self.split_result if self.split_result is not None else {
                "status": "ready", "summary": "Two independent parts", "gaps": [], "questions": [],
                "subtasks": [
                    {"title": "Prepare fixture", "description": "First part", "checks": {"pain": "p", "value": "v"}},
                    {"title": "Run comparison", "description": "Second part", "checks": {"scope": "s"}},
                ],
            })
        return copy.deepcopy(self.improve_result if self.improve_result is not None else {
            "summary": "Auto draft", "changes": [], "questions": [],
        })


class FakeRunner:
    def __init__(self, root):
        self.root = str(Path(root).resolve())
        self.checkout = str((Path(root).resolve().parent / "kanban-worktree"))
        self.repo_id = "repo-test"
        self.commands = []
        self.branch = None
        self.ignored = True
        self.branches = set()
        self.path_branches = {}
        self.defaults = [{"id": "opencode2", "name": "OpenCode 2", "default": True}]

    def git(self, path, *args):
        self.commands.append(("git", str(path), *args))
        if args[:2] == ("-c", "core.hooksPath=/dev/null"):
            args = args[2:]
        if args == ("rev-parse", "--show-toplevel"):
            return 0, str(path), ""
        if args[:3] == ("check-ignore", "--quiet", "--"):
            return (0 if self.ignored else 1), "", ""
        if args[:2] == ("rev-parse", "--verify"):
            return 0, "a" * 40, ""
        if args[:2] == ("show-ref", "--verify"):
            ref = args[-1].removeprefix("refs/heads/")
            return (0 if ref in self.branches else 128), "", ""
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
        if args == ("rev-parse", "--show-toplevel"):
            return 0, str(path), ""
        raise AssertionError(args)

    def orca(self, *args):
        self.commands.append(("orca", *args))
        if args[:2] == ("repo", "list"):
            return {"ok": True, "result": {"repos": [{"id": self.repo_id, "path": self.root, "displayName": "Test", "kind": "git"}]}}
        if args[:2] == ("agent", "installed"):
            return {"ok": True, "result": {"agents": self.defaults}}
        if args[:2] == ("worktree", "show"):
            return {"ok": True, "result": {"worktree": {"id": self.repo_id + "::" + self.checkout, "path": self.checkout}}}
        if args[:2] == ("agent", "launch"):
            return {"ok": True, "result": {"launch": {
                "outcome": {"kind": "structured", "handle": "orca_session_id:session-1"},
                "prompt": {"outcome": "journaled"}, "receipt": {"detail": "launched"}}}}
        if args[:2] == ("agent", "list"):
            return {"ok": True, "result": {"agents": [{
                "orcaSessionId": "session-1", "kind": "chat", "agent": "opencode2", "state": "working",
                "worktreeId": self.repo_id + "::" + self.checkout, "title": "Task", "updatedAt": 123}]}}
        raise AssertionError(args)


def iso_days(days_ago=0, hour=9):
    base = datetime.now().astimezone().replace(hour=hour, minute=0, second=0, microsecond=0)
    return (base - timedelta(days=days_ago)).isoformat(timespec="seconds")


def day(days_from_today=0):
    return (date.today() + timedelta(days=days_from_today)).isoformat()


def board(repo_path=None):
    checks_ready = {"class": "decided", "who": "Owner", "scope": "Old scope", "deliverable": "Parser", "criteria": "Tests pass",
                    "pain": "Slow", "value": "Fast", "ship": "Fix", "approach": "Test first"}
    tasks = [
        {"id": "t1", "title": "Ship shadow validation", "status": "in_progress", "priority": 1,
         "description": "Run shadow validation and compare outputs", "deadline": day(-2), "updated_at": iso_days(0),
         "created_at": iso_days(8), "attention_action": "none", "attention_note": "", "checks": dict(checks_ready)},
        {"id": "t2", "title": "Waiting access", "status": "blocked", "priority": 2,
         "description": "Blocked on access", "updated_at": iso_days(5), "created_at": iso_days(10),
         "attention_action": "solve", "attention_note": "Access pending", "checks": {"stuck": "Waiting for access"}},
        {"id": "t3", "title": "Validate child", "status": "defining", "parent_id": "t1", "priority": 0,
         "description": "Child validation", "deadline": day(0), "updated_at": iso_days(0), "created_at": iso_days(2),
         "attention_action": "none", "attention_note": "", "checks": {"pain": "p", "value": "v"}},
        {"id": "t4", "title": "Waiting acceptance", "status": "delivering", "priority": 2,
         "description": "Ready for acceptance", "updated_at": iso_days(4), "created_at": iso_days(9),
         "attention_action": "none", "attention_note": "", "checks": {"verify": "done", "fit": "ok", "next": "none"}},
    ]
    project = {
        "id": "p1", "name": "Migration", "tasks": tasks,
        "milestones": [{"id": "m1", "title": "Release gate", "target_date": day(-1), "status": "open",
                        "criteria": "Checked", "task_ids": ["t1"]}],
        "plate": {"entries": [
            {"id": "e1", "task_id": "t1", "active": True, "bandwidth": 5.0},
            {"id": "e2", "task_id": "t4", "active": True, "bandwidth": 2.0},
        ]},
    }
    if repo_path is not None:
        project["execution"] = {
            "targets": [{"key": "repo_one", "name": "Service", "aliases": ["Migration"], "path": str(repo_path),
                         "environment": "local", "base_branch": None, "run_instructions": "Run tests",
                         "verification": ["Run unit tests"], "productive_branches": []}],
            "default_target": "repo_one", "agent": None, "model": None, "effort": None,
        }
    return {
        "settings": {**main.DEFAULT_SETTINGS, "daily_bandwidth": 6.0},
        "cares": {"text": "ship shadow validation", "updated_at": iso_days(10)},
        "projects": [project],
    }


class InboxBackendTests(unittest.IsolatedAsyncioTestCase):
    async def test_simplified_refresh_routes_to_preparation_only_scan(self):
        from unittest.mock import AsyncMock
        import inbox_automation
        with patch.object(inbox_automation, "scan", AsyncMock()) as scan:
            async with self.client() as client:
                response = await client.post("/api/inbox/refresh", json={"mode": "replace"})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(scan.await_args.kwargs["trigger"], "manual")
                self.assertEqual(scan.await_args.kwargs["mode"], "replace")
                response = await client.post("/api/inbox/refresh", json={"mode": "invalid"})
                self.assertEqual(response.status_code, 400)
                self.assertEqual(scan.await_count, 1)

    async def test_simplified_settings_validates_projects_and_keeps_switches_independent(self):
        async with self.client() as client:
            saved = await client.put("/api/inbox/settings", json={"automation_enabled": True, "interval_enabled": True,
                "auto_execution": {"p1": ["draft"]}, "suggestion_types": ["draft"], "scan_interval_minutes": 1})
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(saved.json()["settings"]["auto_execution"], {"p1": ["draft"]})
            self.assertFalse(saved.json()["settings"]["startup_enabled"])
            self.assertFalse(saved.json()["settings"]["auto_create_insight_tasks"])
            invalid = await client.put("/api/inbox/settings", json={"insights_destination": "fixed", "insights_project": "missing"})
            self.assertEqual(invalid.status_code, 400)
            invalid = await client.put("/api/inbox/settings", json={"project_scope": []})
            self.assertEqual(invalid.status_code, 400)

    async def automatic_legacy_scan(self, use_ai=None):
        """Legacy execution compatibility is tested directly, not via manual refresh."""
        await ai_inbox.run_scan(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE,
                                trigger="auto", use_ai=use_ai, dispatch_dir=main.dispatch_directory(), runner_factory=od.Runner,
                                apply_draft_callback=main.apply_inbox_draft_to_board, create_task_callback=main.create_inbox_idea_task)
        return main.inbox_projection()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH, main.AI_SERVICE
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })
        self.original_service = main.AI_SERVICE
        self.write(board())

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR, ai_settings.CONFIG_PATH, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def write(self, data):
        main.DATA_PATH.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def client(self):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345")

    def use_llm(self, result=None, error=None):
        llm = FakeLlm(result=result, error=error)
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        return llm

    # ----- Deterministic scan / projection -----
    async def test_deterministic_scan_covers_global_sources_and_explains_actions(self):
        result = ai_inbox.deterministic_scan(main.planning_state_readonly())
        items = {item["key"]: item for item in result["items"]}
        self.assertIn("task:t1", items)
        self.assertIn("task:t2", items)
        self.assertIn("task:t3", items)
        self.assertIn("task:t4", items)
        self.assertIn("milestone:p1:m1", items)
        self.assertIn("today:capacity", items)
        self.assertIn("cares:stale", items)
        t1 = items["task:t1"]
        self.assertEqual(t1["action"]["type"], "prepare_plan")  # in Today + high urgency
        self.assertTrue(t1["auto_prepare_eligible"])
        self.assertIn("Matches cares", " ".join(t1["evidence"]))
        self.assertIn("shadow", " ".join(t1["evidence"]).lower())
        self.assertTrue(any(s["code"] == "overdue" for s in t1["source"]["signals"]))
        self.assertEqual(t1["impact"]["scope"], "1 subtask · Today")
        self.assertTrue(t1["why_now"])
        self.assertTrue(t1["next_step"])
        t2 = items["task:t2"]
        self.assertEqual(t2["action"]["type"], "draft")
        self.assertFalse(t2["auto_prepare_eligible"])
        self.assertTrue(any(s["code"] == "blocked_missing_followup" for s in t2["source"]["signals"]))
        t3 = items["task:t3"]
        self.assertEqual(t3["impact"]["parent_id"], "t1")
        self.assertEqual(t3["impact"]["scope"], "Subtask")
        t4 = items["task:t4"]
        self.assertTrue(any(s["code"] == "delivering_wait" for s in t4["source"]["signals"]))
        milestone = items["milestone:p1:m1"]
        self.assertEqual(milestone["action"]["type"], "open_milestone")
        self.assertEqual(milestone["severity"], "urgent")
        capacity = items["today:capacity"]
        self.assertEqual(capacity["severity"], "urgent")
        self.assertIn("1h over", capacity["why_now"])
        cares = items["cares:stale"]
        self.assertEqual(cares["action"]["type"], "open_cares")
        # Scan output is read-only and never touches board bytes or creates backups.
        before = main.DATA_PATH.read_bytes()
        ai_inbox.deterministic_scan(main.planning_state_readonly())
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_refresh_is_local_readonly_default_off_and_audited(self):
        original = main.DATA_PATH.read_bytes()
        async with self.client() as client:
            response = await client.post("/api/inbox/refresh", json={})
            self.assertEqual(response.status_code, 200)
            projection = response.json()
            self.assertEqual(projection["scan"]["status"], "succeeded")
            self.assertEqual(projection["scan"]["ai"]["status"], "skipped")
            self.assertEqual(projection["settings"], inbox_store.DEFAULT_SETTINGS)
            self.assertGreaterEqual(projection["summary"]["open"], 5)
            self.assertTrue(projection["summary"]["open"] >= 1)
            self.assertTrue(any(entry["action"] == "scan_completed" for entry in projection["activity"]))
            loaded = await client.get("/api/inbox")
            self.assertEqual(loaded.status_code, 200)
            self.assertEqual(loaded.json()["items"], projection["items"])
        self.assertEqual(main.DATA_PATH.read_bytes(), original)
        self.assertFalse(main.BACKUP_DIR.exists())
        self.assertTrue((main.inbox_directory() / "state.json").is_file())

    # ----- Background opt-in / cancel -----
    async def test_background_scan_requires_opt_in_and_respects_interval(self):
        now = datetime.now().astimezone()
        first = await ai_inbox.background_tick(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE, now=now)
        self.assertEqual(first, {"ran": False, "reason": "disabled"})
        async with self.client() as client:
            saved = await client.put("/api/inbox/settings", json={"background_scan_enabled": True, "scan_interval_minutes": 5})
            self.assertEqual(saved.status_code, 200)
            self.assertTrue(saved.json()["settings"]["background_scan_enabled"])
            bad = await client.put("/api/inbox/settings", json={"scan_interval_minutes": 0})
            self.assertEqual(bad.status_code, 400)
            bad_bool = await client.put("/api/inbox/settings", json={"auto_prepare_agent": "yes"})
            self.assertEqual(bad_bool.status_code, 400)
        ran = await ai_inbox.background_tick(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE, now=now)
        self.assertTrue(ran["ran"])
        again = await ai_inbox.background_tick(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE, now=now + timedelta(minutes=1))
        self.assertFalse(again["ran"])
        later = await ai_inbox.background_tick(main.inbox_directory(), main.planning_state_readonly, main.AI_SERVICE, now=now + timedelta(minutes=6))
        self.assertTrue(later["ran"])
        state = inbox_store.InboxStore(main.inbox_directory()).load()
        self.assertEqual(len([r for r in state["runs"].values() if r["kind"] == "scan" and r["trigger"] == "background"]), 2)

    async def test_cancel_marks_running_job_cancelled(self):
        directory = main.inbox_directory()
        started = asyncio.Event()

        async def fn(_run):
            started.set()
            await asyncio.sleep(30)

        task = asyncio.create_task(ai_inbox.execute_job(directory, "draft", "manual", "task:x", "item-x", fn))
        await started.wait()
        state = inbox_store.InboxStore(directory).load()
        run_id = next(iter(state["runs"]))
        cancelled = await ai_inbox.cancel_run(directory, run_id)
        self.assertEqual(cancelled["status"], "cancelled")
        with self.assertRaises(asyncio.CancelledError):
            await task
        state = inbox_store.InboxStore(directory).load()
        self.assertEqual(state["runs"][run_id]["status"], "cancelled")
        self.assertTrue(any(entry["action"] == "run_cancelled" and entry["run_id"] == run_id for entry in state["audit"]))

    # ----- AI scan enrichment / failure degradation -----
    async def test_ai_scan_enriches_known_items_and_degrades_on_failure_then_retries(self):
        async with self.client() as client:
            base = (await client.post("/api/inbox/refresh", json={})).json()
            task_item = next(item for item in base["items"] if item["key"] == "task:t1")
            self.use_llm({"items": [
                {"item_id": task_item["id"], "why_now": "AI: overdue shadow validation matches your cares.", "next_step": "Prepare a plan focused on comparing outputs."},
                {"item_id": "item-doesnotexist", "why_now": "ignored", "next_step": "ignored"},
            ]})
            enriched = await client.post("/api/inbox/refresh", json={"use_ai": True})
            self.assertEqual(enriched.status_code, 200)
            projection = enriched.json()
            self.assertEqual(projection["scan"]["ai"]["status"], "succeeded")
            self.assertEqual(projection["scan"]["ai"]["enriched"], 1)
            item = next(entry for entry in projection["items"] if entry["id"] == task_item["id"])
            self.assertEqual(item["why_now_source"], "ai")
            self.assertIn("AI:", item["why_now"])
            self.assertIn("comparing outputs", item["next_step"])
            self.assertTrue(item["ai"]["enriched"])
            self.assertTrue(any(entry["action"] == "scan_completed" for entry in projection["activity"]))

            self.use_llm(error=AiError("proxy_offline", "The local AI proxy is offline.", 502))
            failed = await client.post("/api/inbox/refresh", json={"use_ai": True})
            self.assertEqual(failed.status_code, 502)
            degraded = (await client.get("/api/inbox")).json()
            self.assertEqual(degraded["scan"]["status"], "failed")
            self.assertEqual(degraded["scan"]["ai"]["status"], "failed")
            self.assertTrue(degraded["items"])  # deterministic items remain
            self.assertTrue(any("AI scan unavailable" in warning for warning in degraded["warnings"]))
            # Previous enrichment survives only if its source revision matches; item fields remain readable.
            item_after = next(entry for entry in degraded["items"] if entry["id"] == task_item["id"])
            self.assertEqual(item_after["state"], "open")
            self.assertTrue(any(entry["action"] == "ai_scan_failed" for entry in degraded["activity"]))

            self.use_llm({"items": []})
            retried = await client.post("/api/inbox/refresh", json={"use_ai": True})
            self.assertEqual(retried.status_code, 200)
            self.assertEqual(retried.json()["scan"]["ai"]["status"], "succeeded")

    # ----- Ignore / snooze / restore -----
    async def test_ignore_snooze_expiry_and_restore_persist_with_audit(self):
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            ignored = (await client.post(f"/api/inbox/items/{item['id']}/ignore")).json()
            ignored_item = next(entry for entry in ignored["items"] if entry["id"] == item["id"])
            self.assertEqual(ignored_item["state"], "ignored")
            restored = (await client.post(f"/api/inbox/items/{item['id']}/restore")).json()
            self.assertEqual(next(entry for entry in restored["items"] if entry["id"] == item["id"])["state"], "open")
            snoozed = (await client.post(f"/api/inbox/items/{item['id']}/snooze", json={"hours": 4})).json()
            snoozed_item = next(entry for entry in snoozed["items"] if entry["id"] == item["id"])
            self.assertEqual(snoozed_item["state"], "snoozed")
            self.assertTrue(snoozed_item["snoozed_until"])
            bad = await client.post(f"/api/inbox/items/{item['id']}/snooze", json={"hours": 0})
            self.assertEqual(bad.status_code, 400)
            # Deterministic rescan keeps the user's snooze/ignore state.
            rescanned = (await client.post("/api/inbox/refresh", json={"use_ai": False})).json()
            self.assertEqual(next(entry for entry in rescanned["items"] if entry["id"] == item["id"])["state"], "snoozed")
        state = inbox_store.InboxStore(main.inbox_directory()).load()
        actions = {entry["action"] for entry in state["audit"]}
        self.assertTrue({"item_ignored", "item_restored", "item_snoozed"} <= actions)
        # Expired snoozes become open without a new write.
        future = datetime.now().astimezone() + timedelta(hours=5)
        projected = ai_inbox.project_state(state, now=future)
        self.assertEqual(next(entry for entry in projected["items"] if entry["id"] == item["id"])["state"], "open")

    # ----- Draft review / explicit apply / conflicts / history -----
    async def test_draft_generation_review_then_explicit_apply_logs_history(self):
        change_result = {
            "summary": "Clarify scope and title",
            "changes": [
                {"field": "title", "after": "Ship shadow validation comparison", "reason": "Specific", "kind": "wording"},
                {"field": "checks.scope", "after": "Only shadow comparison in staging", "reason": "Clear boundary", "kind": "evidence"},
            ],
            "questions": ["Which environment is in scope?"],
        }
        self.use_llm(change_result)
        original_tasks = copy.deepcopy(main.read_state()["projects"][0]["tasks"])
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            # t2 is blocked; use task t1 which has matching default target fields for title/scope.
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
            # Make the item open for draft generation even though it is auto-prepare eligible.
            drafted = await client.post(f"/api/inbox/items/{item['id']}/draft")
            self.assertEqual(drafted.status_code, 200)
            drafted_item = next(entry for entry in drafted.json()["items"] if entry["id"] == item["id"])
            draft = drafted_item["result"]["draft"]
            self.assertEqual(draft["state"], "pending")
            self.assertEqual(len(draft["changes"]), 2)
            self.assertEqual(draft["summary"], "Clarify scope and title")
            self.assertEqual(main.read_state()["projects"][0]["tasks"], original_tasks)
            self.assertTrue(any(entry["action"] == "draft_generated" for entry in drafted.json()["activity"]))
            # Apply goes through the normal store mutation path and returns complete board state.
            applied = await client.post(f"/api/inbox/items/{item['id']}/apply-draft", json={})
            self.assertEqual(applied.status_code, 200)
            state = applied.json()
            task = next(entry for entry in state["projects"][0]["tasks"] if entry["id"] == "t1")
            self.assertEqual(task["title"], "Ship shadow validation comparison")
            self.assertEqual(task["checks"]["scope"], "Only shadow comparison in staging")
            self.assertEqual(task["status"], "in_progress")  # workflow is never changed
            self.assertEqual(task["checks"]["deliverable"], "Parser")
            events = (await client.get("/api/history", params={"entity_type": "task", "entity_id": "t1"})).json()["events"]
            def metadata_of(event):
                metadata = event.get("metadata", {})
                return metadata.get("source") and metadata or metadata.get("legacy_row", {})
            applied_events = [event for event in events if metadata_of(event).get("source") == "ai_inbox"]
            self.assertGreaterEqual(len(applied_events), 2)
            self.assertTrue(all(metadata_of(event)["human_action"] == "apply_inbox_draft" for event in applied_events))
            after = (await client.get("/api/inbox")).json()
            item_after = next(entry for entry in after["items"] if entry["id"] == item["id"])
            self.assertEqual(item_after["state"], "done")
            self.assertEqual(item_after["result"]["draft"]["state"], "applied")
            self.assertTrue(any(entry["action"] == "draft_applied" for entry in after["activity"]))

    async def test_stale_draft_conflicts_without_overwriting_and_failed_draft_can_retry(self):
        self.use_llm({
            "summary": "Fill wait", "changes": [
                {"field": "checks.wait", "after": "Need access from platform", "reason": "Missing dependency", "kind": "proposal"},
            ], "questions": [],
        })
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            drafted = await client.post(f"/api/inbox/items/{item['id']}/draft")
            self.assertEqual(drafted.status_code, 200)
            # External edit after generation.
            changed = await client.patch("/api/tasks/t2", json={"checks": {"wait": "Already filled elsewhere"}})
            self.assertEqual(changed.status_code, 200)
            before = copy.deepcopy(main.read_state())
            conflict = await client.post(f"/api/inbox/items/{item['id']}/apply-draft", json={})
            self.assertEqual(conflict.status_code, 409)
            self.assertEqual(conflict.json()["detail"]["code"], "stale_draft")
            self.assertEqual(main.read_state()["projects"][0]["tasks"], before["projects"][0]["tasks"])
            after = (await client.get("/api/inbox")).json()
            item_after = next(entry for entry in after["items"] if entry["id"] == item["id"])
            self.assertEqual(item_after["result"]["draft"]["state"], "stale")
            self.assertTrue(any(entry["action"] == "draft_apply_failed" for entry in after["activity"]))

            # Draft generation failure is recorded with retryable state, then a retry succeeds.
            self.use_llm(error=AiError("proxy_offline", "Proxy offline.", 502))
            failed = await client.post(f"/api/inbox/items/{item['id']}/draft")
            self.assertEqual(failed.status_code, 502)
            failed_projection = (await client.get("/api/inbox")).json()
            failed_item = next(entry for entry in failed_projection["items"] if entry["id"] == item["id"])
            self.assertEqual(failed_item["run"]["status"], "failed")
            self.assertIn("Proxy offline", failed_item["run"]["error"]["message"])
            self.use_llm({"summary": "Fresh draft", "changes": [], "questions": []})
            retried = await client.post(f"/api/inbox/items/{item['id']}/draft")
            self.assertEqual(retried.status_code, 200)
            retried_item = next(entry for entry in retried.json()["items"] if entry["id"] == item["id"])
            self.assertEqual(retried_item["result"]["draft"]["state"], "pending")
            self.assertEqual(retried_item["result"]["draft"]["summary"], "Fresh draft")

    # ----- Prepared Agent plan / explicit approval / auto-prepare opt-in -----
    async def test_prepare_plan_requires_explicit_approval_and_never_launches_automatically(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(board(repo_path=repo))
        runner = FakeRunner(repo)
        with patch.object(od, "Runner", return_value=runner):
            async with self.client() as client:
                projection = (await client.post("/api/inbox/refresh", json={})).json()
                item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
                self.assertEqual(item["action"]["type"], "prepare_plan")
                self.assertTrue(item["action"]["eligible"])
                prepared = await client.post(f"/api/inbox/items/{item['id']}/prepare-plan")
                self.assertEqual(prepared.status_code, 200)
                prepared_item = next(entry for entry in prepared.json()["items"] if entry["id"] == item["id"])
                plan = prepared_item["result"]["plan"]
                self.assertEqual(plan["state"], "prepared")
                self.assertIn("kanban.result.v2", plan["detail"]["prompt"])
                self.assertEqual(plan["stale"], False)
                # Preparing writes only a frozen plan, no run and no worktree.
                self.assertEqual(od.list_run_records(main.dispatch_directory()), [])
                self.assertFalse(Path(runner.checkout).exists())
                self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["status"], "in_progress")
                # Duplicate prepare returns the existing prepared plan.
                again = await client.post(f"/api/inbox/items/{item['id']}/prepare-plan")
                self.assertEqual(again.status_code, 200)
                again_item = next(entry for entry in again.json()["items"] if entry["id"] == item["id"])
                self.assertEqual(again_item["result"]["plan"]["plan_id"], plan["plan_id"])
                # Approval needs explicit confirm and exact hashes.
                payload = {"plan_id": plan["plan_id"], "prompt_hash": plan["prompt_hash"], "input_hash": plan["input_hash"]}
                self.assertEqual((await client.post(f"/api/inbox/items/{item['id']}/approve-plan", json={**payload, "confirm": False})).status_code, 400)
                self.assertEqual((await client.post(f"/api/inbox/items/{item['id']}/approve-plan", json={**payload, "confirm": True, "prompt_hash": "wrong"})).status_code, 400)
                self.assertEqual(od.list_run_records(main.dispatch_directory()), [])
                approved = await client.post(f"/api/inbox/items/{item['id']}/approve-plan", json={**payload, "confirm": True})
                self.assertEqual(approved.status_code, 200)
                result = approved.json()
                self.assertEqual(result["run"]["state"], "launched")
                launched_item = next(entry for entry in result["inbox"]["items"] if entry["id"] == item["id"])
                self.assertEqual(launched_item["state"], "done")
                self.assertEqual(launched_item["result"]["plan"]["state"], "launched")
                self.assertEqual(launched_item["result"]["plan"]["run_id"], result["run"]["id"])
                self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["status"], "in_progress")
                self.assertTrue(any(entry["action"] == "plan_approved" for entry in result["inbox"]["activity"]))
                # A second approval cannot launch the same plan again.
                duplicate = await client.post(f"/api/inbox/items/{item['id']}/approve-plan", json={**payload, "confirm": True})
                self.assertGreaterEqual(duplicate.status_code, 400)

    async def test_auto_prepare_is_opt_in_capped_and_never_launches(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(board(repo_path=repo))
        runner = FakeRunner(repo)
        with patch.object(od, "Runner", return_value=runner):
            async with self.client() as client:
                settings = await client.put("/api/inbox/settings", json={"auto_prepare_agent": True})
                self.assertEqual(settings.status_code, 200)
                projection = (await client.post("/api/inbox/refresh", json={})).json()
                prepared = [item for item in projection["items"] if ((item.get("result") or {}).get("plan") or {}).get("state") == "prepared"]
                self.assertGreaterEqual(len(prepared), 1)
                self.assertLessEqual(len(prepared), ai_inbox.AUTO_PREPARE_LIMIT)
                self.assertEqual(od.list_run_records(main.dispatch_directory()), [])  # no launch
                self.assertFalse(Path(runner.checkout).exists())
                self.assertTrue(any(entry["action"] == "plan_prepared" and entry["trigger"] == "auto" for entry in projection["activity"]))
                # The same source revision is not auto-prepared repeatedly.
                second = (await client.post("/api/inbox/refresh", json={})).json()
                auto_runs = [entry for entry in second["activity"] if entry["action"] == "plan_prepared" and entry["trigger"] == "auto"]
                self.assertEqual(len(auto_runs), len([entry for entry in projection["activity"] if entry["action"] == "plan_prepared" and entry["trigger"] == "auto"]))

    async def test_draft_apply_records_split_history_and_uses_locked_board_save(self):
        self.write(board())
        async with self.client() as client:
            migrated = await client.post("/api/history/migrate")
            self.assertEqual(migrated.status_code, 200)
            self.assertTrue((main.DATA_PATH.with_name("history.json")).is_file())
            self.use_llm({
                "summary": "Fill wait", "changes": [
                    {"field": "checks.wait", "after": "Need access from platform", "reason": "Missing dependency", "kind": "proposal"},
                ], "questions": [],
            })
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            drafted = await client.post(f"/api/inbox/items/{item['id']}/draft")
            self.assertEqual(drafted.status_code, 200)
            applied = await client.post(f"/api/inbox/items/{item['id']}/apply-draft", json={})
            self.assertEqual(applied.status_code, 200)
            state = applied.json()
            self.assertIn("history_ref", state)
            task = next(entry for entry in state["projects"][0]["tasks"] if entry["id"] == "t2")
            self.assertEqual(task["checks"]["wait"], "Need access from platform")
            events = (await client.get("/api/history", params={"entity_type": "task", "entity_id": "t2"})).json()["events"]
            applied_events = [event for event in events if event.get("metadata", {}).get("source") == "ai_inbox"]
            self.assertEqual(len(applied_events), 1)
            self.assertEqual(applied_events[0]["metadata"]["human_action"], "apply_inbox_draft")
            self.assertEqual(applied_events[0]["payload"]["field"], "wait")
            self.assertEqual(applied_events[0]["payload"]["after"], "Need access from platform")

    async def test_maturity_detects_ready_and_large_split_tasks(self):
        data = board()
        data["projects"][0]["tasks"].append({
            "id": "t5", "title": "Large migration work", "status": "defining", "priority": 2,
            "description": "Detailed migration description. " * 25, "estimate_hours": 10,
            "updated_at": iso_days(0), "created_at": iso_days(3), "attention_action": "none", "attention_note": "",
            "checks": {"class": "decided", "who": "Owner", "scope": "Scope", "deliverable": "Deliverable",
                       "criteria": "First line\nSecond line\nThird line\nFourth line",
                       "pain": "Pain", "value": "Value"},
        })
        self.write(data)
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            t1 = next(item for item in projection["items"] if item["key"] == "task:t1")
            self.assertEqual(t1["maturity"]["level"], "ready_to_start")
            self.assertTrue(t1["ready"])
            self.assertGreaterEqual(projection["summary"]["ready"], 1)
            t5 = next(item for item in projection["items"] if item["key"] == "task:t5")
            self.assertEqual(t5["maturity"]["level"], "needs_split")
            self.assertTrue(t5["split_eligible"])
            self.assertIn("Split suggested", t5["why_now"])
            self.assertIn("split_plan", {action["type"] for action in t5["actions"]})
            self.assertEqual(t5["action"]["type"], "split_plan")

    async def test_subtask_split_proposal_requires_confirmation_and_stale_guard(self):
        data = board()
        data["projects"][0]["tasks"].append({
            "id": "t5", "title": "Large migration work", "status": "in_progress", "priority": 2,
            "description": "Detailed migration description. " * 25, "estimate_hours": 10,
            "updated_at": iso_days(0), "created_at": iso_days(3), "attention_action": "none", "attention_note": "",
            "checks": {"class": "decided", "who": "Owner", "scope": "Scope", "deliverable": "Deliverable",
                       "criteria": "First line\nSecond line\nThird line\nFourth line",
                       "pain": "Pain", "value": "Value", "ship": "x", "approach": "y"},
        })
        self.write(data)
        self.use_llm({
            "status": "ready", "summary": "Two independent parts", "gaps": [], "questions": [],
            "subtasks": [
                {"title": "Prepare fixture", "description": "First part", "checks": {"pain": "p", "value": "v"}},
                {"title": "Run comparison", "description": "Second part", "checks": {"scope": "s"}},
            ],
        })
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t5")
            prepared = await client.post(f"/api/inbox/items/{item['id']}/prepare-split")
            self.assertEqual(prepared.status_code, 200)
            prepared_item = next(entry for entry in prepared.json()["items"] if entry["id"] == item["id"])
            split = prepared_item["result"]["split"]
            self.assertEqual(split["state"], "pending")
            self.assertEqual(split["status"], "ready")
            self.assertEqual(len(split["subtasks"]), 2)
            # Confirmation is required before any board write.
            missing_confirm = await client.post(f"/api/inbox/items/{item['id']}/apply-split", json={"confirm": False})
            self.assertEqual(missing_confirm.status_code, 400)
            before_ids = {task["id"] for task in main.read_state()["projects"][0]["tasks"]}
            applied = await client.post(f"/api/inbox/items/{item['id']}/apply-split", json={"confirm": True})
            self.assertEqual(applied.status_code, 200)
            state = applied.json()
            children = [task for task in state["projects"][0]["tasks"] if task.get("parent_id") == "t5"]
            self.assertEqual([child["title"] for child in children], ["Prepare fixture", "Run comparison"])
            self.assertEqual(children[0]["status"], "in_progress")
            self.assertTrue(before_ids.issubset({task["id"] for task in state["projects"][0]["tasks"]}))
            after = (await client.get("/api/inbox")).json()
            item_after = next(entry for entry in after["items"] if entry["id"] == item["id"])
            self.assertEqual(item_after["state"], "done")
            self.assertEqual(item_after["result"]["split"]["state"], "created")
            self.assertTrue(any(entry["action"] == "split_created" for entry in after["activity"]))
            # A stale split is rejected without creating anything else.
            self.use_llm({
                "status": "ready", "summary": "Another split", "gaps": [], "questions": [],
                "subtasks": [{"title": "Third part", "description": "Third", "checks": {"scope": "s"}}],
            })
            await client.post(f"/api/inbox/items/{item['id']}/restore")
            regenerated = await client.post(f"/api/inbox/items/{item['id']}/prepare-split")
            self.assertEqual(regenerated.status_code, 200)
            await client.patch("/api/tasks/t5", json={"description": "Changed after split preparation"})
            stale_apply = await client.post(f"/api/inbox/items/{item['id']}/apply-split", json={"confirm": True})
            self.assertEqual(stale_apply.status_code, 409)
            self.assertEqual(stale_apply.json()["detail"]["code"], "stale_split")
            final_state = await client.get("/api/state")
            children_after = [task for task in final_state.json()["projects"][0]["tasks"] if task.get("parent_id") == "t5"]
            self.assertEqual(len(children_after), 2)

    async def test_ai_scan_captures_grounded_ideas_and_explicit_create_task(self):
        async with self.client() as client:
            base = (await client.post("/api/inbox/refresh", json={})).json()
            task_item = next(item for item in base["items"] if item["key"] == "task:t1")
            self.use_llm({
                "items": [{"item_id": task_item["id"], "why_now": "Focus", "next_step": "Prepare"}],
                "ideas": [
                    {"title": "Capture shadow benchmark idea", "description": "Compare outputs before rollout.",
                     "project_id": "p1", "evidence": "Ship shadow validation"},
                    {"title": "Ungrounded idea", "description": "Should be dropped.",
                     "project_id": "p1", "evidence": "not present anywhere"},
                    {"title": "Wrong project", "description": "Should be dropped.",
                     "project_id": "missing", "evidence": "Ship shadow validation"},
                ],
            })
            projection = (await client.post("/api/inbox/refresh", json={"use_ai": True})).json()
            ideas = [item for item in projection["items"] if item["kind"] == "idea"]
            self.assertEqual(len(ideas), 1)
            idea = ideas[0]
            self.assertEqual(idea["title"], "Capture shadow benchmark idea")
            self.assertEqual(idea["action"]["type"], "create_task")
            self.assertEqual(idea["action"]["tier"], "board_write")
            self.assertTrue(idea["action"]["requires_approval"])
            # Confirmation is required; then creation uses the normal board transaction.
            refused = await client.post(f"/api/inbox/items/{idea['id']}/create-task", json={"confirm": False})
            self.assertEqual(refused.status_code, 400)
            before_titles = [task["title"] for task in main.read_state()["projects"][0]["tasks"]]
            created = await client.post(f"/api/inbox/items/{idea['id']}/create-task", json={"confirm": True})
            self.assertEqual(created.status_code, 200)
            created_state = created.json()
            titles = [task["title"] for task in created_state["projects"][0]["tasks"]]
            self.assertIn("Capture shadow benchmark idea", titles)
            new_task = next(task for task in created_state["projects"][0]["tasks"] if task["title"] == "Capture shadow benchmark idea")
            self.assertEqual(new_task["status"], "backlog")
            self.assertEqual(new_task["description"], "Compare outputs before rollout.")
            self.assertEqual(len(titles), len(before_titles) + 1)
            after = (await client.get("/api/inbox")).json()
            idea_after = next(item for item in after["items"] if item["id"] == idea["id"])
            self.assertEqual(idea_after["state"], "done")
            self.assertEqual(idea_after["result"]["created_task"]["task_id"], new_task["id"])
            self.assertTrue(any(entry["action"] == "idea_task_created" for entry in after["activity"]))

    async def test_run_history_scan_surfaces_pending_results_and_failed_runs(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(board(repo_path=repo))
        runner = FakeRunner(repo)
        with patch.object(od, "Runner", return_value=runner):
            async with self.client() as client:
                projection = (await client.post("/api/inbox/refresh", json={})).json()
                item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
                prepared = await client.post(f"/api/inbox/items/{item['id']}/prepare-plan")
                plan = next(entry for entry in prepared.json()["items"] if entry["id"] == item["id"])["result"]["plan"]
                approved = await client.post(
                    f"/api/inbox/items/{item['id']}/approve-plan",
                    json={"plan_id": plan["plan_id"], "prompt_hash": plan["prompt_hash"], "input_hash": plan["input_hash"], "confirm": True},
                )
                self.assertEqual(approved.status_code, 200)
                run_id = approved.json()["run"]["id"]
                # Simulate a finished run with an adoptable result not yet reviewed.
                run = od.get_run_record(main.dispatch_directory(), run_id)
                result_payload = {
                    "schema": "kanban.result.v2", "summary": "Implemented shadow comparison",
                    "field_proposals": [{"field": "description", "content": "Updated description", "reason": "Record result", "evidence": ["a.py"]}],
                    "artifacts": [], "evidence": ["a.py"], "open_questions": ["Should benchmark run nightly?"],
                }
                run["final_state"] = "done"
                run["final_message"] = "Done.\n```json\n" + json.dumps(result_payload) + "\n```"
                od.save_run_record(main.dispatch_directory(), run)
                board_bytes = main.DATA_PATH.read_bytes()
                refreshed = (await client.get("/api/inbox")).json()
                self.assertEqual(main.DATA_PATH.read_bytes(), board_bytes)
                run_item = next(entry for entry in refreshed["items"] if entry["key"] == f"run:{run_id}")
                self.assertEqual(run_item["kind"], "run_review")
                self.assertEqual(run_item["action"]["type"], "open_run_review")
                self.assertEqual(run_item["action"]["tier"], "read_only")
                self.assertIn("field proposal", " ".join(run_item["evidence"]))
                self.assertIn("Should benchmark run nightly", " ".join(run_item["evidence"]))
                # Reviewing completes the new follow-up, not the already-handled launch item.
                ai_inbox.mark_run_handled(main.inbox_directory(), run_id, "Dismissed result from Result review")
                run["decision"] = {"status": "dismissed"}
                od.save_run_record(main.dispatch_directory(), run)
                after_review = (await client.get("/api/inbox")).json()
                done = next(entry for entry in after_review["items"] if entry["key"] == f"run:{run_id}")
                self.assertEqual(done["state"], "done")
                self.assertEqual(done["completion_note"], "Dismissed result from Result review")
                self.assertEqual(len([entry for entry in after_review["items"] if entry["key"] == f"run:{run_id}"]), 1)
                # Failed runs also surface for reconciliation/review.
                run["final_state"] = "failed"
                run["error"] = "Agent crashed"
                run["decision"] = {"status": "dismissed"}
                od.save_run_record(main.dispatch_directory(), run)
                failed_list = (await client.post("/api/inbox/refresh", json={})).json()
                failed_item = next(entry for entry in failed_list["items"] if entry["key"] == f"run:{run_id}")
                self.assertIn("failed", failed_item["title"].lower())
                self.assertIn("Agent crashed", " ".join(failed_item["evidence"]))

    async def test_explicit_preparation_calls_ai_with_defaults_off_and_preserves_board(self):
        self.write(board())
        before = main.DATA_PATH.read_bytes()
        llm = RoutingLlm(improve_result={"summary": "Prepared by AI", "changes": [
            {"field": "checks.wait", "after": "Need platform access", "kind": "wording", "reason": "Missing"}
        ], "questions": []})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            response = await client.post("/api/inbox/refresh", json={"prepare_artifacts": True})
            self.assertEqual(response.status_code, 200, response.text)
            projection = response.json()
            self.assertTrue(projection["scan"]["ai"]["requested"])
            self.assertTrue(any((item.get("result") or {}).get("draft") for item in projection["items"]))
            self.assertIsNotNone(projection["today_plan"])
            self.assertGreaterEqual(len(llm.calls), 3)
            self.assertEqual(projection["settings"], inbox_store.DEFAULT_SETTINGS)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
            self.assertFalse(main.BACKUP_DIR.exists())
            self.assertEqual(od.list_run_records(main.dispatch_directory()), [])

    async def test_explicit_preparation_never_uses_saved_auto_write_or_launch_settings(self):
        self.write(board())
        directory = main.inbox_directory()
        ai_inbox.update_settings(directory, {"auto_apply_safe_drafts": True,
            "auto_launch_ready_today": True, "auto_create_insight_tasks": True})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=RoutingLlm())
        with patch.object(ai_inbox, "auto_apply_safe_drafts", side_effect=AssertionError("Unexpected board write")) as apply_mock, \
             patch.object(ai_inbox, "auto_launch_ready_today", side_effect=AssertionError("Unexpected launch")) as launch_mock, \
             patch.object(ai_inbox, "auto_create_insight_tasks", side_effect=AssertionError("Unexpected task creation")) as create_mock:
            async with self.client() as client:
                response = await client.post("/api/inbox/refresh", json={"prepare_artifacts": True})
                self.assertEqual(response.status_code, 200, response.text)
            apply_mock.assert_not_called()
            launch_mock.assert_not_called()
            create_mock.assert_not_called()

    async def test_opt_in_auto_draft_split_and_today_plan_precompute_without_launch(self):
        data = board()
        data["projects"][0]["tasks"].append({
            "id": "t5", "title": "Large migration work", "status": "defining", "priority": 2,
            "description": "Detailed migration description. " * 25, "estimate_hours": 10,
            "updated_at": iso_days(0), "created_at": iso_days(3), "attention_action": "none", "attention_note": "",
            "checks": {"class": "decided", "who": "Owner", "scope": "Scope", "deliverable": "Deliverable",
                       "criteria": "First line\nSecond line\nThird line\nFourth line",
                       "pain": "Pain", "value": "Value"},
        })
        self.write(data)
        llm = RoutingLlm(
            split_result={
                "status": "ready", "summary": "Split ready", "gaps": [], "questions": [],
                "subtasks": [{"title": "Part A", "description": "A", "checks": {"pain": "p", "value": "v"}}],
            },
            today_result={"reads": {}, "candidates": [], "decisions": []},
            improve_result={"summary": "Auto draft", "changes": [{"field": "checks.wait", "after": "Need platform access", "reason": "Missing", "kind": "wording"}], "questions": []},
        )
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            settings = await client.put("/api/inbox/settings", json={
                "ai_scan_enabled": True, "auto_draft_tasks": True,
                "auto_prepare_splits": True, "auto_prepare_today_plan": True,
            })
            self.assertEqual(settings.status_code, 200)
            projection = (await client.post("/api/inbox/refresh", json={"use_ai": True})).json()
            drafts = [item for item in projection["items"] if ((item.get("result") or {}).get("draft") or {}).get("state") == "pending"]
            splits = [item for item in projection["items"] if ((item.get("result") or {}).get("split") or {}).get("state") == "pending"]
            self.assertGreaterEqual(len(drafts), 1)
            self.assertEqual(len(splits), 1)
            self.assertEqual(splits[0]["key"], "task:t5")
            self.assertIsNotNone(projection["today_plan"])
            self.assertEqual(projection["today_plan"]["result"]["schema_version"], 2)
            today_item = next(item for item in projection["items"] if item["key"] == "today:ai_plan")
            self.assertEqual(today_item["action"]["type"], "open_today_plan")
            self.assertTrue(today_item["ready"])
            actions = {(entry["action"], entry["trigger"]) for entry in projection["activity"]}
            self.assertIn(("draft_generated", "auto"), actions)
            self.assertIn(("split_prepared", "auto"), actions)
            self.assertIn(("today_plan_prepared", "auto"), actions)
            # No board writes and no Agent launch occurred.
            self.assertNotIn("Part A", [task["title"] for task in main.read_state()["projects"][0]["tasks"]])
            self.assertEqual(od.list_run_records(main.dispatch_directory()), [])
            # Board mutation marks the cached Today plan stale on the next scan.
            await client.patch("/api/tasks/t5", json={"description": "Changed board after plan"})
            rescanned = (await client.post("/api/inbox/refresh", json={"use_ai": False})).json()
            self.assertTrue(rescanned["today_plan"]["stale"])
            stale_item = next(item for item in rescanned["items"] if item["key"] == "today:ai_plan")
            self.assertEqual(stale_item["action"]["type"], "open_today_planner")

    async def test_run_insights_become_tasks_in_dedicated_project_manually_or_automatically(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(board(repo_path=repo))
        runner = FakeRunner(repo)
        with patch.object(od, "Runner", return_value=runner):
            async with self.client() as client:
                projection = (await client.post("/api/inbox/refresh", json={})).json()
                item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
                prepared = await client.post(f"/api/inbox/items/{item['id']}/prepare-plan")
                plan = next(entry for entry in prepared.json()["items"] if entry["id"] == item["id"])["result"]["plan"]
                approved = await client.post(
                    f"/api/inbox/items/{item['id']}/approve-plan",
                    json={"plan_id": plan["plan_id"], "prompt_hash": plan["prompt_hash"], "input_hash": plan["input_hash"], "confirm": True},
                )
                run_id = approved.json()["run"]["id"]
                run = od.get_run_record(main.dispatch_directory(), run_id)
                run["final_state"] = "done"
                run["final_message"] = "Done.\n```json\n" + json.dumps({
                    "schema": "kanban.result.v2", "summary": "Shadow comparison ran",
                    "field_proposals": [{"field": "description", "content": "Recorded result", "reason": "Update", "evidence": ["a.py"]}],
                    "artifacts": [], "evidence": ["a.py"],
                    "open_questions": ["Should benchmark run nightly?"],
                }) + "\n```"
                od.save_run_record(main.dispatch_directory(), run)
                refreshed = (await client.post("/api/inbox/refresh", json={})).json()
                insight = next(entry for entry in refreshed["items"] if entry["kind"] == "idea" and entry.get("source_kind") == "run_insight")
                self.assertEqual(insight["title"], "Should benchmark run nightly?")
                self.assertEqual(insight["project_name"], "AI Inbox")
                self.assertEqual(insight["source_run_id"], run_id)
                self.assertEqual(insight["action"]["type"], "create_task")
                created = await client.post(f"/api/inbox/items/{insight['id']}/create-task", json={"confirm": True})
                self.assertEqual(created.status_code, 200)
                state = created.json()
                project = next(entry for entry in state["projects"] if entry["name"] == "AI Inbox")
                self.assertEqual(len(project["tasks"]), 1)
                self.assertEqual(project["tasks"][0]["title"], "Should benchmark run nightly?")
                self.assertEqual(project["tasks"][0]["status"], "backlog")

                # Automatic creation uses a configurable dedicated project.
                settings = await client.put("/api/inbox/settings", json={
                    "auto_create_insight_tasks": True, "insight_project_name": "Agent Insights",
                })
                self.assertEqual(settings.status_code, 200)
                await client.post(f"/api/inbox/items/{insight['id']}/restore")
                run2 = copy.deepcopy(run)
                run2["id"] = "run-second-insight"
                run2["task_id"] = "t1"
                run2["plan_id"] = plan["plan_id"]
                run2["final_message"] = "Done.\n```json\n" + json.dumps({
                    "schema": "kanban.result.v2", "summary": "Follow-up",
                    "field_proposals": [{"field": "description", "content": "Follow-up note", "reason": "Update", "evidence": []}],
                    "artifacts": [], "evidence": [],
                    "open_questions": ["Add regression dataset note?"],
                }) + "\n```"
                od.save_run_record(main.dispatch_directory(), run2)
                auto_created = await self.automatic_legacy_scan()
                agent_project = next((entry for entry in main.read_state()["projects"] if entry["name"] == "Agent Insights"), None)
                self.assertIsNotNone(agent_project)
                self.assertIn("Add regression dataset note?", [task["title"] for task in agent_project["tasks"]])
                auto_item = next(entry for entry in auto_created["items"] if entry["kind"] == "idea" and entry["title"] == "Add regression dataset note?")
                self.assertEqual(auto_item["state"], "done")
                self.assertTrue(any(entry["action"] == "idea_task_created" and entry["trigger"] == "auto" for entry in auto_created["activity"]))
                # Same idea is not recreated on another scan.
                count_before = len(main.read_state()["projects"][0]["tasks"]) + len(agent_project["tasks"])
                await client.post("/api/inbox/refresh", json={})
                agent_after = next(entry for entry in main.read_state()["projects"] if entry["name"] == "Agent Insights")
                self.assertEqual(len(agent_after["tasks"]), len(agent_project["tasks"]))
                self.assertEqual(count_before, len(main.read_state()["projects"][0]["tasks"]) + len(agent_after["tasks"]))

    async def test_auto_launch_ready_today_task_prepares_and_launches_once(self):
        repo = self.root / "repo"
        repo.mkdir()
        self.write(board(repo_path=repo))
        runner = FakeRunner(repo)
        with patch.object(od, "Runner", return_value=runner):
            async with self.client() as client:
                settings = await client.put("/api/inbox/settings", json={"auto_launch_ready_today": True})
                self.assertEqual(settings.status_code, 200)
                projection = await self.automatic_legacy_scan(use_ai=False)
                runs = od.list_run_records(main.dispatch_directory())
                self.assertEqual(len(runs), 1)
                self.assertEqual(runs[0]["state"], "launched")
                self.assertEqual(runs[0]["task_id"], "t1")
                item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
                self.assertEqual(item["result"]["plan"]["state"], "launched")
                self.assertEqual(item["result"]["plan"]["run_id"], runs[0]["id"])
                actions = {(entry["action"], entry["trigger"]) for entry in projection["activity"]}
                self.assertIn(("plan_prepared", "auto"), actions)
                self.assertIn(("plan_approved", "auto"), actions)
                self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["status"], "in_progress")
                # Second scan does not launch a duplicate run for the same revision/plan.
                await client.post("/api/inbox/refresh", json={"use_ai": False})
                self.assertEqual(len(od.list_run_records(main.dispatch_directory())), 1)

    async def test_auto_apply_safe_draft_edits_only_non_proposal_today_changes(self):
        llm = RoutingLlm(improve_result={
            "summary": "Tighten wording",
            "changes": [
                {"field": "checks.scope", "after": "Only shadow comparison", "reason": "Closer wording", "kind": "wording"},
                {"field": "checks.criteria", "after": "New acceptance requirement", "reason": "Proposal", "kind": "proposal"},
            ],
            "questions": [],
        })
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with self.client() as client:
            settings = await client.put("/api/inbox/settings", json={
                "ai_scan_enabled": True, "auto_draft_tasks": True, "auto_apply_safe_drafts": True,
            })
            self.assertEqual(settings.status_code, 200)
            projection = await self.automatic_legacy_scan(use_ai=True)
            task = next(entry for entry in main.read_state()["projects"][0]["tasks"] if entry["id"] == "t1")
            self.assertEqual(task["checks"]["scope"], "Only shadow comparison")
            self.assertEqual(task["checks"]["criteria"], "Tests pass")
            self.assertEqual(task["status"], "in_progress")
            actions = {(entry["action"], entry["trigger"]) for entry in projection["activity"]}
            self.assertIn(("draft_generated", "auto"), actions)
            self.assertIn(("draft_applied", "auto"), actions)
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t1")
            self.assertEqual(item["state"], "open")
            self.assertEqual(item["result"]["draft"]["state"], "pending")
            self.assertEqual([change["field"] for change in item["result"]["draft"]["changes"]], ["checks.criteria"])
            notice = next(entry for entry in projection["items"] if entry["kind"] == "execution_notification" and entry["task_id"] == "t1")
            self.assertEqual(notice["action"]["label"], "View task")
            self.assertEqual(notice["focus"]["fields"], ["checks.scope"])
            events = (await client.get("/api/history", params={"entity_type": "task", "entity_id": "t1"})).json()["events"]
            metadata = [event.get("metadata", {}).get("legacy_row", event.get("metadata", {})) for event in events]
            self.assertTrue(any(entry.get("source") == "ai_inbox" and entry.get("human_action") == "apply_inbox_draft" for entry in metadata))

    async def test_complete_endpoint_moves_handled_item_to_done_and_removes_from_open(self):
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            open_before = projection["summary"]["open"]
            completed = await client.post(f"/api/inbox/items/{item['id']}/complete", json={"kind": "draft", "detail": "Applied from AI improve"})
            self.assertEqual(completed.status_code, 200)
            after = completed.json()
            handled = next(entry for entry in after["items"] if entry["id"] == item["id"])
            self.assertEqual(handled["state"], "done")
            self.assertEqual(after["summary"]["open"], open_before - 1)
            self.assertTrue(any(entry["id"] == item["id"] for entry in after["items"] if entry["state"] == "done"))
            self.assertTrue(any(entry["action"] == "draft_applied" and "Applied from AI improve" in entry["detail"] for entry in after["activity"]))
            # Completing again is idempotent and does not append duplicate audit rows.
            again = await client.post(f"/api/inbox/items/{item['id']}/complete", json={"kind": "draft"})
            self.assertEqual(again.status_code, 200)
            activity = (await client.get("/api/inbox")).json()["activity"]
            self.assertEqual(len([entry for entry in activity if entry["action"] == "draft_applied" and entry["detail"] == "Applied from AI improve"]), 1)

    async def test_settings_validate_insight_project_name(self):
        async with self.client() as client:
            ok = await client.put("/api/inbox/settings", json={"insight_project_name": "  My Insights  "})
            self.assertEqual(ok.status_code, 200)
            self.assertEqual(ok.json()["settings"]["insight_project_name"], "My Insights")
            self.assertEqual((await client.put("/api/inbox/settings", json={"insight_project_name": "   "})).status_code, 400)
            self.assertEqual((await client.put("/api/inbox/settings", json={"insight_project_name": 5})).status_code, 400)

    async def test_hidden_reminders_keep_context_after_their_signal_disappears(self):
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            await client.post(f"/api/inbox/items/{item['id']}/complete", json={"kind": "draft", "detail": "Applied 1 field(s)", "fields": ["title"]})
            # Fixture writes only: remove the task so its signal is absent on subsequent scans.
            data = board()
            data["projects"][0]["tasks"] = [task for task in data["projects"][0]["tasks"] if task["id"] != "t2"]
            self.write(data)
            before = main.DATA_PATH.read_bytes()
            for _ in range(2):
                after = (await client.post("/api/inbox/refresh", json={})).json()
                retained = [entry for entry in after["items"] if entry["id"] == item["id"]]
                self.assertEqual(len(retained), 1)
                self.assertEqual(retained[0]["title"], item["title"])
                self.assertEqual(retained[0]["state"], "done")
                self.assertEqual(retained[0]["completion_note"], "Applied 1 field(s)")
            self.assertEqual(main.DATA_PATH.read_bytes(), before)
            self.assertFalse(main.BACKUP_DIR.exists())
            # The stable ID still resolves for explicit Restore after the signal vanished.
            restored = await client.post(f"/api/inbox/items/{item['id']}/restore")
            self.assertEqual(restored.status_code, 200)

    async def test_completion_records_only_selected_fields_and_rejects_invalid_kinds(self):
        async with self.client() as client:
            projection = (await client.post("/api/inbox/refresh", json={})).json()
            item = next(entry for entry in projection["items"] if entry["key"] == "task:t2")
            store = inbox_store.InboxStore(main.inbox_directory())
            store.mutate(lambda state: state["results"].update({item["key"]: {"draft": {"state": "pending", "changes": [{"field": "title"}, {"field": "checks.scope"}]}}}))
            for body in ({"kind": "unknown"}, {"kind": []}, {"fields": ["checks.class"]}, {"fields": "title"}):
                self.assertEqual((await client.post(f"/api/inbox/items/{item['id']}/complete", json=body)).status_code, 400)
            result = (await client.post(f"/api/inbox/items/{item['id']}/complete", json={"kind": "draft", "fields": ["title"]})).json()
            done = next(entry for entry in result["items"] if entry["id"] == item["id"])
            self.assertEqual(done["result"]["draft"]["applied_fields"], ["title"])

    async def test_today_completion_survives_reload_and_fresh_preparation_reopens(self):
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=RoutingLlm())
        async with self.client() as client:
            await client.post("/api/inbox/refresh", json={})
            await client.post("/api/inbox/today-plan/prepare")
            ai_inbox.mark_today_plan_applied(main.inbox_directory(), 2)
            after = (await client.get("/api/inbox")).json()
            self.assertTrue(after["today_plan"]["applied_at"])
            item = next(entry for entry in after["items"] if entry["key"] == "today:ai_plan")
            self.assertEqual(item["state"], "done")
            self.assertEqual(item["completion_note"], "Added 2 item(s) to Today")
            prepared = (await client.post("/api/inbox/today-plan/prepare")).json()
            item = next(entry for entry in prepared["items"] if entry["key"] == "today:ai_plan")
            self.assertEqual(item["state"], "open")

    async def test_prompt_preview_and_store_errors_are_local_and_safe(self):
        # Corrupt Inbox store must fail clearly instead of silently resetting.
        directory = main.inbox_directory()
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "state.json").write_text("{not json", encoding="utf-8")
        async with self.client() as client:
            response = await client.get("/api/inbox")
            self.assertEqual(response.status_code, 500)
            self.assertEqual(response.json()["detail"]["code"], "store_failed")
        # Existing board state remains untouched.
        self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["id"], "t1")


if __name__ == "__main__":
    unittest.main()
