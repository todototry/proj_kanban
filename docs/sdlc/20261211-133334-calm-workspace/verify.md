<!-- SDLC-Dir: 20261211-133334-calm-workspace -->
<!-- Branch: main -->

# Verification

Date: 2026-12-11, Asia/Shanghai. Subject: the current working-tree implementation in `main.py`, `static/`, and `tests/`; no commit or deployment. Assessor: implementation author (GPT-6.1 Sol), not an independent reviewer. Criteria: `plan.md`, acceptance revision 1.

## Automated checks

| Command / check | Observed result | Verdict |
| --- | --- | --- |
| `.venv/bin/python -m unittest discover -s tests -v` | 25 tests, `OK`; includes the original save-log tests and new transition, atomic-answer, parent/child, archive, and Today-reference regressions | Pass |
| `node --test tests/frontend.test.mjs` | 20 tests; 20 pass, 0 fail; covers workflow/filter rules, captured saves, net-change commits, retry, and mutation serialization | Pass |
| `node --check` on all six `static/js/*.mjs` files | All six modules syntax checked | Pass |
| `git diff --check` | No whitespace errors | Pass |
| SDLC Git-policy apply/check | `already-current`, `effective: true`; no unexpected SDLC outputs | Pass |
| Personal-data safety | `data.json` size and nanosecond modification time matched the pre-preview snapshot | Pass |

Python regressions always replace `main.DATA_PATH` with a temporary file. Browser writes used a separate local preview with sample data and a temporary backup directory, never the personal-data server at port 12345. No runtime dependency was added.

## Browser observations

Chrome was driven through the existing local CDP proxy, using only two newly opened tabs. Preview: `http://127.0.0.1:56312`; temporary assets: `/private/var/folders/zd/dd91w1wj18nfn4tjlgt_4g800000gn/T/opencode/kanban-preview-8bjdapm1/`.

| Criteria | Observed evidence | Verdict |
| --- | --- | --- |
| AC1 | Final 1366×900 iframe: four columns, each with transparent background; neutral white cards, restrained marks, and one compact Today collection. `desktop-final.png` inspected. Adding 25 DOM-only stress cards increased board scroll content to 3860 px while Today remained within the 900 px viewport (bottom 852 px). | Pass |
| AC2 | Created/renamed/deleted a preview project; created a task from New task; created a subtask from its parent menu and saw the parent expand with focus on the new child. Searching a child retained its parent; priority filtering retained only High matches. Task history displayed seven rows with Time/Field/Original/New headers. Review history displayed both saved reviews and entry history. Backup creation returned a local backup path. | Pass |
| AC3 | DOM-level drag from In progress to Deliver opened four missing questions with zero writes. Filling and cancelling kept status/answers unchanged. Repeating and confirming sent exactly one `/move` POST, changed status to `done`, and preserved Today membership. Archiving had no stage questions and ended the Today reference. | Pass |
| AC4 | A notes edit autosaved with `record_log:false` and did not change task status; closing recorded one net-change description row. An injected local fetch failure kept the editor and changed title visible, displayed Retry, and prevented closing. Retry saved the draft; Save & close then succeeded. Opening a focused article with Enter and closing returned focus to that article. | Pass |
| AC5 | Added a task to Today without altering its status/permanent checks; dragging its reference back to the same board column removed membership without a status dialog. Re-entry created another entry; converting that planned root into a subtask through the parent dialog ended the active reference. Finish today saved a review and did not alter task statuses; Start again reopened it. Personal task data remained unchanged. | Pass |
| AC6 | Fresh 390×780 iframe: document width 390 px, one visible selected column, visible New task and card menus. Switching the status selector changed the visible column to Blocked. `mobile-final.png` inspected. Large-screen board scrolling kept Today visible; the short desktop viewport retained horizontal scrolling instead of squeezing columns. | Pass |

## Corrections and limits

- The initial close-event focus approach proved unreliable in the background test: a custom CDP script awaiting native dialog `close` timed out, although subsequent DOM/API reads showed a closed dialog and the correct single move. Focus restoration was moved to a synchronous successful-submit callback and validated by creating a second task and observing the focused `ARTICLE` with its new task ID.
- Save & close now makes the form inert while committing, so a user cannot type a newer draft while the closing save is in flight. A failed commit restores interaction and leaves the draft open.
- Drag tests used real browser DOM handlers with synthetic DragEvents, not a physical pointer drag. Narrow/large viewport checks used same-origin iframes without resizing the user's browser. No Safari/Firefox, real touch device, or formal screen-reader/contrast certification was performed.
- The preview imported the backend before the final timestamp/reconciliation cleanup; those final backend paths were checked by fresh Python regressions. Final frontend assets were reloaded for layout checks.
- The review was author-led. Aesthetic acceptance by the user remains pending; these checks do not constitute independent approval.
- Owned preview tabs were closed; the owned preview server was intentionally stopped with SIGTERM. The existing personal-data server and pre-existing browser tabs were not restarted or altered.
