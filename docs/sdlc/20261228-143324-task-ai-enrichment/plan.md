# Task AI enrichment — implementation plan

Status: Implemented on `feature/task-ai-enrichment`; real CC Switch compatibility remains unverified until an authorized synthetic test.
Updated: 2026-12-28T14:33:24+08:00
Sources: [intent.md](intent.md), [spec.md](spec.md) version 1.
Authorization: Implementation was subsequently requested. No real proxy prompt or personal task was sent, and no commit/push or personal service restart was performed.

## Approach and alternatives

Build a context-bounded task editor with a backend AI seam and the existing draft persistence path. Prefer explicit CC Switch loopback profile settings to importing provider credentials. Prefer non-streaming validated results to incremental partial JSON. Prefer in-dialog review to a chat window or automatic overwrite.

The MVP includes whole-task and single-field actions but not Today batching, full-history analysis, provider catalog import or atomic multi-tab task writes. Complete the first real protocol profile before adding more adapters; keep adapter coverage mocked until actual compatibility is verified.

## Proposed file ownership

| File | Change | Reason |
| --- | --- | --- |
| `ai_settings.py` (new) | Private config read/write, validation and sanitized projection | Keep connection data outside board state/export and provide isolated test paths. |
| `task_enrichment.py` (new) | Request/response models, field contract, context/prompt assembly and output validation | Hide enrichment rules behind a constrained interface. |
| `llm_client.py` (new) | Protocol adapters, bounded HTTP, deadlines, concurrency and redacted errors | Keep vendor/proxy details out of the task domain and UI. |
| `main.py` | Thin AI routes and startup-owned service injection | Preserve authoritative board validation and transactions; no AI network wait under LOCK. |
| `requirements.txt` | Add an async HTTP client if confirmed during implementation | Current runtime dependencies are FastAPI/Uvicorn only. |
| `static/js/ai-api.mjs` (new) | Metadata requests, cancellation and generation-specific timeouts/errors | Do not change default save timeout or publish AI output as board state. |
| `static/js/ai-settings.mjs` (new) | Global connection controls, synthetic test and setup recovery | Keep configuration distinct from project execution preferences. |
| `static/js/task-enrich.mjs` (new) | Panel state, editable diff, target selection, snapshot/session guards and pure merge helpers | Keep detail wiring small and tests focused on behavior. |
| `static/js/task-detail.mjs` | Entry hooks, current-form projection and one-step adoption into current save session | Preserve edited checks, draft retention, net log origin and navigation safeguards. |
| `static/js/app.mjs`, `static/index.html`, `static/board.css` | Settings wiring, AI panel styling and corrected privacy text | Integrate into existing native modules, no frontend build step. |
| `tests/test_task_enrichment.py`, `tests/test_ai_settings.py` (new) | Isolated routes/validation/config/adapter tests | Never mutate personal state or call real providers in CI. |
| `tests/task-enrich.test.mjs`, `tests/ai-api.test.mjs` (new) | Pure panel/merge/request tests | Cover current draft, stale results and metadata response isolation. |
| `tests/task-enrich-browser.mjs` (new), test harness wiring | DOM/accessibility/save/alignment regressions with fake AI | Test actual native editor behavior using the isolated browser server. |
| `docs/task-ai-enrichment.md` (new during implementation) | User-facing setup, privacy, limitations and recovery | Durable instructions without personal values or credentials. |

Final module names may be adjusted to existing patterns during implementation without enlarging scope.

## Ordered delivery

1. **Contract and fake provider**: implement allowlist, input bounds, output schema, authoritative before values, mode constraints and deterministic mock output. Test rejected fields and no board writes before networking.
2. **Connection seam**: implement private settings, loopback/same-origin defenses and protocol interface. Select the initial profile only after the user confirms the real protocol/model/auth source. Implement bounded async calls without task locks.
3. **Settings UI**: wire setup and candidate testing; update privacy text and keep credentials out of all browser responses. Test setup return to a dirty task without committing/discarding it.
4. **Whole-task preview**: implement current-form snapshots, bounded relationship summaries, generation state, cancellation, editable before/after rows and proposal defaults. No adoption yet until state guards pass pure tests.
5. **Adoption and field entry**: merge only selected fields, mark edited checks, schedule one existing draft save and preserve failed-save retry and net log semantics. Add single-field buttons using the same contract/panel.
6. **Regression and hardening**: legacy/split history, agreement baselines/pending, navigation races, keyboard/mobile layout, versioned imports and safe errors.
7. **Separately authorized real smoke**: synthetic connection check first. A fictional task enrichment request may follow with approval; personal content transfer requires the user's explicit generation action. Restart/refresh a personal service only when requested.

