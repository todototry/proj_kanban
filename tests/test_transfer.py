"""Project transfers preserve task records and clean project-local references."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
import main
from test_milestones import IsolatedASGIClient
from test_subtasks import task


class TransferTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.client = IsolatedASGIClient()
        self.data = {"settings": dict(main.DEFAULT_SETTINGS), "projects": [
            {"id": "source", "name": "Source", "tasks": [task("parent"), task("child", parent="parent"), task("other")],
             "milestones": [{"id": "milestone", "title": "Outcome", "task_ids": ["parent", "child", "other"]}]},
            {"id": "target", "name": "Target", "tasks": []},
        ]}
        self.write()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.original
        self.temp.cleanup()

    def write(self):
        main.DATA_PATH.write_text(json.dumps(self.data))
        # Normalize before taking byte-for-byte atomicity snapshots.
        self.data = main.read_state()

    def transfer(self, id="parent", target="target", expected="source"):
        return self.client.post(f"/api/tasks/{id}/transfer", json={"project_id": target, "expected_project_id": expected})

    def test_parent_and_children_preserve_all_execution_fields_and_history(self):
        before = copy.deepcopy(self.data["projects"][0]["tasks"])
        response = self.transfer()
        self.assertEqual(response.status_code, 200, response.json())
        source, target = response.json()["projects"]
        self.assertEqual([item["id"] for item in source["tasks"]], ["other"])
        self.assertEqual(source["milestones"][0]["task_ids"], ["other"])
        for original, moved in zip(before[:2], target["tasks"]):
            self.assertEqual({key: value for key, value in moved.items() if key not in ("updated_at", "action_log")},
                             {key: value for key, value in original.items() if key not in ("updated_at", "action_log")})
            self.assertEqual(moved["action_log"][1:], original["action_log"])
            self.assertEqual(moved["action_log"][0]["field_name"], "Project transfer")

    def test_child_moves_alone_and_detaches_without_changing_sibling_states(self):
        before = copy.deepcopy(self.data["projects"][0]["tasks"])
        response = self.transfer("child")
        self.assertEqual(response.status_code, 200, response.json())
        source, target = response.json()["projects"]
        moved = target["tasks"][0]
        self.assertIsNone(moved["parent_id"])
        for field in ("status", "progress", "started_at", "deadline", "checks"):
            self.assertEqual(moved[field], before[1][field])
        parent = next(item for item in source["tasks"] if item["id"] == "parent")
        self.assertEqual({key: value for key, value in parent.items() if key != "action_log"},
                         {key: value for key, value in before[0].items() if key != "action_log"})
        self.assertEqual(parent["action_log"][1:], before[0]["action_log"])
        self.assertEqual(parent["action_log"][0]["field_name"], "Subtask moved out")
        self.assertEqual(next(item for item in source["tasks"] if item["id"] == "other"), before[2])
        self.assertEqual(source["milestones"][0]["task_ids"], ["parent", "other"])

    def test_dependencies_keep_internal_links_and_remove_cross_project_links(self):
        parent, child, other = self.data["projects"][0]["tasks"]
        child["predecessor_ids"] = ["other"]
        other["predecessor_ids"] = ["parent"]
        # Undated links avoid introducing scheduling changes in this fixture.
        for item in (parent, child, other):
            item["started_at"] = item["deadline"] = None
        extra = task("second", parent="parent")
        extra.update(started_at=None, deadline=None, predecessor_ids=["child"])
        self.data["projects"][0]["tasks"].append(extra)
        self.write()
        response = self.transfer()
        self.assertEqual(response.status_code, 200, response.json())
        source, target = response.json()["projects"]
        self.assertEqual(source["tasks"][0]["predecessor_ids"], [])
        self.assertEqual(target["tasks"][1]["predecessor_ids"], [])
        self.assertEqual(target["tasks"][2]["predecessor_ids"], ["child"])

    def test_today_hours_and_catalog_links_survive_transfer(self):
        source = self.data["projects"][0]
        source["stakeholders"] = [{"id": "person", "name": "Person", "description": "Team"}]
        source["scenes"] = [{"id": "meeting", "name": "Meeting", "description": "Review"}]
        source["tasks"][1].update(stakeholders=[{"stakeholder_id": "person", "role": "review", "reason": "Keep note"}], scene_ids=["meeting"])
        entry = {"task_id": "child", "active": True, "bandwidth": 2.5, "entered_at": "Original time"}
        source["plate"]["entries"] = [entry]
        self.write()
        response = self.transfer()
        self.assertEqual(response.status_code, 200, response.json())
        source, target = response.json()["projects"]
        self.assertFalse(source["plate"]["entries"][0]["active"])
        self.assertEqual(target["plate"]["entries"], [entry])
        self.assertEqual(target["stakeholders"], source["stakeholders"])
        self.assertIn(source["scenes"][0], target["scenes"])
        self.assertEqual(target["tasks"][1]["stakeholders"], [{"stakeholder_id": "person", "role": "review", "reason": "Keep note"}])
        # The moved task remains editable through the usual collaboration seam.
        self.assertEqual(self.client.patch("/api/tasks/child", json={"description": "Edited"}).status_code, 200)

    def test_invalid_destinations_and_stale_source_are_atomic(self):
        for id, target, expected, code in [("parent", "missing", "source", 404), ("parent", "source", "source", 400),
                                            ("missing", "target", "source", 404), ("parent", "target", "stale", 409)]:
            before = main.DATA_PATH.read_bytes()
            response = self.transfer(id, target, expected)
            self.assertEqual(response.status_code, code, response.json())
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_legacy_closed_today_or_conflicting_catalog_does_not_lose_information(self):
        source, target = self.data["projects"]
        source["plate"]["entries"] = [{"task_id": "parent", "active": True, "bandwidth": 1}]
        target["plate"]["closed"] = True
        self.write()
        response = self.transfer()
        self.assertEqual(response.status_code, 200, response.json())
        source, target = response.json()["projects"]
        self.assertNotIn("closed", target["plate"])
        self.assertEqual([entry["task_id"] for entry in target["plate"]["entries"]], ["parent"])
        source, target = self.data["projects"]
        source["stakeholders"] = [{"id": "person", "name": "Original"}]
        source["tasks"][0]["stakeholders"] = [{"stakeholder_id": "person", "role": "review", "reason": "Note"}]
        target["stakeholders"] = [{"id": "person", "name": "Different"}]
        self.write()
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.transfer().status_code, 409)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_every_stage_transfers_without_workflow_gates(self):
        for status in main.FLOW:
            with self.subTest(status=status):
                self.data["projects"][0]["tasks"][0].update(status=status, checks={}, progress=100 if status in ("delivering", "archived") else 37)
                self.write()
                response = self.transfer()
                self.assertEqual(response.status_code, 200, response.json())
                moved = response.json()["projects"][1]["tasks"][0]
                self.assertEqual(moved["status"], status)
                self.assertEqual(moved["progress"], self.data["projects"][0]["tasks"][0]["progress"])

    def test_failed_publish_preserves_source_target_and_references_for_retry(self):
        before = main.DATA_PATH.read_bytes()
        body = main.TaskTransfer(project_id="target", expected_project_id="source")
        with patch.object(main, "save_unlocked", side_effect=OSError("Disk full")):
            with self.assertRaises(OSError):
                main.transfer_task("parent", body)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        result = main.transfer_task("parent", body)
        self.assertEqual(main.read_state(), result)
        with self.assertRaises(HTTPException) as caught:
            main.transfer_task("parent", body)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(main.read_state(), result)
