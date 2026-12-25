import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from history_client import HistoryClient

import json_store
import main
import test_history_migration as migration_tests


class HistoryApiTests(unittest.TestCase):
    setUp = migration_tests.HistoryMigrationTests.setUp

    def client(self):
        return HistoryClient()

    def test_history_queries_legacy_and_split_without_inventing_current_entities(self):
        with self.client() as client:
            original = client.get("/api/history", params={"entity_type": "task", "entity_id": "t1", "limit": 1}).json()
            self.assertEqual(len(original["events"]), 1)
            self.assertIsNotNone(original["next_before"])
            self.assertFalse(main.DATA_PATH.with_name("history.json").exists())
            client.post("/api/history/migrate").raise_for_status()
            first = client.get("/api/history", params={"entity_type": "task", "entity_id": "t1", "limit": 1}).json()
            second = client.get("/api/history", params={"entity_type": "task", "entity_id": "t1", "before": first["next_before"], "limit": 1}).json()
            self.assertNotEqual(first["events"][0]["id"], second["events"][0]["id"])
            client.delete("/api/tasks/t1").raise_for_status()
            result = client.get("/api/history", params={"entity_id": "t1"}).json()
            self.assertGreaterEqual(len(result["events"]), 3)
            self.assertEqual(client.get("/api/history?limit=0").status_code, 422)

    def test_split_export_is_complete_readable_and_reimports_in_another_folder(self):
        with self.client() as client:
            client.post("/api/history/migrate").raise_for_status()
            client.patch("/api/tasks/t1/plate", json={"bandwidth": 1.0}).raise_for_status()
            exported = client.get("/api/export")
            self.assertIn("board-export.json", exported.headers["Content-Disposition"])
            bundle = exported.json()
            # Browser JSON.stringify emits integral floats as integers.
            def browser_numbers(value):
                if isinstance(value, dict):
                    return {key: browser_numbers(item) for key, item in value.items()}
                if isinstance(value, list):
                    return [browser_numbers(item) for item in value]
                return int(value) if isinstance(value, float) and value.is_integer() else value
            bundle = browser_numbers(bundle)
            status = client.get("/api/history/status").json()
            backup = client.post("/api/backup").json()
            self.assertTrue(backup["paired"])
            self.assertTrue((main.DATA_PATH.parent / backup["file"] / "history.json").is_file())
            with tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                (root / "data.json").write_text('{"projects": []}')
                with patch.object(main, "DATA_PATH", root / "data.json"), patch.object(main, "BACKUP_DIR", root / "backups"):
                    expected = json_store.digest((root / "data.json").read_bytes())
                    response = client.post("/api/import", json={**bundle, "expected_state_sha256": expected})
                    response.raise_for_status()
                    self.assertEqual(json_store.JsonStore(root / "data.json").load(), (bundle["data"], bundle["history"]))
                    self.assertEqual((root / response.json()["backup"] / "data.json").read_text(), '{"projects": []}')
            self.assertTrue(status["split"])

    def test_stale_invalid_and_incomplete_imports_write_nothing(self):
        with self.client() as client:
            client.post("/api/history/migrate").raise_for_status()
            bundle = client.get("/api/export").json()
            status = client.get("/api/history/status").json()
            before = (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes())
            self.assertEqual(client.post("/api/import", json={**bundle, "expected_state_sha256": "0" * 64}).status_code, 409)
            changed = copy.deepcopy(bundle)
            changed["history"]["events"][0]["id"] = "changed"
            self.assertEqual(client.post("/api/import", json={**changed, "expected_state_sha256": status["state_sha256"]}).status_code, 400)
            self.assertEqual(client.post("/api/import", json={"data": bundle["data"]}).status_code, 422)
            self.assertEqual(before, (main.DATA_PATH.read_bytes(), main.DATA_PATH.with_name("history.json").read_bytes()))

    def test_recovery_then_same_mutation_retry_does_not_duplicate_net_log(self):
        with self.client() as client:
            client.post("/api/history/migrate").raise_for_status()
            body = {"title": "Final", "record_log": True, "log_origin": {"title": "Task"}}
            headers = {"X-Mutation-ID": "same-commit"}
            original = json_store.atomic_bytes
            def interrupted(path, payload):
                if path == main.DATA_PATH:
                    raise OSError("lost response at state publication")
                return original(path, payload)
            with patch.object(json_store, "atomic_bytes", side_effect=interrupted):
                self.assertEqual(client.patch("/api/tasks/t1", json=body, headers=headers).status_code, 500)
            response = client.patch("/api/tasks/t1", json=body, headers=headers)
            response.raise_for_status()
            result = client.get("/api/history", params={"entity_id": "t1"}).json()
            rows = [row for row in result["events"] if row["payload"].get("after") == "Final"]
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["metadata"]["request_id"], "same-commit")
            client.patch("/api/tasks/t1", json={"progress": 60}, headers={"X-Mutation-ID": "other-change"}).raise_for_status()
            client.patch("/api/tasks/t1", json=body, headers=headers).raise_for_status()
            replayed = client.get("/api/history", params={"entity_id": "t1"}).json()
            self.assertEqual(sum(row["payload"].get("after") == "Final" for row in replayed["events"]), 1)
            self.assertEqual(client.patch("/api/tasks/t1", json={**body, "title": "Different"}, headers=headers).status_code, 409)

    def test_missing_history_blocks_reads_writes_backups_and_export(self):
        with self.client() as client:
            client.post("/api/history/migrate").raise_for_status()
            main.DATA_PATH.with_name("history.json").unlink()
            before = main.DATA_PATH.read_bytes()
            for method, path, body in [("GET", "/api/history", None), ("GET", "/api/state", None),
                                        ("GET", "/api/export", None), ("POST", "/api/backup", None),
                                        ("PATCH", "/api/tasks/t1", {"title": "Not saved"})]:
                self.assertEqual(client.request(method, path, json=body).status_code, 500)
            self.assertEqual(main.DATA_PATH.read_bytes(), before)

    def test_missing_state_never_creates_example_over_a_history_store(self):
        main.migrate_history()
        main.DATA_PATH.unlink()
        with self.assertRaises(main.HTTPException):
            main.ensure_data_unlocked()
        self.assertFalse(main.DATA_PATH.exists())
