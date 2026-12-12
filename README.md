# Project board

A local, calm workspace for projects, stage questions, and today's focus. FastAPI serves native HTML/CSS/JavaScript modules; task data stays in `data.json`. No database, frontend build, or external service is required. The server listens only on localhost.

## Start

```bash
./start.sh
```

Open http://127.0.0.1:12345. Alternatively, use `just run`. Change the port with `PORT=8080 ./start.sh`. The first launch creates `.venv` and installs the Python requirements.

**After upgrading an already-running board, stop and restart the server, then refresh the browser.** The new UI needs the `/static` mount and `/api/workflow` endpoint. Existing task data does not need to be imported or migrated manually.

HTML, API responses, and static UI assets are served with `Cache-Control: no-store`. A content-versioned import map covers the entire module graph (including dependencies) and CSS, so previously cached assets cannot mix with an upgraded UI. Startup script failures appear as a visible notice rather than an empty board. Refresh older open tabs after restarting the server; no task-data reset is needed.

## Using the workspace

- **Projects:** use the tabs to switch, New project to create, and the project menu to rename or delete. Double-click rename remains available on desktop. Destructive actions require confirmation.
- **Tasks:** Backlog has two creation entries: its header plus opens a full form with required Pain/Value, and the input below its cards creates a title-only task with Enter (fill in Pain/Value later). Backlog is visible by default; the compact folder/archive switches control optional columns. On narrow screens, choose Backlog in the status selector to create a task.
- **Finding work:** search titles, notes, Attention notes, ticket links, and stage answers; combine it with a priority filter. Matching subtasks keep their parent visible for context. `/` focuses search.
- **Cards:** priority appears only as a colored left border, not repeated text. Cards show the title, Attention, due date and current-stage check tags. Completion is a thin shaded strip along the actual bottom border, with no extra percentage row. Green means on track/ahead, muted brick red means behind, and gray means dates are missing or invalid. Hover or keyboard-focus the edge for a single-line preview such as `Expected 50% · Current 60% · Δ +10pp`; positive/negative differences mean ahead/behind, and missing dates show `—`. Stress stays off cards. The top-left sun adds an unplanned task to Today; once planned, a blue-purple bottom-right Today badge replaces it and can remove the reference. Each board column scrolls independently.
- **Editing:** open a card with a click, Enter, or Space. Only the current status appears beside the title; move tasks by dragging or from their menus. Priority, Attention, and fixed-choice stage answers use visible buttons with keyboard support. Prose answers and notes support multiple lines. Data saves after a 3-second pause or on blur/change; choice buttons save immediately. History and the standard close icon live in the top-right; Save & close stays in the footer with save feedback. Both close actions commit this session's net changes to History. Retry keeps the draft. Closing is prevented if saving fails; leaving the page warns about an unfinished draft.
- **Moving:** drag to another column or use the task menu. Every status change opens a dedicated confirmation. Answer missing forward-stage questions and choose Confirm move. Cancelling writes nothing. Editing/autosaving a task never triggers a pending move.
- **Scope changes:** one amber card line means confirmation is needed; a neutral line means scope history exists. Click it to open the inline change review in Work agreement (Scope/Deliverable/Criteria, shown exactly once on the right). Actual changes require an explanation and impact/coordination result at confirmation, not at autosave or close. Follow-up work uses ordinary subtasks, which can also be created and opened from parent details. See [Scope changes and subtasks](docs/scope-change.md).
- **Subtasks:** create a subtask from a top-level Defining, In progress, Blocked or Delivering task's menu or top-right plus shortcut, immediately left of its menu. No creation-only footer row is added. Parents and children share a status; moving a parent moves its children. Moving a child to another column makes it top-level. Only one level of nesting is allowed. Make a subtask appears only for childless top-level tasks in those four stages with an available same-stage parent; existing children retain Make top-level. Same-column center drops still nest; edge drops reorder. Deleting a parent also deletes its children.
- **Today focus:** non-archived tasks and subtasks can enter independently, without changing parent relationships. References use the same status columns as the main board, including empty/hidden columns; narrow screens stack the groups. A planned subtask is directly visible in Today with a small parent-name caption, even when the board's parent is collapsed. Its parent's expand control shows how many children are in Today. A parent and its child cannot both occupy Today: explicitly confirm replacing their related entries (even if capacity checking is disabled). Sibling subtasks may each enter. Every new entry requires **Bandwidth in hours**, including when capacity checking is disabled. Settings defines daily bandwidth (default 6 hours), shared across all projects. The header shows allocated/available hours and percentage alongside the existing pending-task stress distribution. Completed entries retain allocated hours until removed; finishing Today or archiving releases allocation. Click a Today's card hours, or choose Adjust bandwidth in its menu, to edit its allocation. Over-capacity consent requires the existing Settings permission and an explicit choice. Legacy entries without hours show as unallocated, not invented estimates; old entry notes remain in review history.
- **Membership vs. status:** moving a root task between status columns preserves Today membership and updates both views. Root drops onto different Today columns require status and entry confirmations together. A subtask dropped anywhere in Today retains its original status and is displayed in that status column, rather than being blocked or detached. Dragging its Today reference back to the same board column removes the reference without detaching it. Archiving ends Today references; nesting preserves membership unless it would overlap with a related entry.
- **Reviewing:** Finish today saves a short project-level review, clears the focus collection, and closes it without completing tasks. Start again reopens it. Review history shows stored reviews and entry history.
- **Settings:** stage questions may be required or optional; this does not enable arbitrary stage skipping. Settings also contains the capacity/force controls, backup creation, and data export.

