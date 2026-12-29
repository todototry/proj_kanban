# Portable history

## Storage and cutover

The board supports a legacy single-file store and an explicitly migrated two-file store. Restart the upgraded server, refresh open tabs, then choose **Settings → Separate history**. Opening the board alone does not perform this cutover. Migration runs under the same process lock as ordinary board changes, verifies every original history source, retains an immutable `backups/before-history-.../data.json`, and publishes both new files through a recoverable journal. Repeating migration validates the pair and does not add events.

- `data.json`: current projects/tasks/milestones, current Today entries, draft notes, agreement baselines/pending revisions, bounded operational summaries and the matching `history_ref`.
- `history.json`: `{schema_version, store_id, revision, events}`. History is never pruned automatically; deleted task/milestone events remain available.
- `.pending-transaction.json`: a temporary checksummed commit decision. It contains the complete next pair and the expected old file hashes. It normally does not exist. Recovery rolls forward before any initialization, read, write, export or backup. Corrupt/foreign/stale journals fail closed; never delete one as an attempted repair.

Both persistent files are readable UTF-8 JSON and ignored by Git. They must be moved/restored together. Do not run the old server alongside the upgraded server, or multiple Uvicorn workers against this store. File copies should be made with the server stopped, or use the serialized complete export/backup instead.

## Event contract

```json
{
  "id": "event_example",
  "sequence": 1,
  "entity_type": "task",
  "entity_id": "task_example",
  "project_id": "project_example",
  "entity_title": "Example task",
  "event_type": "field_changed",
  "occurred_at": "2026-12-25T10:30:00+08:00",
  "time_text": "2026-12-25T10:30:00+08:00",
  "payload": {"field": "progress", "before": 20, "after": 40},
  "metadata": {}
}
```

Event types include `field_changed`, `alignment_recorded`, `today_entered`, `today_left`, `today_transferred`, `bandwidth_changed`, `today_reviewed` and `entity_deleted`. Different business events share the envelope, not an artificial before/after representation. Reviews keep their original agreed/open/watch fields. New field changes retain JSON-native value types and timezone-aware timestamps; legacy strings are never reverse-parsed.

Legacy source positions produce deterministic, distinct event IDs, including identical same-minute rows. Raw action rows, agreement shifts, entry snapshots, bandwidth rows and reviews remain recoverable through their source metadata/payload. Missing/naive dates retain `time_text` and `occurred_at: null`; migration does not invent dates or timezones. Sequence preserves each original action array's ordering; imported cross-entity sequence is deterministic source traversal, not a claim about unknown historical chronology. Transfer events retain event-time project ownership and new events use the destination project. Entity-title snapshots help explain deleted records, not recover deleted tasks.

## Current facts and recording semantics

Tasks use `resume_stage` and `history_summary` to interpret suspended stages and agreement-history filters without shipping full logs in `/api/state`. The latest agreement receipt and at most five pending committed values support alignment retries and missing-field backfill. Draft agreement notes remain state, not events. Legacy files keep their original interpretation until cutover.

Autosave still saves drafts silently; an explicit editing-session commit records net changes against its opening snapshot. New operations do not log retired dependency-link noise. This is selected business history, **not a complete audit trail or event-sourced reconstruction of the board**.

Investigate result adoption is an explicit human commit, not Agent mutation or task completion.
Selected field changes retain `agent_run_id`, result hash, evidence references and change kind
in event metadata. `Agent result review` records confirmed facts, adopted changes, rejected
options and open questions. Only the bounded latest handover summary lives in task state;
the normal paired publication protects values and history together.

The four-column history table preserves Agent run ID, phase, evidence and change kind from
both typed events and migrated legacy rows. Source buttons open the existing Agent run;
the run drawer links back to that round's review/selected changes in task history. The run
list derives adoption badges from these same records, including historical runs. A source
navigation never launches a new Agent or changes a task stage.

Mutations carry `X-Mutation-ID`. A bounded current receipt handles immediate replay, and event metadata handles older event-producing retries without growing an operational ledger. Reusing an identity for different payloads returns 409. Draft-save and alignment retries retain their identity while the request stays unchanged. Operations with no events only retain the latest receipt. Do not treat arbitrary stale requests without a retained identity as replay-safe.

## Query and presentation

`GET /api/history` accepts optional `entity_type`, `entity_id`, `project_id`, `before` (exclusive sequence cursor), and `limit` (1–500). It returns `{schema_version, store_id, revision, events, next_before}` newest-sequence first. Deleted entities can still be queried. Legacy stores are adapted in memory, without creating `history.json`.

Task global/field/Attention/agreement viewers, milestone history and Today review/entry history all use this query interface. History reads wait for queued writes but do not publish a board state snapshot. Field aliases stay at the display seam; literal multiline user values are never interpreted as HTML. Retrieval errors are visible and do not turn failed reads into empty history.

## Export, import and backups

- **Export complete data** downloads `board-export.json` after cutover: `{schema_version: 1, data, history}`. This single readable package prevents forgetting the second file. Before cutover the existing raw `data.json` export remains available; migrate before using complete import.
- **Import complete data** accepts the complete package, requests explicit replacement confirmation, validates versions/IDs/order/summaries/pair integrity, checks the expected current state hash, backs up the old pair, then publishes the imported pair. Import is a complete replacement, **not a merge**. Stale confirmation returns 409. The imported event IDs and sequence are retained.
- Split daily/manual backups are immutable directories containing `data.json`, `history.json`, and a last-published checksum `manifest.json`. Legacy daily byte snapshots are never overwritten by cutover. Incomplete backup attempts are retained for diagnosis; the first completed retry is reused on subsequent visits. Backup failure blocks ordinary edits.
- History integrity uses a canonical semantic checksum, stable under JSON key reordering and numeric `1.0`/`1` round trips through browser JSON. Backup/journal publication checksums still protect exact stored bytes.

To relocate the board, export on the source, run the upgraded board in the destination, and import the complete package through Settings. To roll back a cutover, stop the server and restore the original pre-history `data.json`, moving the split history/journal aside rather than leaving an unmatched history file. Preserve the backup copies; do not reset personal data or prune history.

## Verification

```sh
.venv/bin/python -m unittest discover -s tests -v
node --test tests/*.test.mjs
.venv/bin/python tests/browser_server.py
```

On the isolated server, `/__tests__` runs existing DOM regressions in legacy mode. `/__tests__/history-checks.html` performs a real cutover and tests task/field/Attention/agreement, milestone/Today history and complete export/import. **Use a fresh isolated server for history checks**, since this page intentionally migrates its temporary store. Neither page should ever be served by the personal-data server.
