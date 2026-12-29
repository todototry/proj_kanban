"""Project settings never mutate tasks, Today, personal files, or real Agent state."""

import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

import main
from test_milestones import IsolatedASGIClient


class ProjectExecutionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = self.directory / "data.json"
        main.BACKUP_DIR = self.directory / "backups"
        main.DATA_PATH.write_text(json.dumps({"projects": [
            {"id": "p1", "name": "CPS", "tasks": [{"id": "t1", "title": "Keep Task", "status": "in_progress", "progress": 40}],
             "plate": {"closed": False, "entries": [{"id": "e1", "task_id": "t1", "active": True, "bandwidth": 1}], "reviews": []}},
            {"id": "p2", "name": "Other", "tasks": [], "custom": {"keep": True}},
        ]}))
        self.before = copy.deepcopy(main.read_state())
        self.client = IsolatedASGIClient()

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def repo(self, **changes):
        value = {"key": "repo_one", "name": "CPS service", "aliases": ["CPS", "CPS-service"],
                 "path": str(self.directory / "service"), "run_instructions": "Use existing runtime files", "verification": ["Run unit tests"]}
        value.update(changes)
        return value

    def body(self, execution=None, expected=None):
        return main.ProjectExecutionPatch(execution=execution or {"targets": [self.repo()], "default_target": "repo_one"}, expected_execution=expected)

    def save(self, body=None):
        with patch.object(main, "validate_project_repo") as check:
            result = main.save_project_execution("p1", body or self.body())
        return result, check

    def test_save_changes_only_execution_and_returns_complete_state(self):
        result, check = self.save()
        expected = copy.deepcopy(self.before)
        expected["projects"][0]["execution"] = self.body().execution.model_dump()
        self.assertEqual(result, expected)
        self.assertEqual(main.read_state(), expected)
        check.assert_called_once_with(str(Path(self.repo()["path"]).resolve()))

    def test_no_read_migration_or_implicit_association(self):
        self.assertNotIn("execution", main.read_state()["projects"][0])
        self.assertNotIn("execution", main.create_project(main.ProjectIn(name="New"))["projects"][-1])

    def test_base_branch_round_trip_and_legacy_default(self):
        self.assertIsNone(main.ProjectRepo(**self.repo()).base_branch)
        self.assertIsNone(main.ProjectRepo(**self.repo(base_branch=" ")).base_branch)
        result, _ = self.save(self.body({"targets": [self.repo(base_branch=" origin/main ")]}))
        self.assertEqual(result["projects"][0]["execution"]["targets"][0]["base_branch"], "origin/main")
        self.assertEqual(main.read_state()["projects"][0]["execution"]["targets"][0]["base_branch"], "origin/main")

    def test_base_branch_accepts_branch_names_not_revision_expressions(self):
        for name in ("main", "origin/main", "feature/my-change", "refs/heads/main", "refs/remotes/origin/main"):
            with self.subTest(name=name):
                self.assertEqual(main.ProjectRepo(**self.repo(base_branch=name)).base_branch, name)
        for name in ("HEAD", "main~1", "@{-1}", "main..next", "bad name", "-main", "refs/tags/v1", "a" * 201):
            with self.subTest(name=name), self.assertRaises(ValidationError):
                main.ProjectRepo(**self.repo(base_branch=name))

    def test_keys_generated_without_user_key_and_stable_across_rename(self):
        repo = self.repo()
        del repo["key"]
        first = main.ProjectRepo(**repo)
        self.assertTrue(first.key.startswith("repo_"))
        self.assertNotEqual(first.key, main.ProjectRepo(**repo).key)
        result, _ = self.save()
        execution = result["projects"][0]["execution"]
        changed = copy.deepcopy(execution)
        changed["targets"][0].update(name="Renamed", aliases=["new-short-name"])
        result, _ = self.save(self.body(changed, execution))
        self.assertEqual(result["projects"][0]["execution"]["targets"][0]["key"], "repo_one")
        self.assertEqual(result["projects"][0]["execution"]["default_target"], "repo_one")

    def test_clear_is_explicit_and_keeps_tasks(self):
        result, _ = self.save()
        previous = result["projects"][0]["execution"]
        result, check = self.save(self.body({"targets": []}, previous))
        self.assertEqual(result["projects"][0]["execution"]["targets"], [])
        self.assertEqual(result["projects"][0]["tasks"], self.before["projects"][0]["tasks"])
        check.assert_not_called()

    def test_stale_save_refuses_before_git_or_state_write(self):
        self.save()
        before = main.DATA_PATH.read_bytes()
        with patch.object(main, "validate_project_repo") as check, self.assertRaises(HTTPException) as caught:
            main.save_project_execution("p1", self.body())
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        check.assert_not_called()

    def test_missing_project_refuses(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException) as caught:
            main.save_project_execution("missing", self.body())
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_git_failure_rolls_back_entire_project_transaction(self):
        before = main.DATA_PATH.read_bytes()
        with patch.object(main, "validate_project_repo", side_effect=HTTPException(400, "Not a repo")), self.assertRaises(HTTPException):
            main.save_project_execution("p1", self.body())
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_publication_failure_keeps_original_and_retry_works(self):
        before = main.DATA_PATH.read_bytes()
        with patch.object(main, "validate_project_repo"), patch.object(main.os, "replace", side_effect=OSError("disk full")), self.assertRaises(OSError):
            main.save_project_execution("p1", self.body())
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertIn("execution", self.save()[0]["projects"][0])

    def test_strict_defaults_aliases_and_agent_validation(self):
        bad = [
            {"targets": [self.repo(), self.repo(name="Other")]},
            {"targets": [self.repo(), self.repo(key="other")]},
            {"targets": [self.repo(), self.repo(key="other", path=str(self.directory / "other"), aliases=["cps"])]},
            {"targets": [self.repo(aliases=["CPS", "cps"])]},
            {"targets": [self.repo(environment="remote")]},
            {"targets": [self.repo(path="relative/path")]},
            {"targets": [self.repo(name=" ")]},
            {"targets": [self.repo(confirmed=True)]},
            {"targets": [], "default_target": "missing"},
            {"targets": [], "effort": "high"},
            {"targets": [], "task_overrides": {"t1": {}}},
        ]
        for value in bad:
            with self.subTest(value=value), self.assertRaises(ValidationError):
                main.ProjectExecution(**value)
        valid = main.ProjectExecution(targets=[], agent=" ", model=" ", effort=" ")
        self.assertIsNone(valid.agent)
        self.assertIsNone(valid.model)

    def test_candidate_import_is_whitelisted_selected_project_draft_only(self):
        directory = self.directory / ".kanban-dispatch"
        directory.mkdir()
        excluded_value = "DO_NOT_EXPOSE"  # Synthetic sentinel, not a credential.
        raw = self.repo(confirmed=True, password=excluded_value, base_branch="origin/main")
        raw.pop("name")
        (directory / "config.json").write_text(json.dumps({"api_url": "DO_NOT_EXPOSE", "projects": {
            "p1": {"agent": "DO_NOT_IMPORT", "default_target": "repo_one", "targets": [raw]},
            "p2": {"targets": [self.repo(key="other", name="OTHER_PROJECT")]},
        }}))
        before = main.DATA_PATH.read_bytes()
        result = main.project_execution_candidates("p1")
        self.assertTrue(result["draft_only"])
        self.assertEqual(len(result["targets"]), 1)
        self.assertEqual(result["targets"][0]["aliases"], ["CPS", "CPS-service"])
        self.assertEqual(result["targets"][0]["base_branch"], "origin/main")
        text = json.dumps(result)
        for forbidden in ("confirmed", excluded_value, "DO_NOT_IMPORT", "OTHER_PROJECT", "default_target"):
            self.assertNotIn(forbidden, text)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertNotIn("execution", main.read_state()["projects"][0])

    def test_candidates_missing_invalid_and_unknown_project(self):
        self.assertEqual(main.project_execution_candidates("p1")["targets"], [])
        directory = self.directory / ".kanban-dispatch"
        directory.mkdir()
        (directory / "config.json").write_text("not json")
        with self.assertRaises(HTTPException) as caught:
            main.project_execution_candidates("p1")
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(HTTPException) as caught:
            main.project_execution_candidates("missing")
        self.assertEqual(caught.exception.status_code, 404)

    def test_http_snapshot_guard_and_extra_fields(self):
        payload = self.body().model_dump()
        with patch.object(main, "validate_project_repo"):
            response = self.client.patch("/api/projects/p1/execution", json=payload)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["projects"]), 2)
        self.assertEqual(self.client.patch("/api/projects/p1/execution", json=payload).status_code, 409)
        payload["status"] = "delivering"
        self.assertEqual(self.client.patch("/api/projects/p1/execution", json=payload).status_code, 422)
        self.assertEqual(self.client.patch("/api/projects/p1/execution", json={"execution": {"targets": []}}).status_code, 422)

    def test_real_git_root_check_is_read_only(self):
        repo = self.directory / "actual repo"
        subprocess.run(["git", "init", "--quiet", str(repo)], check=True, capture_output=True)
        before = (repo / ".git" / "config").read_bytes()
        main.validate_project_repo(str(repo))
        self.assertEqual((repo / ".git" / "config").read_bytes(), before)
        nested = repo / "nested"
        nested.mkdir()
        with self.assertRaises(HTTPException):
            main.validate_project_repo(str(nested))
        with self.assertRaises(HTTPException):
            main.validate_project_repo(str(self.directory / "missing"))


    def test_installed_agents_endpoint_for_project_settings_dropdown(self):
        with patch.object(main.orca_dispatch, "Runner", return_value=object()), \
                patch.object(main.orca_dispatch, "installed_agents", return_value=[{"id": "pi", "name": "Pi", "default": True}]):
            self.assertEqual(main.orca_agents()["agents"][0]["id"], "pi")
        with patch.object(main.orca_dispatch, "Runner", return_value=object()), \
                patch.object(main.orca_dispatch, "installed_agents", side_effect=main.orca_dispatch.Refusal("Orca unavailable")):
            result = main.orca_agents()
            self.assertEqual(result["agents"], [])
            self.assertIn("Orca unavailable", result["error"])


if __name__ == "__main__":
    unittest.main()