### Daily backups

The first visit each day automatically copies `data.json` to `backups/daily-YYYY-MM-DD.json`, using the server's local date. Opening the board or reading/updating state triggers the check, so a tab left open overnight is also covered on its next state request. The snapshot is taken before migrations or edits and written atomically. Refreshes and server restarts do not overwrite that day's snapshot. Backups are kept without automatic deletion; manual backups in Settings remain available separately.

If a daily backup fails (for example, disk full or directory permissions), the request fails with an error rather than silently continuing; fix the issue and retry. Days with no visits/state requests do not produce backups. These are local snapshots, not protection against losing the disk—copy `backups/` elsewhere for that.

Missing required answers for the current status are highlighted in details with a Required / 必填 hint and hover/focus popup. These are advisory: saving, editing and closing remain available; status-transition gates are unchanged.

## Workflow

The first row contains project tabs, New project, the project menu, and Settings, without an extra app heading. The second combines project statistics, compact column switches, search, and priority filtering. Narrow screens wrap those controls. Today stays in a bottom tray at all window sizes, collapsed by default unless previously expanded; click its heading/chevron or drag a task to expand it.

Task details use a compact two-column layout: properties beside all stage checks, including unanswered tags. Current checks show a field tag beside a directly editable answer (fixed choices remain buttons). Click the tag to toggle its history underneath. Other stages retain grouped chips: hover/focus previews the explanation and full value; click expands editing and history beneath the entire stage row, spanning the full checks width without rearranging sibling chips. Only one history panel opens at a time, and switching preserves all drafts. Every history table has **Timestamp / Field name / Original state / New state**, newest first, with an empty-state row when needed. Opening a check's history confirms the session's net changes and refreshes the table after saving; failed saves keep the draft and Retry feedback. Long content and history scroll locally rather than stretching the entire dialog. Small screens stack the two sections. Fixed-choice Today entry questions are buttons, not dropdowns.

Hover previews (checks, icons and progress) appear only after the pointer stays still on the control for 0.3 seconds; movement restarts the timer and leaving, clicking, scrolling or dragging cancels it. Keyboard focus still shows previews immediately. Check previews show the emphasized question and current answer, without repeating the tag name or recoloring it on hover. The entire Current tag and its history icon share this preview; live edits update its answer. Click behavior is unchanged: expanded Current checks show only the history table; Other checks show the editing field and table, without extra “edit & history” or “Saved history” headings. Click the selected tag again to collapse.

The normal path is **Backlog → Defining → In progress → Delivering → Archived**. Persisted status IDs are unchanged (`todo` represents Defining; `done` represents Delivering). Delivering remains an active follow-up stage: confirm receipt and acceptance, evaluate actual value, and record the next action before archiving.

