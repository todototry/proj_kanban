# Portable history completion

## Outcome
The five planned implementation stages are complete and verified in isolation. The board now supports readable separate current-state/history files, one portable event envelope and on-demand query interface, source-audited explicit migration, recoverable pair publication, immutable paired backups and complete readable export/import. See [feature guide](../../portable-history.md) and [verification](verify.md).

## Decisions retained
- Keep legacy stores compatible until an explicit Settings cutover; no hidden personal-data migration on opening the board.
- Use data.json/history.json with a recoverable journal rather than introducing a database or external dependency.
- Use a single readable board-export.json package for relocation, avoiding accidental omission of the second layer; backup directories keep the two physical files and a checksum manifest.
- Preserve raw legacy values, unknown times and source positions; do not reverse-parse old strings or prune history. Keep bounded operational facts separate from event data.
- Maintain current net-session logging and retired dependency-noise rules. This is business history, not event sourcing or comprehensive auditing.
- Import is explicit complete replacement with validation, stale-state guard and pre-import backup. No implicit merge or environment setup.

## Remaining operational action
Restart the existing personal server on 12345 to pick up the code, refresh open tabs, then choose **Settings → Separate history**. The migration creates a pre-history backup and reports the event/source counts. Until that explicit cutover the personal data remains in its original supported format. Do not run old/new writers simultaneously; backups and history must move as a complete pair.

## Audit
Final backend 310/310 and frontend 137/137 passed; browser baseline 117/117 and history integration 4/4 passed. Git-ignore and diff checks passed. Personal-data in-memory/temp-directory rehearsal verified all 1,021 source records and 1,076 events without changing the original bytes. Unrelated staged work remains intact. No commit, push, production-server restart, live cutover or claimed independent review.
