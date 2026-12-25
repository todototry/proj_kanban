# Repository instructions

## Run and verify
- Run commands from the repository root. This is FastAPI plus native browser `.mjs` modules; there is no npm install, frontend build, database, or external service setup.
- `./start.sh` (or `just run`) serves `main:app` on `127.0.0.1:12345`; override with `PORT=8080 ./start.sh`. It installs requirements only if `.venv/bin/uvicorn` is missing, so dependency changes require `.venv/bin/pip install -r requirements.txt` explicitly.
- For test-only setup without starting the personal board: `python3 -m venv .venv`, then `.venv/bin/pip install -r requirements.txt`.
- Backend suite: `.venv/bin/python -m unittest discover -s tests -v`.
- Focus one backend file: `.venv/bin/python -m unittest discover -s tests -p 'test_statuses.py' -v`; focus one method: `.venv/bin/python -m unittest discover -s tests -p 'test_statuses.py' -k test_api_exposes_only_canonical_stages -v`.
- Frontend suite: `node --test tests/*.test.mjs`; focus with `node --test --test-name-pattern='normal delivery' tests/frontend.test.mjs`. Node is required only for these tests, not the app.
- DOM/manual checks: `.venv/bin/python tests/browser_server.py` (optional `--port`). Use `http://127.0.0.1:12346/__tests__` for DOM regressions, `/__tests__/gantt-checks.html` for focused Gantt checks, and `/` for manual interaction. The `*-browser.mjs` files run in the browser, not the Node suite.

## Protect local data
- `data.json` and `backups/` are personal, ignored state. Never reset them or use the normal server for automated mutations; use `tests/browser_server.py` instead.
- After explicit Settings → Separate history, `history.json` is also personal/ignored state. Never initialize a missing history for a split board, copy only one file, or delete `.pending-transaction.json` as a repair. `json_store.py` recovers the pair before reads/writes/backups. Migration/import run under the existing LOCK and create complete pre-operation backups.
- Backend tests replace **both** `main.DATA_PATH` and `main.BACKUP_DIR` with temporary paths and restore them in teardown. Follow that pattern: state reads can create a daily backup and persist migrations, not merely read a file.
- Keep writes inside the existing `LOCK`-protected transactions and `save_unlocked()` atomic replacement path. The lock is process-local: do not run multiple Uvicorn workers against the same JSON store.
- Daily backups preserve pre-migration bytes, are not overwritten on subsequent visits, and fail the request if backup creation fails. Do not bypass that failure or prune backups automatically.
- `.env*` must remain ignored; do not create, modify, or commit credential-bearing environment files in this repository.

## Wiring and compatibility
- `main.py` owns validation, migrations, workflow gates and API transactions. `static/js/app.mjs` wires the workspace; `task-detail.mjs` owns draft/autosave sessions; `schedule.mjs` holds pure scheduling rules consumed by `gantt.mjs`. Consult `CONTEXT.md` for domain distinctions and the feature docs under `docs/` before changing behavior.
- `history_store.py` owns portable events/adapters/queries; `history_migration.py` owns source-preserving migration and transaction collection; `json_store.py` owns two-file publication and recovery. Preserve legacy-mode tests, and use isolated split-store tests for new behavior. `/api/state` must not embed historical arrays after cutover; all UI history reads use `createStore().history()`. Migration/import return metadata, so use `createStore().command()` rather than publishing them as state snapshots.
- `/api/workflow` is the authoritative transition graph. Keep frontend interpretation in `static/js/workflow.mjs` consistent with server rules rather than inventing a second gate system.
- Current persisted/API status IDs are `backlog`, `defining`, `in_progress`, `blocked`, `delivering`, `archived`. `todo`/`doing`/`done` are legacy aliases migrated on load. Some README paragraphs still claim the old IDs are current; trust `Status`, `LEGACY_TASK_STATUSES` and `tests/test_statuses.py` instead.
- UI vocabulary differs from storage: Today uses `plate`; Decide uses the `class` check. Attention uses one `attention_action` category (including `at_risk`) and `attention_note`; preserve synchronized `stress_type`/`block_reason` compatibility mirrors at the server seam and interpret old snapshots through `attention.mjs`. Unknown legacy categories and retired flagged `delivery_risk` become At Risk; do not recreate a separate risk field or duplicate alias logs.
- Ownership, workflow status, completion percentage and Today membership are independent. Parent/child status synchronization is explicit (`update_subtasks`), not automatic; 100% progress alone is not delivery. Milestones reference existing tasks and schedules rather than copying them.
- Route state mutations through `createStore().mutate()` in `static/js/api.mjs`: it snapshots payloads at enqueue time and serializes writes because responses replace the complete state. Bypassing the queue can publish stale state. Backup/export responses are exceptions, not store snapshots.
- Autosaving task drafts is separate from committing the session's net Action log changes. Preserve failed-save drafts and close prevention in `task-detail.mjs`; do not turn edits into pending status moves.
- `main.ui_html()` generates the content-versioned import map for the whole module graph and CSS. Preserve its matching HTML entry markers and special tooltip import alias; versioning only `app.mjs` is insufficient. Keep no-store headers, and restart the server plus refresh open tabs after upgrades.