Dependency gates: step 4 can use the fake provider in parallel with connection work; step 5 depends on tested snapshot guards. This describes work ordering, not authorization to launch parallel agents.

## Verification mapping — spec v1

| Criteria | Planned evidence | Expected signal |
| --- | --- | --- |
| A2, A3, A4 | Focused backend suite `tests/test_task_enrichment.py` with injected fake adapters | Exact before values; rejected unknown/duplicate/oversized fields; empty changes valid; no task persistence calls. |
| A7, A8, A9 | `tests/test_ai_settings.py` and fake transport adapter cases | Isolated config atomicity/permissions; sanitized outputs; rejected redirects/non-loopback/cross-origin; auth/offline/protocol/model/timeout codes. |
| A2, A4, A5 | `node --test tests/task-enrich.test.mjs` | Unsaved draft inputs used; proposal selection correct; target conflicts and obsolete sessions rejected; unrelated live edits retained. |
| A2, A8 | `node --test tests/ai-api.test.mjs` | Generation cancellation/deadline behavior; no store publication; ordinary save helper unchanged. |
| A1, A5, A6, A10 | Isolated browser-server DOM checks | Setup retains dirty draft; responsive/keyboard controls; retry and close prevention; one adoption save; Action log and realignment preserved. |
| A6, A10 | `.venv/bin/python -m unittest discover -s tests -v` | Backend legacy/split/workflow/backup/export regression suite passes. |
| A5, A10 | `node --test tests/*.test.mjs` | Existing frontend suite passes, including native module contracts. |
| A9 | Authorized synthetic real-proxy test | Selected route/model returns expected fictional JSON; report actual compatibility without personal prompts. |

Use `.venv/bin/python tests/browser_server.py` and `http://127.0.0.1:12346/__tests__` for browser checks, never the normal personal board for automated mutations. All backend tests touching board behavior replace both DATA_PATH and BACKUP_DIR and restore them; config tests use an independent temporary config directory. Inject HTTP clients rather than relying on installed personal environment variables.

## Run and evidence capture

No functional test or provider call was executed in this planning round. Existing-code observations are cited in intent/spec. Before implementation verification, create run records under this effort's `runs/<run-id>/`, with commands/versions/exits and classified ignored raw evidence; write `verify.md` and `results.md` against A1–A10. Do not fabricate current passing status from a planned command.

The SDLC ignore helper was applied before artifact creation; it reported `effective: true` with no tracked extras or exposed generated artifacts. This is project-policy setup evidence, not functional feature verification. No `.env*` file was created or modified.

## Risks and recovery

- **Proxy compatibility**: enabled configuration does not prove the right route/model/auth. Keep setup unverified until synthetic testing; never silently switch protocols or supplier.
- **Hallucinated commitments**: classification is fallible. Explicit diff review, conservative proposal selection and separate questions are mandatory.
- **Slow/billed requests**: bounded deadlines/concurrency and explicit retry; cancel cannot promise no upstream charge.
- **Concurrent edits**: per-session identity and exact target comparison protect this editor; broader full-task multi-tab writes remain an acknowledged existing limitation.
- **Save/log regression**: reuse createSaveSession, preserve origin, retry identity and edited checks; test alignment changes without invoking confirmation.
- **Privacy**: loopback forwarding may be remote. Display destination warning and retain no prompt/output logs or AI settings in board exports.
- **Scope creep**: full skill history/research and batching stay deferred; no agent dispatch is part of this feature.

Rollback: disable the AI integration and remove only newly authored AI code/config wiring after review. No task/history migration is introduced, so existing task storage remains usable. Preserve personal AI config rather than deleting it automatically. Do not reset unrelated work or personal board files.

## Progress and next decision