Blocked is an optional branch from Defining or In progress, not a mandatory stage. It can return to Defining/In progress without new questions, or move to Delivering with delivery checks. Reopening work returns to In progress; archived work returns to Delivering. Other stage skipping is not allowed.

Forward moves require the destination's required questions. Leaving Backlog also requires Pain/Value. Find/Risk are optional while working, but reviewed when leaving In progress for Blocked or Delivering, even when earlier answers exist. Explicit no-findings/no-known-risk answers are valid. Backward moves do not require fresh answers. Existing answers stay with the task. Delivering confirmation displays the latest Scope/Deliverable/Criteria and Pain/Value: Verify records delivery and receipt against the definitions, Fit evaluates the original problem, and Next requires a follow-up or an explicit reason none is needed. All three are mandatory in required-guidance mode; an honest unresolved outcome is allowed.

| Stage | Questions | Default entry gate |
| --- | --- | --- |
| Backlog | Pain, Value | Both required on exit |
| Defining | Decide, Scope, Deliverable, Criteria, Who | Scope, Deliverable, Criteria |
| In progress | Ship, Find, Risk | Ship; Find/Risk reviewed on exit to Blocked/Delivering |
| Blocked | Stuck, Dependency, Follow-up | Stuck, Follow-up |
| Delivering | Verify, Fit, Next | All three |

Defining distinguishes the task's scope, final deliverable and acceptance criteria. Due date and estimated total effort are separate editable task properties, not Today's allocation. Time is no longer a task tag/gate. Legacy Keep/Done answers are copied to Value/Criteria and Check/Sent notes are combined into Verify without deleting originals or rewriting history; renamed check history includes old field names. Scope changes now have inline classification, saved drafts and explicit confirmation, without a separate popup or approval workflow. Confirmation is independent of subtasks and does not add a status gate.

Priority (Very high/High/Medium/Low), Attention (Normal/Challenge/Align/Wait/At risk), completion progress (0–100%), stress (0–10), status, and Today membership are separate concepts. Attention is a single-choice shortcut for the current main concern: Normal means no special attention; Challenge means a technical/execution difficulty; Align means an unresolved agreement or decision; Wait means an external dependency; At risk means delivery timing or acceptance goals may be missed. Wait and At risk do not automatically set Blocked. Prioritize At risk when delivery is threatened. Hover or keyboard-focus the choices or card label for explanations; card previews also include the Attention note. Storage keeps the existing `stress_type` and `block_reason` fields; the new choice is `at-risk`. Priority IDs remain backward compatible: **0=Very high, 1=High, 2=Medium (formerly Mid), 3=Low**, default Medium. Buttons and card borders share the same palette.

Every task/subtask has independently editable completion progress in details (slider and number). New/legacy unfinished tasks default to 0%; legacy Delivering/Archived tasks default to 100%. Existing percentages are preserved. Moving to Delivering sets completion to 100%, including children; setting 100% manually does not bypass workflow checks or change status. Parents do not automatically average child percentages. The percentage does not imply value confirmation or follow-up is finished.

Expected progress is a linear calendar-day estimate between start and due date, clamped to 0–100%; a 5-percentage-point tolerance prevents tiny deviations turning red. Past-due unfinished tasks with a valid schedule remain behind even within that tolerance. Missing, reversed, or same-day date ranges show neutral progress, not invented pace. This is a schedule hint, not a work-effort model. Entering In progress sets the start date if it is empty. Ticket links must use HTTP/HTTPS.

Stress appears in details with a score, band label and band-colored slider: **0–3 Low (gray-teal), 4–5 Medium (blue), 6–8 High (amber), 9–10 Very high (muted purple)**. High-stress statistics combine the last two bands (6–10). Pressure is distinct from urgency and completion.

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
| `static/js/scope.mjs` / `scope-panel.mjs` | Shared scope notice and inline change review |
| `static/js/history.mjs` | Shared four-column task history tables and ordering |
| `static/js/app.mjs` | Menus, forms and workspace coordination |
| `static/js/ui.mjs` | Small DOM, icon, dialog and menu helpers |

## Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/frontend.test.mjs tests/bandwidth.test.mjs tests/scope.test.mjs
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
| POST | `/api/tasks/{id}/scope` | Save scope notes, classify wording edits, or confirm changes |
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
