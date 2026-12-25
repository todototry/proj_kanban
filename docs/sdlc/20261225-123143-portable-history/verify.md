# Portable history verification

## Checked work
The current working tree contains the portable-history modules, main.py integration, query UI, export/import/cutover controls, documentation and isolated tests. Existing staged project-settings work was preserved. All backend mutations used temporary DATA_PATH/BACKUP_DIR; personal data was inspected as immutable bytes and migrated only in memory/a temporary directory.

## Incremental evidence
| Step | Evidence | Result |
| --- | --- | --- |
| Baseline | Backend discovery; Node suite | 275 backend / 130 frontend passed |
| H1: event envelope | Six event tests; complete suites | 281 backend / 130 frontend passed |
| H2: current facts | Operational-state tests and history-state Node tests | 284 backend / 132 frontend passed |
| H3: storage | Eight initial fault/backup tests; complete backend suite | 292 backend passed |
| H4: migration/business | Ten initial migration tests; all suites | 302 backend / 132 frontend passed |
| H5: API/UI/portability | API roundtrip/replay tests; history-query Node tests; browser checks | Final totals below |

Final commands: `.venv/bin/python -m unittest discover -s tests -v` passed **310/310**; `node --test tests/*.test.mjs` passed **137/137**. `git diff --check` passed. The SDLC Git-ignore helper reported effective; personal history/journal patterns are ignored.

Browser evidence used Orca's embedded browser and two isolated `tests/browser_server.py` stores:
- `/__tests__` at a standard 1440×1100 desktop viewport: **117/117** existing DOM regressions passed.
- `/__tests__/history-checks.html` on a fresh store: **4/4** integration groups passed. These exercised the actual Settings cutover, global/field/Attention/agreement histories, milestone/Today histories, browser-file complete import with confirmation, exact exported event IDs/order and paired backup creation.
- Later missing-state and backup/replay hardening reused the unaffected browser happy-path evidence; their affected failure modes were refreshed in the final backend suite. Scope-history error disclosure gained `aria-expanded=true`, without changing the successful browser path.

## Findings fixed during verification
- A partial agreement test exposed eager access to absent before/current fields; guards now precede deduplication.
- Starlette's TestClient would add an unavailable httpx2 dependency. API tests instead follow the repository's dependency-free isolated ASGI-client pattern; no requirements changed.
- The first browser run's two size failures and one downstream assertion disappeared at the standard desktop viewport; no unrelated CSS/tests were weakened.
- Actual browser import exposed integral-float normalization (`1.0` → `1`) invalidating a byte-style history digest. History references now use a canonical semantic JSON digest; physical backup/journal checksums remain byte-based. Browser import then passed.
- Today bandwidth labels now use the existing field-name display seam. Boolean history values are literal text rather than omitted DOM children.
- Incomplete paired daily backups now reuse the first completed retry rather than creating another backup on every subsequent visit.
- Same mutation retries recover journaled writes without another net-change event, including after an unrelated mutation; identity reuse with a different payload returns 409.
- Missing state beside an existing history never creates example data. Missing/corrupt/mismatched history and conflicting journals fail closed.

## Personal-data dry run
Read `data.json` bytes directly, prepared the pure migration, audited every original source, published the result to a temporary directory, loaded/validated both files, and compared the personal file bytes again. No personal state/backup writes or normal-server mutations were performed.

Observed source coverage: **951 action rows + 67 Today entries + 3 reviews = 1,021 exact source records verified**. Derived leave events produce **1,076 total events**. There were no standalone legacy shifts, bandwidth rows or normalization-generated rows in this snapshot. The original pretty JSON was **359,299 bytes**; the proposed state file was **150,261 bytes**, and the history file **856,197 bytes**. History intentionally retains raw legacy evidence in addition to the event payload. The temporary pair round-tripped exactly and the personal original remained byte-identical.

## Limits and release status
Implementation and isolated verification pass H1–H5. **Live cutover is not performed.** Orca's port inspection found an existing personal-board Python process on 12345; it was not stopped or modified. The user must restart the upgraded single-worker server, refresh tabs, and explicitly choose Settings → Separate history. Never run the old writer against the migrated pair. No Git commit/push or independent-agent review was performed.

This remains a single-process, whole-JSON-file store; no claim is made about multi-writer safety or large-volume indexed-query performance. Migration preserves exact known sources, not missing history or a reconstructed full audit trail. Import is confirmed complete replacement, not merge. Event-free operations retain only their latest mutation receipt.
