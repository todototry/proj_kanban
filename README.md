# Project board

A local, calm workspace for projects, stage questions, and today's focus. FastAPI serves native HTML/CSS/JavaScript modules; task data stays in `data.json`. No database, frontend build, or external service is required. The server listens only on localhost.

## Start

```bash
./start.sh
```

Open http://127.0.0.1:12345. Alternatively, use `just run`. Change the port with `PORT=8080 ./start.sh`. The first launch creates `.venv` and installs the Python requirements.

**After upgrading an already-running board, stop and restart the server, then refresh the browser.** The new UI needs the `/static` mount and `/api/workflow` endpoint. Existing task data does not need to be imported or migrated manually.

## Using the workspace

- **Projects:** use the tabs to switch, New project to create, and the project menu to rename or delete. Double-click rename remains available on desktop. Destructive actions require confirmation.
- **Tasks:** only the Backlog column header has a creation plus. Backlog is visible by default; the compact folder/archive switches control optional columns. On narrow screens, choose Backlog in the status selector to create a task.
- **Finding work:** search titles, notes, obstacle notes, ticket links, and stage answers; combine it with a priority filter. Matching subtasks keep their parent visible for context. `/` focuses search.
- **Cards:** compact cards show a priority color strip, essential metadata, and all current-stage check tags with short value previews. Hover or focus a tag for an explicit floating explanation and full answer; click to open that check's editor. The top-left sun adds an unplanned task to Today. Once planned, only the bottom-right “Today” badge remains; click it to remove the task. Each board column scrolls independently.
- **Editing:** open a card with a click, Enter, or Space. Only the current status appears beside the title; move tasks by dragging or from their menus. Priority, obstacle type, and fixed-choice stage answers use visible buttons with keyboard support. Prose answers and notes support multiple lines. Data saves after a 3-second pause or on blur/change; choice buttons save immediately. History and the standard close icon live in the top-right; Save & close stays in the footer with save feedback. Both close actions commit this session's net changes to History. Retry keeps the draft. Closing is prevented if saving fails; leaving the page warns about an unfinished draft.
- **Moving:** drag to another column or use the task menu. Every status change opens a dedicated confirmation. Answer missing forward-stage questions and choose Confirm move. Cancelling writes nothing. Editing/autosaving a task never triggers a pending move.
- **Subtasks:** create a subtask from a top-level Input task's menu. Parents and children share a status; moving a parent moves its children. Moving a child to another column makes it top-level. Only one level of nesting is allowed. Use Make a subtask/Make top-level in the menu, or drop in the center of a same-column parent card; the preview describes the operation. Dropping near card edges reorders. Deleting a parent also deletes its children.
- **Today focus:** task references are grouped into the same status columns as the main board, not flattened or duplicated. Empty status columns stay visible, and planned tasks in a hidden Backlog column remain accessible. On narrow screens the Today groups stack vertically. Drag a root task onto the Today header to keep its original status, or choose Add to today. A drop onto a different Today column explicitly requests a status change as well; neither change is written until both confirmations succeed. Entry checks ask about capacity, conflict, and starting risk; their answers belong to that entry. Add-anyway permission lives in Settings and must be explicitly selected for each entry. Only non-archived top-level tasks can enter.
- **Membership vs. status:** moving a task between status columns within either row preserves its Today membership and updates both views. Dragging a Today card back to a board column removes it and, if needed, confirms the status change in the same operation. Archiving or nesting a planned root ends its Today reference.
- **Reviewing:** Finish today saves a short project-level review, clears the focus collection, and closes it without completing tasks. Start again reopens it. Review history shows stored reviews and entry history.
- **Settings:** stage questions may be required or optional; this does not enable arbitrary stage skipping. Settings also contains the capacity/force controls, backup creation, and data export.

### Daily backups

The first visit each day automatically copies `data.json` to `backups/daily-YYYY-MM-DD.json`, using the server's local date. Opening the board or reading/updating state triggers the check, so a tab left open overnight is also covered on its next state request. The snapshot is taken before migrations or edits and written atomically. Refreshes and server restarts do not overwrite that day's snapshot. Backups are kept without automatic deletion; manual backups in Settings remain available separately.

If a daily backup fails (for example, disk full or directory permissions), the request fails with an error rather than silently continuing; fix the issue and retry. Days with no visits/state requests do not produce backups. These are local snapshots, not protection against losing the disk—copy `backups/` elsewhere for that.

## Workflow

The first row contains project tabs, New project, the project menu, and Settings, without an extra app heading. The second combines project statistics, compact column switches, search, and priority filtering. Narrow screens wrap those controls. Today stays in a bottom tray at all window sizes, collapsed by default unless previously expanded; click its heading/chevron or drag a task to expand it.

