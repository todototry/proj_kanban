<!-- SDLC-Dir: 20261213-153706-milestone-gantt -->
<!-- Branch: main -->
# Verification

## Revision 2 — current assessment
Source: this effort's current uncommitted source/tests/docs; criteria: spec.md revision 2. The revision-1 assessment below is historical, not the current date/drag contract. All checks use isolated task data; the user's running service and personal data.json were not edited or restarted.

| Criteria / check | Evidence | Result | Verdict |
| --- | --- | --- | --- |
| A1–A10; backend and existing regressions | `.venv/bin/python -m unittest discover -s tests -v` | `Ran 128 tests … OK` | Pass |
| A4–A5, A9; calendar, placeholders, original task payload and existing logic | `node --test tests/*.test.mjs` | 77 tests, 77 pass, 0 fail | Pass |
| A1–A10; current full native DOM/actual-page regression suite | Orca browser `http://127.0.0.1:12348/__tests__`, after final drag-layout correction | `{passed:64,total:64,failed:[]}` | Pass |
| A2–A8; focused current UI scenarios | Orca browser `/__tests__/gantt-checks.html` | `{passed:9,total:9,failed:[]}`; includes stable target geometry during dragstart and dragover | Pass; cases overlap full suite |
| A2–A5; browser-level drag operations and real pointer capture | Orca browser at `/`, isolated project `browser`: whole-card drag commands into two explicit groups; mouse down/move/up on the shared bar | Both milestones reference task `doing`. Association retained Start 2026-12-08 / Due 2026-12-18. A 32px pointer move previewed and saved Start 2026-12-10 / Due 2026-12-20 in both bars; status stayed doing, parent null, Today active, retired task fields `[]`, no Dates dialog | Pass; no device-capture stubs in the mouse test |
| A7–A8; visual inspection | Populated Orca browser screenshot with task-pool columns, two milestone groups and shared dates | Familiar cards, central manager, minimal actions, date bars and Today tray render without separate date controls | Pass; 390px local scrolling also covered by actual-page test |

### Corrections found in revision 2
1. The board's `.main` dragstart listener cancelled unrelated Gantt handle drags. It now accepts only events originating in its board/Today hosts; Gantt sources stop propagation and whole cards are draggable.
2. Initially, revealing the target rail/common zone and expanding feedback text shifted milestone targets during a real browser drag, turning a previously explicit target into a common-area drop. The rail is now an overlay, the common zone reserves its space, and feedback has a fixed-height row. Tests assert target coordinates do not change; browser drag commands then associated the card with both intended groups successfully.
3. Retired task date fields are absent from current models/payloads and are rejected in old write requests. Load migration preserves original task dates, safely adopts only missing valid values, and preserves conflicts in action history. Legacy cancelled milestones become hidden records with cancellation history intact.
4. Earlier revision-1 planning-field assertions were intentionally revised to the user's new contract; the preexisting workflow/Today checks remain unchanged and pass. Initial stale-contract test failures were not production regressions.

Review remains author-performed, not independent or human approval. No cross-project feature, automatic scheduling, large-board benchmark or multi-tab optimistic locking guarantee is claimed. Final source/whitespace/git-policy checks are recorded at delivery.

Delivery checks: `git diff --check` and `node --check static/js/gantt.mjs` exit 0. The SDLC gitignore checker reports `effective: true` with no ignored required files, visible payload extras or tracked extras. Git status contains only this effort's source/tests/docs/example edits; no personal data or environment file changes. Owned browser tabs and the isolated test server are closed after verification.

## Revision 1 — historical assessment

- Checked source: base `50657a74e7467b037592a8bbbc8ee4fc32b82ffb` plus this effort's uncommitted source/tests/docs.
- Context: macOS, local Python 3.14 virtualenv, Node 24, Chrome via the web-access CDP proxy. Browser server: isolated `tests/browser_server.py --port 12347`; personal data.json was never used for writes or tests.
- Criteria source: spec.md revision 1, A1–A10. Review provenance: author review by the implementing agent, not independent or human approval.

| Criteria / check | Evidence source | Observed result | Verdict / limits |
| --- | --- | --- | --- |
| A2–A6, A9–A10; existing backend behavior | `.venv/bin/python -m unittest discover -s tests -v` | `Ran 124 tests … OK`, including 13 milestone tests | Pass; isolated files and actual ASGI routes, no new HTTP testing dependency |
| A4–A5, A7; shared task payloads and existing frontend logic | `node --test tests/*.test.mjs` | 76 tests, 76 pass, 0 fail | Pass; pure calendar/projection/gesture intent plus prior regressions |
| A1–A9; existing DOM/UI regression behavior | Chrome `/__tests__` on port 12347 | `{passed:64,total:64,failed:[]}` | Pass; includes nine Gantt cases and the actual UI/API/frame scenario with 390px layout |
| Latest planning UI and test loader | Chrome `/__tests__/gantt-checks.html` | Final observation: `{passed:9,total:9,failed:[]}` | Pass; current versioned modules, save-failure recovery, resize/association gestures, actual UI/API integration and mobile layout |
| A8; visual presentation | Screenshots of empty and populated Gantt in Chrome; final CSS offset check | Target diamond, completion bar, cutoff marker, Today tray, outcome criteria and unscheduled rows render. Final unscheduled prompt offset is 8px from its row start | Pass for observed desktop presentation; mobile local scrolling is covered by the real UI regression |
| Source syntax / whitespace | `node --check` on gantt.mjs, schedule.mjs and gantt-browser.mjs; `git diff --check` | Exit 0, no output | Pass |
| Repository policy / preservation | SDLC gitignore helper apply/check and `git status --short` | Policy effective; no env or personal data changes, no commit/push | Pass |

## Significant findings and corrections
1. Starlette's TestClient required an unavailable `httpx2` package. Rather than installing a dependency, tests exercise the actual ASGI app with a small isolated request transport. The final backend suite passes.
2. Visual inspection found the unscheduled prompt appeared at an arbitrary time-axis position. It is now explicitly positioned at the row start; the final browser observation reports offset 8px.
3. The full browser suite intentionally warms a stale unversioned workflow module. A new focused runner initially failed with `The requested module './workflow.mjs' does not provide an export named 'PRIORITIES'`. It now constructs an active import-map script from the authoritative UI response before dynamically importing tests, with visible startup errors. The existing app's versioned loader was unaffected.
4. Author review found a schedule-only PATCH of a legacy In progress task could invoke the old automatic start-record filling. Planning-only edits now skip that behavior; the added regression proves no invented started_at. Normal status entry behavior is retained.

## Freshness and limits
The complete browser run covers core behavior and responsive layout. Subsequent prompt-position/criteria/date-axis presentation edits are reviewed directly; the focused runner rechecks current planning UI separately. The final backend suite checks the legacy start-record correction; the already-running isolated browser server predates that one backend correction, whose affected edge case is covered by the fresh Python test.

Pointer gestures are tested through native DOM events with device capture stubbed for synthetic pointers, not through a real mouse/touch device. Real UI tests exercise dialogs, selection, persistence and view switching against the server. No large-board performance benchmark, multi-tab optimistic concurrency guarantee, production server restart or deployment is claimed.

Final observation supersedes the initial pending focused assessment: all nine focused cases pass after the active import-map correction. No unresolved acceptance blocker remains within the recorded local-feature scope.