- Intent/spec/implementation sequence: drafted in the planning round.
- Feature code: implemented per-field and whole-task auto-generating popups using whole-task context and shadow-comment prompts, visible field-selection checkboxes with stage defaults, direct per-row Apply (no result checkboxes), Questions for you, directional Refine+Regenerate with previous generated comparison, tolerant JSON extraction, English chrome with title-based content language, upstream cancellation on disconnect, and private config isolation.
- Isolated automated verification (final field + whole-task version): backend `502` tests passing; Node `150` tests passing; isolated browser checks `125/126` passing. The single browser failure is the pre-existing legacy scope draft count (`Expected 1, got 2`), reproduced on the untouched `957d6c0` baseline.
- Real CC Switch compatibility, live model call and personal deployment: not run/verified. Use **Test connection** with a synthetic prompt first; resolve protocol/model/auth against the running local proxy.
- Next decision: if stronger cross-tab atomic protection is required, revise the spec before adding a server-side guarded PATCH. Otherwise run the authorized synthetic connection test against the chosen loopback profile.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-28 | Deliver planning artifacts only; do not create runtime completion records. | User authorization is design/planning, not implementation or model access. | None |
| 2026-12-28 | Implemented the planned thin AI seam, panel and isolated tests; real proxy compatibility left explicitly unverified. | User requested implementation in a new branch/worktree; synthetic/real model calls still need explicit authorization. | feature code, tests, README, docs/task-ai-enrichment.md |
| 2026-12-28 | Added a compact title quick action with a focused title-only prompt; renamed the whole-task entry to avoid Deliverable confusion. | Title assistance should not show full-task controls or propose Deliverable; whole-task Defining defaults remain explicit and editable. | task_enrichment.py, task-enrich.mjs, task-detail.mjs, docs, browser test |
| 2026-12-28 | Superseded the inline Generate-first panel with a small auto-generating modal dialog; removed advanced controls from the UI. | User requested popup review and immediate generation instead of a complex inline panel. | task-enrich.mjs, index.html, board.css, task-detail.mjs, browser tests, README, docs/task-ai-enrichment.md |
| 2026-12-28 | Simplified to one field per popup, using whole-task context and the field shadow comment as the output format; removed whole-task entry, multi-field review and extra metadata. | User asked for the concise version where each field is improved directly and shadow comments define the best output format. | task_enrichment.py, main.py, task-enrich.mjs, task-detail.mjs, index.html, board.css, docs, tests |
| 2026-12-28 | Restored global AI improve task with selected-by-default results, checkbox beside Suggested, Questions for you, title-based content language and directional Refine+Regenerate; added disconnect cancellation and removed popup privacy copy. | Address user feedback on busy retries, boilerplate, layout, English UI, default selection, targeted regeneration and useful questions. | task_enrichment.py, main.py, ai-api.mjs, task-enrich.mjs, task-detail.mjs, index.html, board.css, docs, tests |
| 2026-12-28 | Added global field checkboxes with stage defaults, per-row direct Apply replacing result checkboxes, and tolerant JSON object extraction for prose/code fences. | Address user feedback on non-JSON failures, field selection visibility and direct write interaction. | llm_client.py, main.py, task-enrich.mjs, index.html, board.css, docs, tests |
| 2026-12-28 | English-only UI hints; top Questions for you; stacked Current/Suggested; per-field Apply+Regenerate with instruction dialog targeted to one field; Verify default selected; English model metadata with title-language field content. | Address user interface review feedback. | workflow.mjs, attention.mjs, task_enrichment.py, task-enrich.mjs, index.html, board.css, tests, docs |
| 2026-12-28 | Removed verbose popup copy, reduced spacing, widened AI popup and restored equal-height side-by-side Current/Suggested columns. | User asked for compact UI and enough width for left/right comparison. | index.html, task-enrich.mjs, board.css, docs, browser tests |
| 2026-12-28 | Tolerated harmless extra top-level/suggestion metadata and normalized optional reason/kind in task output. | User hit unsupported-fields error from provider JSON extras. | task_enrichment.py, tests, docs |
| 2026-12-28 | Filtered invalid/unselected/duplicate changes, normalized dict/question variants and added safe failure code logging after a 502 task-improve report. | Keep valid field suggestions usable across provider output variance and make 502 causes diagnosable without logging content. | task_enrichment.py, main.py, tests, docs |
| 2026-12-28 | Hardened JSON extraction for loose/fenced/prose output and added one bounded format-correction retry on unparseable success responses. | User reported `The AI did not return one JSON object` persisting. | llm_client.py, tests, docs |