Task details use a compact two-column layout: properties beside all stage checks, including unanswered tags. Current checks show a field tag beside a directly editable answer (fixed choices remain buttons). Click the tag to toggle its history underneath. Other stages retain grouped chips: hover/focus previews the explanation and full value; click expands editing and history beneath the entire stage row, spanning the full checks width without rearranging sibling chips. Only one history panel opens at a time, and switching preserves all drafts. Every history table has **Timestamp / Field name / Original state / New state**, newest first, with an empty-state row when needed. Opening a check's history confirms the session's net changes and refreshes the table after saving; failed saves keep the draft and Retry feedback. Long content and history scroll locally rather than stretching the entire dialog. Small screens stack the two sections. Fixed-choice Today entry questions are buttons, not dropdowns.

Expanded Current checks show only the history table; Other checks show the editing field and table, without extra “edit & history” or “Saved history” headings. Click the selected tag again to collapse.

The normal path is **Backlog → Input → In progress → Deliver → Archived**.

Blocked is an optional branch from Input or In progress, not a mandatory stage. It can return to Input/In progress without new questions, or move to Deliver with delivery checks. Reopening completed work returns to In progress; archived work returns to Deliver. Other stage skipping is not allowed.

Forward moves require the destination's questions. Leaving Backlog also requires Pain/Keep. Backward moves do not require fresh answers. Existing answers stay with the task.

| Stage | Questions |
| --- | --- |
| Backlog | Pain, Keep |
| Input | Decide, Scope, Done, Time, Who |
| In progress | Ship, Find, Risk |
| Blocked | Stuck, Wait, When |
| Deliver | Check, Sent, Fit, Next |

Priority (High/Mid/Low), obstacle type (Normal/Challenge/Align/Wait), stress (0–10), status, and Today membership are separate concepts. Entering In progress sets the start date if it is empty. Ticket links must use HTTP/HTTPS.

## Code layout

| File | Responsibility |
| --- | --- |
| `main.py` | Validation, authoritative workflow graph, API, atomic JSON writes |
| `static/index.html` | Workspace and accessible dialog shells |
| `static/board.css` | Neutral visual system and responsive layouts |
| `static/js/api.mjs` | HTTP and serialized state mutations |
| `static/js/workflow.mjs` | Questions, server-rule interpretation, filters and sorting |
| `static/js/board.mjs` | Cards, Today collection, drag previews |
| `static/js/check-tooltip.mjs` | Shared top-layer check previews, hover/focus and dismissal |
| `static/js/task-detail.mjs` | Draft sessions, autosave and explicit log commits |
| `static/js/history.mjs` | Shared four-column task history tables and ordering |
| `static/js/app.mjs` | Menus, forms and workspace coordination |
| `static/js/ui.mjs` | Small DOM, icon, dialog and menu helpers |

## Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/frontend.test.mjs
```

Node is needed only for these frontend tests, not to run the board. Python regressions use temporary JSON files, not personal task data. Frontend tests cover workflow/filter behavior, Today grouping and drag intentions, fixed-choice answers, save snapshots, failed-save recovery, and write serialization.

For native DOM regressions and safe manual browser checks:

```bash
.venv/bin/python tests/browser_server.py
```

Open http://127.0.0.1:12346/__tests__ for the automated browser results. Open http://127.0.0.1:12346/ to test real mouse dragging and responsive layouts. This server creates isolated temporary task data and never reads or writes personal `data.json`.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/state` | All project/task data |
| GET | `/api/workflow` | Authoritative transition graph and question IDs |
| POST / PATCH / DELETE | `/api/projects[/{id}]` | Create, rename, delete projects |
| POST / PATCH / DELETE | `/api/tasks[/{id}]` | Create, edit, delete tasks |
| POST | `/api/tasks/{id}/move?new_status=&parent_id=&index=` | Move/nest/reorder; optional `{checks}` is validated atomically |
| POST | `/api/tasks/{id}/plate` | Enter Today; supports entry answers, explicit force, optional status/checks |
| POST | `/api/tasks/{id}/unplate` | Leave Today; optional status/checks are applied atomically |
| POST | `/api/projects/{id}/plate/close` | Save review and clear/close Today |
| POST | `/api/projects/{id}/plate/open` | Reopen Today |
| PATCH | `/api/settings` | Update guidance and Today checks |
| GET | `/api/stats?project_id=` | Open-task and stress statistics |
| POST | `/api/backup` | Write a local backup |
| GET | `/api/export` | Download task data |

State-changing API responses return the complete state. Backup returns its relative file path. Interactive API docs are at `/docs`. Status keys remain `backlog`, `todo`, `doing`, `blocked`, `done`, `archived`; existing IDs and task schemas are preserved.

`data.json`, `backups/`, `.venv/`, and `.env*` are not tracked. First launch copies `data.example.json` only when personal data does not already exist.
