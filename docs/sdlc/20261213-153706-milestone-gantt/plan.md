<!-- SDLC-Dir: 20261213-153706-milestone-gantt -->
<!-- Branch: main -->
# Implementation plan

## Revision 2 — current implementation plan
1. Remove task planning fields and the separate date editor; render and drag started_at/deadline directly. Preserve original values, action logs and backups when removing first-version fields. Only milestone records gain show/hide state; preserve legacy cancellation as a hidden record with history.
2. Replace the flat handle-only pool with familiar status columns and cardView-based whole-card dragging. Scope the board's main-level drag handlers to its own board/Today hosts: author inspection found they currently cancel Gantt handle drags.
3. Make each entire milestone group an explicit drop target, show a named target preview, add a fixed target rail while dragging and a chooser for ambiguous common-area drops. Association never writes dates. Animate the resulting reference based on task dates; missing dates use display-only placeholders.
4. Add the central milestone manager (search, Open/Completed/All, show/hide, edit/history/delete), hide completion by default, and retain optional Mark incomplete only in secondary actions. Visibility is stored on milestones and is separate from status.
5. Revise backend/Node/browser tests for revision-2 criteria and add actual-page drag tests exercising the global board handlers. Validate real device-level drag input where available, not just synthetic isolated DOM events. Refresh verify/maintain; prior results remain historical until affected checks are rerun.

The original plan below records revision-1 implementation history; separate planning dates and the Dates dialog are superseded.

1. Record glossary, scope and acceptance criteria (A1–A10). SDLC gitignore helper reports already-current/effective; no env files or personal data changes.
2. Extend backend task schedules, milestone validation/CRUD/logging and deletion cleanup (A2–A6, A9–A10). Keep JSON locking/atomic writes and complete-state responses.
3. Add pure calendar/projection/gesture helpers and Node tests (A4–A5, A7–A8). Preserve legacy progress fallback; use planned dates when provided.
4. Add Gantt module, milestone editor/task selector/schedule dialog, drag previews and retry handling. Integrate project-local view switch and task detail fields without duplicating task workflow (A1–A9).
5. Add native browser scenarios using the isolated browser server. Run all Python and Node regressions, inspect UI with the available Orca browser, and review the diff. Record actual results/limits in verify and maintain.

## Verification
- `.venv/bin/python -m unittest discover -s tests -v`: model validation, project scoping, many-to-many references, cleanup, atomic failure, log preservation and existing regressions.
- `node --test tests/*.test.mjs`: calendar/range projection, shared references, filters, drag intents and existing frontend regressions.
- Isolated `tests/browser_server.py` and browser test harness: view switching, milestone forms, task selection, date edits, references, gestures and existing DOM tests.
- Git diff/policy review: no personal data, env files, unrelated changes, commits, pushes or deployment.

## Risks and rollback
Shared dates must not be overwritten by a stale editor; planning actions use current store state and explicit field PATCH. Incomplete/legacy dates must not fabricate a timeline. Dragging changes neither workflow nor parentage. Failed saves retain proposals. Rollback is code-only; additive JSON fields can remain without removing user data. Existing automatic/manual backups remain authoritative snapshots.
