import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import history_store
import json_store


class HistoryStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = json_store.JsonStore(Path(self.temp.name) / "data.json")
        self.history = history_store.empty_history("board_test")
        self.data = {"projects": [], "history_ref": json_store.history_reference(self.history)}
        self.store.commit(self.data, self.history)

    def next_pair(self):
        history = copy.deepcopy(self.history)
        history["revision"] += 1
        history_store.append_event(history, entity_type="task", entity_id="t1", project_id="p1", event_type="field_changed", payload={"field": "title", "before": "A", "after": "B"})
        task = {"id": "t1", "title": "B", "status": "defining"}
        history_store.prepare_operational_state(task)
        data = {"projects": [{"id": "p1", "tasks": [task]}], "history_ref": json_store.history_reference(history)}
        return data, history

    def test_pair_is_readable_and_roundtrips(self):
        self.assertEqual(self.store.load(), (self.data, self.history))
        self.assertFalse(self.store.journal_path.exists())
        self.assertEqual(json.loads(self.store.history_path.read_text()), self.history)

    def test_history_digest_is_stable_across_numeric_and_key_formatting(self):
        self.assertEqual(json_store.document_digest({"a": 1.0, "b": [2.0, 1.5]}),
                         json_store.document_digest({"b": [2, 1.5], "a": 1}))

    def test_crash_at_each_publication_rolls_forward_after_journal_commit(self):
        for failure in (1, 2, 3):
            with self.subTest(failure=failure):
                self.store.commit(self.data, self.history)
                next_data, next_history = self.next_pair()
                original = json_store.atomic_bytes
                calls = 0
                def interrupted(path, payload):
                    nonlocal calls
                    calls += 1
                    if calls == failure:
                        raise OSError("simulated power loss")
                    return original(path, payload)
                with patch.object(json_store, "atomic_bytes", side_effect=interrupted):
                    with self.assertRaises((OSError, json_store.StoreError)):
                        self.store.commit(next_data, next_history)
                self.assertEqual(self.store.load(), (self.data, self.history) if failure == 1 else (next_data, next_history))
                self.assertFalse(self.store.journal_path.exists())

    def test_crash_before_journal_cleanup_recovers_idempotently(self):
        data, history = self.next_pair()
        original = Path.unlink
        def interrupted(path, *args, **kwargs):
            if path == self.store.journal_path:
                raise OSError("crash before cleanup")
            return original(path, *args, **kwargs)
        with patch.object(Path, "unlink", interrupted):
            with self.assertRaises(json_store.StoreError):
                self.store.commit(data, history)
        self.assertTrue(self.store.journal_path.exists())
        self.assertEqual(self.store.load(), (data, history))
        self.assertFalse(self.store.recover())

    def test_corrupt_journal_refuses_without_overwriting_either_file(self):
        before = (self.store.data_path.read_bytes(), self.store.history_path.read_bytes())
        self.store.journal_path.write_text('{"schema_version": 1, "sha256": "bad", "transaction": {}}')
        with self.assertRaises(json_store.StoreError):
            self.store.load()
        self.assertEqual(before, (self.store.data_path.read_bytes(), self.store.history_path.read_bytes()))

    def test_missing_mismatched_and_edited_history_fail_closed(self):
        original = self.store.history_path.read_bytes()
        self.store.history_path.unlink()
        with self.assertRaises(json_store.StoreError):
            self.store.load()
        changed = copy.deepcopy(self.history)
        changed["store_id"] = "foreign"
        self.store.history_path.write_bytes(json_store.encode(changed))
        with self.assertRaises(json_store.StoreError):
            self.store.load()
        self.store.history_path.write_bytes(original)
        self.assertEqual(self.store.load(), (self.data, self.history))

    def test_stale_journal_never_overwrites_manually_changed_state(self):
        data, history = self.next_pair()
        original = json_store.atomic_bytes
        def interrupted(path, payload):
            if path == self.store.history_path:
                raise OSError("crash")
            return original(path, payload)
        with patch.object(json_store, "atomic_bytes", side_effect=interrupted):
            with self.assertRaises(json_store.StoreError):
                self.store.commit(data, history)
        self.store.data_path.write_text('{"projects": [], "foreign": true}')
        before = self.store.data_path.read_bytes()
        with self.assertRaises(json_store.StoreError):
            self.store.load()
        self.assertEqual(self.store.data_path.read_bytes(), before)

    def test_backup_is_byte_preserving_paired_and_immutable(self):
        target = Path(self.temp.name) / "backups" / "test"
        manifest = self.store.backup(target)
        self.assertEqual((target / "data.json").read_bytes(), self.store.data_path.read_bytes())
        self.assertEqual((target / "history.json").read_bytes(), self.store.history_path.read_bytes())
        self.assertEqual(manifest, json.loads((target / "manifest.json").read_bytes()))
        with self.assertRaises(json_store.StoreError):
            self.store.backup(target)

    def test_split_state_rejects_embedded_history(self):
        data = copy.deepcopy(self.data)
        data["projects"] = [{"id": "p1", "tasks": [{"id": "t1", "action_log": []}]}]
        with self.assertRaises(json_store.StoreError):
            self.store.commit(data, self.history)
