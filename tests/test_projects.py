"""Project ordering writes only to isolated data, preserving entire projects."""

import copy
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

import main


class ProjectOrderingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.paths = main.DATA_PATH, main.BACKUP_DIR
        main.DATA_PATH = Path(self.temp.name) / "data.json"
        main.BACKUP_DIR = Path(self.temp.name) / "backups"
        main.DATA_PATH.write_text(json.dumps({
            "projects": [{"id": name, "name": name, "tasks": [],
                          "plate": {"closed": False, "entries": [], "reviews": []},
                          "custom": {"keep": name}} for name in "abc"],
        }), encoding="utf-8")
        self.before = copy.deepcopy(main.read_state())

    def tearDown(self):
        main.DATA_PATH, main.BACKUP_DIR = self.paths
        self.temp.cleanup()

    def test_moves_in_both_directions_and_persists_without_changing_content(self):
        result = main.move_project("a", main.ProjectMove(index=2))
        self.assertEqual([p["id"] for p in result["projects"]], list("bca"))
        self.assertEqual(main.read_state(), result)
        result = main.move_project("a", main.ProjectMove(index=0))
        self.assertEqual(result, self.before)

    def test_large_index_appends_and_same_position_is_harmless(self):
        self.assertEqual(main.move_project("a", main.ProjectMove(index=0)), self.before)
        result = main.move_project("a", main.ProjectMove(index=100))
        self.assertEqual([p["id"] for p in result["projects"]], list("bca"))
        created = main.create_project(main.ProjectIn(name="New"))
        self.assertEqual([p["id"] for p in created["projects"][:3]], list("bca"))
        self.assertEqual(created["projects"][-1]["name"], "New")

    def test_unknown_project_does_not_write(self):
        before = main.DATA_PATH.read_bytes()
        with self.assertRaises(HTTPException) as caught:
            main.move_project("missing", main.ProjectMove(index=0))
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_index_validation(self):
        for index in [-1, True, 1.5, "1", None]:
            with self.subTest(index=index), self.assertRaises(ValidationError):
                main.ProjectMove(index=index)
