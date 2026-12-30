"""Private .ask_ai conversation store: titles, timestamps, deletion and recovery."""

import json
import os
import stat
import tempfile
import unittest
from pathlib import Path

import ask_store


class AskStoreTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name) / ".ask_ai"

    def tearDown(self):
        self.temporary.cleanup()

    def test_begin_turn_creates_thread_index_and_private_permissions(self):
        prepared = ask_store.begin_turn(self.directory, "  What is   this?  ")
        thread_id = prepared["thread_id"]
        self.assertRegex(thread_id, r"^ask_[0-9a-f]{12}$")
        self.assertEqual(prepared["thread"]["title"], "What is this?")
        self.assertEqual(prepared["messages"], [{"role": "user", "content": "What is   this?"}])
        self.assertTrue((self.directory / "index.json").is_file())
        self.assertTrue((self.directory / "threads" / f"{thread_id}.json").is_file())
        self.assertFalse((self.directory / "runs").exists())
        index = json.loads((self.directory / "index.json").read_text())
        self.assertEqual(index["version"], 1)
        self.assertEqual([entry["id"] for entry in index["threads"]], [thread_id])
        self.assertEqual(index["threads"][0]["title"], "What is this?")
        self.assertTrue(index["threads"][0]["created_at"])
        self.assertTrue(index["threads"][0]["updated_at"])
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE((self.directory / "index.json").stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE((self.directory / "threads" / f"{thread_id}.json").stat().st_mode), 0o600)

    def test_title_is_truncated_and_empty_questions_are_rejected(self):
        long_question = "word " * 40
        prepared = ask_store.begin_turn(self.directory, long_question)
        title = prepared["thread"]["title"]
        self.assertLessEqual(len(title), ask_store.TITLE_LIMIT)
        self.assertTrue(title.endswith("..."))
        with self.assertRaises(ValueError):
            ask_store.begin_turn(self.directory, "   ")
        self.assertEqual(ask_store.list_threads(self.directory)[0]["id"], prepared["thread_id"])

    def test_assistant_updates_persist_partial_and_final_content(self):
        prepared = ask_store.begin_turn(self.directory, "Question")
        thread_id, message_id = prepared["thread_id"], prepared["message_id"]
        ask_store.update_assistant(self.directory, thread_id, message_id, content="Partial", status="streaming")
        thread = ask_store.get_thread(self.directory, thread_id)
        assistant = thread["messages"][-1]
        self.assertEqual((assistant["content"], assistant["status"]), ("Partial", "streaming"))
        ask_store.update_assistant(self.directory, thread_id, message_id, content="Partial answer", status="done")
        assistant = ask_store.get_thread(self.directory, thread_id)["messages"][-1]
        self.assertEqual((assistant["content"], assistant["status"]), ("Partial answer", "done"))
        self.assertNotIn("error", assistant)
        self.assertEqual(ask_store.list_threads(self.directory)[0]["preview"], "Partial answer")

    def test_follow_up_reuses_thread_with_only_completed_assistant_context(self):
        first = ask_store.begin_turn(self.directory, "First question")
        ask_store.update_assistant(self.directory, first["thread_id"], first["message_id"], content="First answer", status="done")
        second = ask_store.begin_turn(self.directory, "Second question", first["thread_id"])
        self.assertEqual(second["thread_id"], first["thread_id"])
        self.assertEqual(second["messages"], [
            {"role": "user", "content": "First question"},
            {"role": "assistant", "content": "First answer"},
            {"role": "user", "content": "Second question"},
        ])
        self.assertEqual(len(ask_store.get_thread(self.directory, first["thread_id"])["messages"]), 4)
        with self.assertRaises(LookupError):
            ask_store.begin_turn(self.directory, "Unknown", "ask_000000000000")

    def test_history_lists_newest_first_and_delete_removes_entries(self):
        first = ask_store.begin_turn(self.directory, "Older")
        second = ask_store.begin_turn(self.directory, "Newer")
        # Deterministic timestamps for sort order.
        older = ask_store.get_thread(self.directory, first["thread_id"])
        older["updated_at"] = "2026-01-01T10:00:00+00:00"
        ask_store._atomic_write(ask_store._thread_path(self.directory, first["thread_id"]), older)
        index = ask_store._load_index(self.directory)
        for entry in index["threads"]:
            if entry["id"] == first["thread_id"]:
                entry["updated_at"] = older["updated_at"]
        ask_store._save_index(self.directory, index)
        listed = ask_store.list_threads(self.directory)
        self.assertEqual([entry["id"] for entry in listed], [second["thread_id"], first["thread_id"]])
        self.assertTrue(ask_store.delete_thread(self.directory, first["thread_id"]))
        self.assertFalse((self.directory / "threads" / f"{first['thread_id']}.json").exists())
        self.assertEqual([entry["id"] for entry in ask_store.list_threads(self.directory)], [second["thread_id"]])
        self.assertFalse(ask_store.delete_thread(self.directory, "ask_ffffffffffff"))
        self.assertFalse(ask_store.delete_thread(self.directory, "../data.json"))

    def test_recover_interrupted_marks_leftover_streaming_messages(self):
        prepared = ask_store.begin_turn(self.directory, "Interrupted")
        ask_store.update_assistant(self.directory, prepared["thread_id"], prepared["message_id"], content="Half", status="streaming")
        self.assertEqual(ask_store.recover_interrupted(self.directory), 1)
        assistant = ask_store.get_thread(self.directory, prepared["thread_id"])["messages"][-1]
        self.assertEqual(assistant["status"], "cancelled")
        self.assertEqual(assistant["error"], "The response was interrupted.")
        self.assertEqual(ask_store.recover_interrupted(self.directory), 0)

    def test_corrupt_store_raises_readable_error(self):
        self.directory.mkdir(parents=True)
        (self.directory / "index.json").write_text("{broken", encoding="utf-8")
        with self.assertRaises(ask_store.AskStoreError):
            ask_store.list_threads(self.directory)


if __name__ == "__main__":
    unittest.main()
