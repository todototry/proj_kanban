"""Daily snapshots never touch personal data or backups."""

import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

import main


class DailyBackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in (("DATA_PATH", root / "data.json"),
                           ("BACKUP_DIR", root / "backups")):
            mock = patch.object(main, key, value)
            mock.start()
            self.addCleanup(mock.stop)
        day_patch = patch.object(main, "today_iso", return_value="2026-12-11")
        self.day = day_patch.start()
        self.addCleanup(day_patch.stop)
        self.raw = b'{"projects": []}\n'
        main.DATA_PATH.write_bytes(self.raw)

    def daily(self, day="2026-12-11"):
        return main.BACKUP_DIR / f"daily-{day}.json"

    def test_first_page_visit_backs_up_exact_bytes(self):
        self.assertEqual(main.index().status_code, 200)
        self.assertEqual(self.daily().read_bytes(), self.raw)
        self.assertEqual(main.DATA_PATH.read_bytes(), self.raw)

    def test_state_read_backs_up_before_migration(self):
        main.get_state()
        self.assertEqual(self.daily().read_bytes(), self.raw)
        self.assertIn("settings", json.loads(main.DATA_PATH.read_bytes()))

    def test_first_edit_backs_up_previous_state(self):
        main.create_project(main.ProjectIn(name="New"))
        self.assertEqual(self.daily().read_bytes(), self.raw)
        self.assertEqual(len(main.read_state()["projects"]), 1)

    def test_repeated_visits_and_existing_marker_preserve_snapshot(self):
        main.index()
        main.create_project(main.ProjectIn(name="New"))
        main.index()
        main.get_state()
        self.assertEqual(self.daily().read_bytes(), self.raw)
        self.assertEqual(list(main.BACKUP_DIR.iterdir()), [self.daily()])

    def test_next_day_creates_new_snapshot(self):
        main.index()
        main.create_project(main.ProjectIn(name="New"))
        current = main.DATA_PATH.read_bytes()
        self.day.return_value = "2026-12-12"
        main.get_state()
        self.assertEqual(self.daily().read_bytes(), self.raw)
        self.assertEqual(self.daily("2026-12-12").read_bytes(), current)

    def test_concurrent_visits_write_once(self):
        with patch.object(main, "write_backup_unlocked", wraps=main.write_backup_unlocked) as writer:
            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(lambda _: main.index(), range(20)))
            self.assertEqual(writer.call_count, 1)
        self.assertEqual(self.daily().read_bytes(), self.raw)

    def test_failed_publish_leaves_no_marker_and_retries(self):
        with patch.object(main.os, "replace", side_effect=OSError("disk full")):
            with self.assertRaises(HTTPException) as caught:
                main.create_project(main.ProjectIn(name="Not saved"))
        self.assertEqual(caught.exception.status_code, 500)
        self.assertFalse(self.daily().exists())
        self.assertEqual(list(main.BACKUP_DIR.iterdir()), [])
        self.assertEqual(main.DATA_PATH.read_bytes(), self.raw)
        main.index()
        self.assertEqual(self.daily().read_bytes(), self.raw)

    def test_directory_failure_is_reported(self):
        main.BACKUP_DIR.write_text("not a directory")
        with self.assertRaises(HTTPException):
            main.index()
        self.assertEqual(main.DATA_PATH.read_bytes(), self.raw)

    def test_manual_backups_remain_separate(self):
        main.index()
        first = main.backup()["file"]
        second = main.backup()["file"]
        self.assertNotEqual(first, second)
        self.assertEqual(len(list(main.BACKUP_DIR.iterdir())), 3)
        self.assertEqual(self.daily().read_bytes(), self.raw)

    def test_health_check_does_not_trigger_backup(self):
        self.assertEqual(main.health(), {"ok": True})
        self.assertFalse(main.BACKUP_DIR.exists())


if __name__ == "__main__":
    unittest.main()
