"""Project-local people and meeting scenes use temporary data only."""
import copy
import json
import tempfile
import unittest
from pathlib import Path

import main
from test_milestones import IsolatedASGIClient


class CollaborationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [
            {"id": "p", "name": "Project", "scenes": [{"id": id, "name": name, "description": ""} for id, name in [("weekly", "Project weekly"), ("technical", "Technical review"), ("business", "Business alignment")]], "tasks": [
                {"id": "parent", "title": "Parent", "status": "backlog", "custom": "keep", "checks": {"who": "Original agreement"}},
                {"id": "child", "title": "Child", "status": "backlog", "parent_id": "parent"},
            ]}, {"id": "q", "name": "Other", "tasks": []},
        ]}), encoding="utf-8")
        main.read_state()
        self.client = IsolatedASGIClient()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def create_person(self, project="p", name="Alice"):
        result = self.client.post(f"/api/projects/{project}/collaboration/stakeholders", json={"name": name})
        self.assertEqual(result.status_code, 200)
        return next(p for p in result.json()["projects"] if p["id"] == project)["stakeholders"][-1]

    def test_lazy_defaults_do_not_write_or_invent_task_associations(self):
        before = main.DATA_PATH.read_bytes()
        state = main.read_state()
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertEqual(state["projects"][1]["scenes"], main.default_meeting_scenes())
        self.assertEqual(len(state["projects"][0]["scenes"]), 3)
        self.assertNotIn("stakeholders", state["projects"][0]["tasks"][0])
        self.assertFalse(main.migrate_state(state))

    def test_new_projects_have_four_persistent_project_local_meeting_types(self):
        result = self.client.post("/api/projects", json={"name": "Default meetings"})
        project = result.json()["projects"][-1]
        self.assertEqual(project["scenes"], main.default_meeting_scenes())
        self.assertEqual([item["name"] for item in project["scenes"]], ["Project weekly", "Technical review", "Business alignment", "1:1"])
        self.assertEqual(main.read_state()["projects"][-1]["scenes"], project["scenes"])
        self.assertEqual(len(result.json()["projects"][0]["scenes"]), 3)
        self.assertEqual(self.client.patch(f"/api/projects/{project['id']}/collaboration/scenes/weekly", json={"name": "Team weekly"}).status_code, 200)
        self.assertEqual(main.read_state()["projects"][0]["scenes"][0]["name"], "Project weekly")
        self.assertEqual(main.read_state()["projects"][-1]["scenes"][0]["name"], "Team weekly")

    def test_deleted_defaults_and_explicit_empty_catalogs_stay_deleted(self):
        project = self.client.post("/api/projects", json={"name": "Delete defaults"}).json()["projects"][-1]
        for scene in project["scenes"]:
            self.assertEqual(self.client.delete(f"/api/projects/{project['id']}/collaboration/scenes/{scene['id']}").status_code, 200)
        self.assertEqual(main.read_state()["projects"][-1]["scenes"], [])
        self.client.patch(f"/api/projects/{project['id']}", json={"name": "Still empty"})
        self.assertEqual(main.read_state()["projects"][-1]["scenes"], [])

    def test_default_catalogs_are_independent_objects(self):
        first, second = main.default_meeting_scenes(), main.default_meeting_scenes()
        first[0]["name"] = "Customized"
        self.assertEqual(second[0]["name"], "Project weekly")

    def test_only_old_builtin_scene_names_are_translated(self):
        document = {"projects": [{"tasks": [], "scenes": [
            {"id": "weekly", "name": "项目周会"}, {"id": "technical", "name": "My review"},
            {"id": "custom", "name": "用户自定义"},
        ]}]}
        self.assertTrue(main.migrate_state(document))
        self.assertEqual([item["name"] for item in document["projects"][0]["scenes"]], ["Project weekly", "My review", "用户自定义"])
        self.assertFalse(main.migrate_state(document))

    def test_person_and_scene_crud_keep_stable_ids(self):
        person = self.create_person(name=" Alice ")
        self.assertEqual(person["name"], "Alice")
        result = self.client.patch(f"/api/projects/p/collaboration/stakeholders/{person['id']}", json={"name": "Alice Li", "description": "Product"})
        self.assertEqual(result.json()["projects"][0]["stakeholders"][0]["id"], person["id"])
        result = self.client.post("/api/projects/p/collaboration/scenes", json={"name": "客户例会"})
        scene = result.json()["projects"][0]["scenes"][-1]
        self.assertEqual(self.client.delete(f"/api/projects/p/collaboration/scenes/{scene['id']}").status_code, 200)

    def test_invalid_names_and_duplicates_are_rejected_without_writes(self):
        self.create_person()
        for kind, payload in [("stakeholders", {"name": " "}), ("stakeholders", {"name": "alice"}), ("scenes", {"name": "Project weekly"})]:
            before = main.DATA_PATH.read_bytes()
            self.assertIn(self.client.post(f"/api/projects/p/collaboration/{kind}", json=payload).status_code, (400, 422))
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_links_are_optional_preserve_work_agreement_and_do_not_inherit(self):
        person = self.create_person()
        link = {"stakeholder_id": person["id"], "role": "decision", "reason": " Confirm scope "}
        result = self.client.patch("/api/tasks/parent", json={"stakeholders": [link], "scene_ids": ["weekly", "business"]})
        self.assertEqual(result.status_code, 200)
        parent, child = result.json()["projects"][0]["tasks"]
        self.assertEqual(parent["stakeholders"][0]["reason"], "Confirm scope")
        self.assertEqual(parent["checks"]["who"], "Original agreement")
        self.assertEqual(parent["custom"], "keep")
        self.assertFalse(child.get("stakeholders"))
        self.assertFalse(parent.get("agreement_pending"))
        self.assertEqual(self.client.patch("/api/tasks/parent", json={"title": "Changed"}).json()["projects"][0]["tasks"][0]["scene_ids"], ["weekly", "business"])

    def test_cross_project_duplicate_and_invalid_links_write_nothing(self):
        person = self.create_person("q")
        local = self.create_person()
        for payload in [
            {"stakeholders": [{"stakeholder_id": person["id"]}]},
            {"scene_ids": ["missing"]}, {"scene_ids": ["weekly", "weekly"]},
            {"stakeholders": [{"stakeholder_id": local["id"]}] * 2},
            {"stakeholders": [{"stakeholder_id": local["id"], "role": "unknown"}]},
            {"scene_ids": None}, {"stakeholders": None},
            {"log_origin": {"stakeholders": None}}, {"log_origin": {"scene_ids": None}},
            {"log_origin": {"scene_ids": [123]}},
        ]:
            before = main.DATA_PATH.read_bytes()
            result = self.client.patch("/api/tasks/parent", json=payload)
            self.assertIn(result.status_code, (400, 422), payload)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_create_task_validates_project_local_links(self):
        person = self.create_person()
        result = self.client.post("/api/tasks", json={"project_id": "p", "title": "New", "stakeholders": [{"stakeholder_id": person["id"]}], "scene_ids": ["technical"]})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["projects"][0]["tasks"][-1]["stakeholders"][0]["role"], "")
        before = main.DATA_PATH.read_bytes()
        self.assertEqual(self.client.post("/api/tasks", json={"project_id": "q", "title": "Invalid", "stakeholders": [{"stakeholder_id": person["id"]}]}).status_code, 400)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_silent_autosave_then_net_commit_logs_against_open_snapshot(self):
        person = self.create_person()
        payload = {"stakeholders": [{"stakeholder_id": person["id"], "role": "review"}], "scene_ids": ["technical"]}
        self.client.patch("/api/tasks/parent", json=payload)
        result = self.client.patch("/api/tasks/parent", json={**payload, "record_log": True, "log_origin": {"stakeholders": [], "scene_ids": []}})
        log = result.json()["projects"][0]["tasks"][0]["action_log"]
        self.assertEqual([row["field_name"] for row in log], ["scene_ids", "stakeholders"])
        self.client.patch("/api/tasks/parent", json={**payload, "record_log": True, "log_origin": payload})
        self.assertEqual(main.read_state()["projects"][0]["tasks"][0]["action_log"], log)

    def test_deletion_removes_only_associations_and_keeps_other_project(self):
        person = self.create_person()
        other = self.create_person("q")
        self.client.patch("/api/tasks/parent", json={"stakeholders": [{"stakeholder_id": person["id"], "role": "decision", "reason": "Confirm"}], "scene_ids": ["weekly", "business"]})
        before = copy.deepcopy(main.read_state())
        result = self.client.delete(f"/api/projects/p/collaboration/stakeholders/{person['id']}").json()
        self.assertEqual(result["projects"][0]["tasks"][0]["stakeholders"], [])
        self.assertEqual(result["projects"][1], before["projects"][1])
        self.assertEqual(result["projects"][1]["stakeholders"][0]["id"], other["id"])
        result = self.client.delete("/api/projects/p/collaboration/scenes/weekly").json()
        self.assertEqual(result["projects"][0]["tasks"][0]["scene_ids"], ["business"])
        self.assertEqual(len(result["projects"][0]["tasks"]), 2)
        self.assertEqual(result["projects"][0]["tasks"][0]["checks"], before["projects"][0]["tasks"][0]["checks"])
        before_bytes = main.DATA_PATH.read_bytes()
        self.assertEqual(self.client.delete(f"/api/projects/q/collaboration/stakeholders/{person['id']}").status_code, 404)
        self.assertEqual(main.DATA_PATH.read_bytes(), before_bytes)
