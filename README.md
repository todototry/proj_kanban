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

- **Communication planning:** switch **Board / Gantt / Stakeholders / Meetings**. Stakeholders and Meetings reuse Board's status columns, task cards, drag-and-drop and column controls, with top person or meeting-type filters. Selecting people in Stakeholders adds each selected person's name, role and two-line communication-note preview to their task cards; hover/focus shows the full note, and clicking opens details. Board, Meetings and Today cards stay unchanged. Use the project menu's **Manage stakeholders / Manage meetings** pages for catalog creation, editing and deletion. Task details also offer a small, muted **＋** at the right edge of each communication heading: management overlays the still-open details and synchronizes catalog changes without losing drafts. New projects start with four editable meeting types: **Project weekly / Technical review / Business alignment / 1:1**; existing catalogs and deliberate deletions are preserved. Task details have horizontal multi-select tags under **Communication**, before Notes, with per-person notes and optional roles. **Filter** opens shared filters on demand; selections remain as removable chips across views. No global role filter, dropdowns or inline catalog creation appear in task communication, and there is no saved-filter feature. Associations do not replace Who, inherit between parents/children or affect workflow gates. See [Stakeholders and meetings](docs/collaboration.md).
- **Selection visibility:** selected communication tags, people/meeting lists and task choices use a dark fill and white text; selected tags/choices also show a checkmark. Priority and Decide retain their existing color families using darker shades for selection. Hover remains distinct from selection; the overall palette is unchanged.

- **Milestone planning:** switch **Board / Gantt** within the current project. The **Milestones / tasks** header has separate **Manage** and **＋** actions; Manage also supports creation. Click a milestone information block to show/hide its tasks without hiding its basic information. Its upper-right **Settings** combines task selection, editing, completion, visibility, history and inline deletion confirmation in one content layer. Tasks sort by status then Start date, with indented children directly below their parent. Child dates automatically update the parent's earliest-start/latest-due envelope; parent summary bars are read-only. Drag task labels to **Independent schedule** to remove only their source milestone reference—no row × or manual reorder arrows. Task pool still supports association-only whole-card drops, and shared references retain one task and schedule. Undated tasks use honest placeholders; bars edit the original task dates. Completion hides milestones by default, without changing their tasks. See [Milestone planning and Gantt](docs/milestone-planning.md).
- **Projects:** use the tabs to switch, New project to create, and the project menu to rename or delete. Drag tabs to reorder; the insertion line shows where to drop. The order is saved in `data.json` and survives refresh/restart without switching the active project. Keyboard: focus a tab and use Alt + Left/Right. Double-click rename remains available on desktop. Destructive actions require confirmation.
- **Task dependencies:** in Gantt, drag a predecessor's right finish dot to a waiting task's left start dot, or click the two dots in that order. Arrows point into the waiting task; multiple incoming links are separated and date conflicts use dashed red lines with solid arrowheads. Hover a task or hover/focus a line to highlight its relationship. **Dependencies** opens a searchable multi-select picker for off-screen tasks too. Escape or an invalid drop saves nothing. Overlapping schedules move after the latest predecessor finish, preserving duration; removing links does not pull dates backward. Dependency operations do not add history entries; old link-operation and dependency-scheduling explanation entries are cleaned on load, without changing links, dates or other history.
- **Tasks:** Backlog has two creation entries: its header plus opens a full form with required Pain/Value, and the input below its cards creates a title-only task with Enter (fill in Pain/Value later). Backlog is visible by default; the compact folder/archive switches control optional columns. On narrow screens, choose Backlog in the status selector to create a task.
- **Compact filters:** Filter expands one full-width inline row above the board, without covering task cards: Priority → Stress level → Attention → Scope state → Meeting types. Meeting tags remain multi-select and scroll horizontally; narrow screens scroll the row rather than wrapping it. Changes apply immediately and keep the row open, including when working elsewhere on the board. The toolbar shows two removable conditions, with the rest under **+N**, and Filter shows the active condition count (including search). Click Filter again or press Escape to collapse the row without clearing selections; clicking outside closes the **+N** popover. **Clear filters** resets all conditions.
- **Finding work:** search titles, notes, Attention notes, ticket links, and stage answers; combine it with priority, stress, Attention and Scope filters. Stress uses the existing bands (0–3, 4–5, 6–8, 9–10), plus High stress (6–10). For example, combine High stress and Unclear to find concerns worth clarifying first. Filters apply to the current project's board and Today across workflow statuses; matching subtasks keep their parent visible for context and expand automatically. Clear filters resets every filter. Stress summaries and bandwidth still describe the full workload, not just filtered cards. `/` focuses search.
- **Cards:** priority appears only as a colored left border, not repeated text. Cards show the title, Attention, due date and current-stage check tags. Completion is a thin shaded strip along the actual bottom border, with no extra percentage row. Green means on track/ahead, muted brick red means behind, and gray means dates are missing or invalid. Hover or keyboard-focus the edge for a single-line preview such as `Expected 50% · Current 60% · Δ +10pp`; positive/negative differences mean ahead/behind, and missing dates show `—`. Stress stays off cards. The top-left sun adds an unplanned task to Today; once planned, a blue-purple bottom-right Today badge replaces it and can remove the reference. Each board column scrolls independently.
- **Editing:** open a card with a click, Enter, or Space. Only the current status appears beside the title; move tasks by dragging or from their menus. Associated milestone links appear directly below the title, to the right of Add/Remove from today; clicking one saves/closes the task and opens that milestone's actions in Gantt, including hidden/completed milestones. Task details have no Delete task action; deletion remains in task menus. Priority, Attention, and fixed-choice stage answers use visible buttons with keyboard support. Prose answers and notes support multiple lines. Data saves after a 3-second pause or on blur/change; choice buttons save immediately. History and the standard close icon live in the top-right; Save & close stays in the footer with save feedback. Both close actions commit this session's net changes to History. Retry keeps the draft. Closing is prevented if saving fails; leaving the page warns about an unfinished draft.
- **Moving:** drag to another column or use the task menu. Every status change opens a dedicated confirmation. Answer missing forward-stage questions and choose Confirm move. Cancelling writes nothing. Editing/autosaving a task never triggers a pending move.
- **Work agreement changes:** Decide/Who/Scope/Deliverable/Criteria share one comparison baseline and one pending change across autosaves. The highlighted agreement offers Re-align after saved changes: view differences, consider Goal/Cost/Consensus/Next, and optionally write one note. Record alignment stores the reflection; Later preserves the marker and autosaved draft. This is not approval and never blocks normal task operations. History uses the five tags' Action log rows and retains associated reflection records, including unresolved consensus. Follow-up work uses ordinary subtasks: input-style rows open their details, and the final blank row creates a subtask with Enter, without an Add button. See [Work agreement changes and subtasks](docs/scope-change.md).
- **Subtasks:** create a subtask from a top-level Defining, In progress, Blocked or Delivering task's details, menu or top-right plus shortcut. New children inherit the parent's current status at creation unless an API caller explicitly chooses another stage. Progress remains independent: it defaults to 0%, or 100% for Delivering. Parent relationships describe ownership, not shared status: moving, delivering, reopening or archiving a task does not automatically change its family members. Parent move confirmations offer **Also update subtasks**, unchecked by default, with affected titles and source/target statuses. Selecting it requires each child's own valid transition and checks, never copies parent answers, and saves the entire family atomically; an invalid child blocks the whole move with its name. Children already in the target stage stay untouched. This also works for parent moves into/out of Today, without saving before the final confirmation. Child moves never change the parent. A child's heading offers Mark delivered / Reopen through the normal confirmation and checks; details offer the same actions. Parents show a derived completed/total summary (Delivering or Archived counts as completed, a manual 100% does not). All children delivered prompts overall parent review; delivering a parent with unfinished children and reopening a child under a delivered/archived parent show nonblocking reminders. Children stay under the parent's expand control across stages, with independent status labels; children in another column also have a reference card naming their parent. Only explicit Make top-level removes ownership. Root same-column center drops can still nest; child drops only move/reorder, never implicitly reparent. Make a subtask can select a supported parent in another stage without changing either status. Only one nesting level is allowed. Deleting a parent still deletes its children.
- **Today focus:** non-archived tasks and subtasks can enter independently, without changing parent relationships. References use the same status columns as the main board, including empty/hidden columns; narrow screens stack the groups. A planned subtask is directly visible in Today with a small parent-name caption, even when the board's parent is collapsed. Its parent's expand control shows how many children are in Today. A parent and its child cannot both occupy Today: explicitly confirm replacing their related entries (even if capacity checking is disabled). Sibling subtasks may each enter. Every new entry requires **Bandwidth in hours**, including when capacity checking is disabled. Settings defines daily bandwidth (default 6 hours), shared across all projects. The header shows allocated/available hours and percentage alongside the existing pending-task stress distribution. Completed entries retain allocated hours until removed; finishing Today or archiving releases allocation. Click a Today's card hours, or choose Adjust bandwidth in its menu, to edit its allocation. Over-capacity consent requires the existing Settings permission and an explicit choice. Legacy entries without hours show as unallocated, not invented estimates; old entry notes remain in review history.
- **Membership vs. status:** moving any task between board status columns preserves ownership and Today membership and updates both views. Root drops onto different Today columns require status and entry confirmations together. A subtask dropped anywhere in Today retains its original status and is displayed in that status column. Dragging its Today reference back to a board column removes that reference; a different target stage changes only that subtask after confirmation. Archiving ends only that task's Today references, not its children's. Nesting preserves membership unless it would overlap with a related entry.
- **Reviewing:** Finish today saves a short project-level review, clears the focus collection, and closes it without completing tasks. Start again reopens it. Review history shows stored reviews and entry history.
- **Temporary Today size:** drag the top edge of Today focus upward to enlarge it (downward to shrink). The board retains some visible space and Today cards scroll within the tray. Double-click the edge to restore the default; keyboard users can focus it and use ↑ / ↓ or Home to reset. Height is not saved and resets on refresh.
- **Settings:** stage questions may be required or optional; this does not enable arbitrary stage skipping. Settings also contains the capacity/force controls, backup creation, and data export.

### Compact move confirmations

Move dialogs use English UI copy and show the task title, source/target statuses, required checks and only relevant short reminders. Check explanations remain available on label hover. Delivery references and subtask previews start collapsed; **Also update subtasks** stays unchecked, and selecting it reveals each affected child's required checks. Workflow validation and atomic saving are unchanged.

### Daily backups

The first visit each day automatically copies `data.json` to `backups/daily-YYYY-MM-DD.json`, using the server's local date. Opening the board or reading/updating state triggers the check, so a tab left open overnight is also covered on its next state request. The snapshot is taken before migrations or edits and written atomically. Refreshes and server restarts do not overwrite that day's snapshot. Backups are kept without automatic deletion; manual backups in Settings remain available separately.

If a daily backup fails (for example, disk full or directory permissions), the request fails with an error rather than silently continuing; fix the issue and retry. Days with no visits/state requests do not produce backups. These are local snapshots, not protection against losing the disk—copy `backups/` elsewhere for that.

Cards show only current-stage checks, with the existing missing-requirement markers. Task details additionally flag all missing checks from earlier normal stages, and missing Work agreement fields in every status. Red tags/inputs and an asterisk identify gaps; filling an answer clears its gap marker immediately. These are advisory: saving, editing and closing remain available; status-transition gates are separate.

## Workflow

Approach belongs only to In progress, not Defining or Work agreement. It describes the current execution path and first experiment or validation; like Ship, it is required in In progress and on forward entry in required-guidance mode. Existing drafts can still be saved and closed, and approach edits use ordinary check history without triggering agreement realignment.

The detail checks column is ordered **Work agreement → Current checks → Other checks → Subtasks**. All five agreement fields (Decide, Who, Scope, Deliverable, Criteria) are always visible and flag missing answers in every status, including Backlog, Blocked and Archived. Defining's Current checks summarize those fields and focus their existing editors; other stages retain directly editable current checks. Every earlier normal-stage check flags a missing answer, including Find/Risk after In progress. Current-stage optional checks and future-stage empty checks are not gaps, except for the universal agreement fields. No extra agreement-gap summary is added. Board and Today cards keep only current-stage tags without readiness counts or missing-field summary text. Decide uses three colored choices (Idea, Suggestion, Decided work); Who uses one text input.

The first row contains project tabs, New project, the project menu, and Settings, without an extra app heading. The second combines project statistics, compact column switches, search, and priority/stress/Attention/Scope filtering. Scope offers Awaiting alignment, Alignment recorded, Changes / history, and No changes / history across Scope, Deliverable and Criteria. Recorded alignment means a saved review, not guaranteed stakeholder consent; new pending changes take precedence over past records. Narrow screens wrap those controls; mobile retains a column switcher, not a global status filter. Today stays in a bottom tray at all window sizes, collapsed by default unless previously expanded; click its heading/chevron or drag a task to expand it.

Task details use a compact two-column layout: properties beside all stage checks, including unanswered tags. Current checks show a field tag beside a directly editable answer (fixed choices remain buttons). Click the tag to toggle its history underneath. Other stages retain grouped chips: hover/focus previews the explanation and full value; click expands editing and history beneath the entire stage row, spanning the full checks width without rearranging sibling chips. Only one history panel opens at a time, and switching preserves all drafts. Every history table has **Timestamp / Field name / Original state / New state**, newest first, with an empty-state row when needed. Opening a check's history confirms the session's net changes and refreshes the table after saving; failed saves keep the draft and Retry feedback. Long content and history scroll locally rather than stretching the entire dialog. Small screens stack the two sections. Fixed-choice Today entry questions are buttons, not dropdowns.

Hover previews (checks, icons and progress) appear only after the pointer stays still on the control for 0.3 seconds; movement restarts the timer and leaving, clicking, scrolling or dragging cancels it. Keyboard focus still shows previews immediately. Tooltips show a normal-weight question or explanation, a divider, then a bold answer. Attention uses the same layout, with its explanation above the selected label and note. Check previews omit required-stage and save/close instructions, without repeating the tag name or recoloring it on hover. The entire Current tag and its history icon share this preview; live edits update its answer. Card Next Action Notes retain their small font and use bold weight. Click behavior is unchanged: expanded Current checks show only the history table; Other checks show the editing field and table, without extra “edit & history” or “Saved history” headings. Click the selected tag again to collapse.

The normal path is **Backlog → Defining → In progress → Delivering**, with adjacent forward/backward moves. Archived is a separate storage status entered from Delivering. Persisted status IDs are unchanged (`todo` represents Defining; `done` represents Delivering). Delivering remains an active follow-up stage: confirm receipt and acceptance, evaluate actual value, and record the next action before archiving.

Blocked is an optional pause available from Defining, In progress, Delivering or Archived, not a step in the normal sequence. Backlog cannot enter Blocked: Work agreement is not yet defined, so the task goal is not clear. Move to Defining and clarify its five agreement fields first; attempted Backlog-to-Blocked drops and API requests explain this, even in optional-guidance mode. Blocked can return to Backlog/Defining/In progress without new questions, or move to Delivering with delivery checks. Detail guidance follows the source stage recorded in status history, plus Blocked's own checks; it never treats Blocked checks as a prerequisite for later normal stages. Archived details check the source stage and earlier stages without adding archive questions. Legacy archives without history use Delivering (the only supported archive entry); legacy Blocked tasks without history do not invent a source stage. Moving backwards preserves all answers and recalculates detail guidance for the lower stage. Reopening work returns to In progress; archived work returns to Delivering. Other stage skipping is not allowed.

Forward moves normally require the destination's required questions. Leaving Backlog also requires Pain/Value; leaving Defining requires all five agreement fields. Find/Risk are optional while working, but reviewed when leaving In progress for Blocked or Delivering, even when earlier answers exist. Explicit no-findings/no-known-risk answers are valid. Backward moves do not require fresh answers. Existing answers stay with the task. Delivering is an exception: execution is complete, but Verify/Fit/Next may still be drafted in this stage. Before moving from Delivering to Archived, all three are required in required-guidance mode; hover mode bypasses mandatory checks. Delivery and archive confirmations display the latest agreement and Pain/Value. Verify records delivery and receipt, Fit evaluates the original problem, and Next records follow-up or explains why none is needed. Checks validate supplied reflections, not external approval; honest unresolved outcomes remain allowed.

Task status values match the stage names: `backlog`, `defining`, `in_progress`, `blocked`, `delivering`, `archived`. On loading older data, `todo`/`doing`/`done` and task status-history values migrate to the new names without changing existing percentages, relationships or history dates. Backups retain their original bytes; restored older data migrates on load. Delivering counts as done for task statistics, overdue detection, Today pressure and Gantt execution progress; Archived means acceptance is finished and the task is closed.

| Stage | Questions | Default entry gate |
| --- | --- | --- |
| Backlog | Pain, Value | Both required on exit |
| Defining | Decide, Scope, Deliverable, Criteria, Who | All five |
| In progress | Ship, Approach, Find, Risk | Ship and Approach; Find/Risk reviewed on exit to Blocked/Delivering |
| Blocked | Stuck, Dependency, Follow-up | All three |
| Delivering | Verify, Fit, Next | All three on exit to Archived, not on entry |

Defining distinguishes the task's scope, final deliverable and acceptance criteria. Due date and estimated total effort are separate editable task properties, not Today's allocation. Time is no longer a task tag/gate. Legacy Keep/Done answers are copied to Value/Criteria and Check/Sent notes are combined into Verify without deleting originals or rewriting history; renamed check history includes old field names. Changes to any agreement field offer optional inline reflection with saved drafts and persistent action-log history, without classification, approval or a status gate. Reflection is independent of subtasks.

Priority (Very high/High/Medium/Low), Attention (Normal/Challenge/Unclear/Align/Wait/At risk), completion progress (0–100%), stress (0–10), status, and Today membership are separate concepts. Attention is a single-choice shortcut for the current main concern: Normal means no special attention; Challenge means a technical/execution difficulty; Unclear means requirements, expected outcomes or understanding need clarification; Align means an unresolved agreement or decision with others; Wait means an external dependency; At risk means delivery timing or acceptance goals may be missed. Attention does not automatically change workflow status. Prioritize At risk when delivery is threatened. Hover or keyboard-focus the choices or card label for explanations; card previews also include the Attention note. Storage keeps the existing `stress_type` and `block_reason` fields, including `unclear` and `at-risk`. Priority IDs remain backward compatible: **0=Very high, 1=High, 2=Medium (formerly Mid), 3=Low**, default Medium. Buttons and card borders share the same palette.

Every task/subtask has independently editable completion progress in details (slider and number). New/legacy unfinished tasks default to 0%; legacy Delivering/Archived tasks default to 100%. Existing percentages are preserved. Moving to Delivering sets only that task's completion to 100%; setting 100% manually does not bypass workflow checks or change status. Reopening does not rewrite the saved percentage or the parent's status. Parents do not automatically average child percentages. The percentage does not imply value confirmation or follow-up is finished.

Expected progress is a linear calendar-day estimate over the task's Start date / Due date, clamped to 0–100%; a 5-percentage-point tolerance prevents tiny deviations turning red. Past-due unfinished tasks with a valid schedule remain behind even within that tolerance. Missing, reversed, or same-day date ranges show neutral progress, not invented pace. Board and Gantt use the same dates. Entering In progress sets Start date if it is empty; editing only Due date does not invent a start. Date changes reject newly reversed ranges while unrelated edits to legacy reversed ranges remain available. Ticket links must use HTTP/HTTPS.

Stress appears in details with a score, band label and band-colored slider: **0–3 Low (gray-teal), 4–5 Medium (blue), 6–8 High (amber), 9–10 Very high (muted purple)**. Hover or focus the Stress label for these score ranges. Stage-header bar previews show only the total and four compact bars with counts and percentages, without score ranges or average explanations. High-stress statistics combine the last two bands (6–10). Pressure is distinct from urgency and completion.

## Code layout

| File | Responsibility |
| --- | --- |
| `main.py` | Validation, authoritative workflow graph, API, atomic JSON writes |
| `static/index.html` | Workspace and accessible dialog shells |
| `static/board.css` | Neutral visual system and responsive layouts |
| `static/js/api.mjs` | HTTP and serialized state mutations |
| `static/js/project-tabs.mjs` | Project tab drag/keyboard ordering and insertion previews |
| `static/js/workflow.mjs` | Questions, server-rule interpretation, filters and sorting |
| `static/js/board.mjs` | Cards, Today collection, drag previews |
| `static/js/check-tooltip.mjs` | Shared top-layer check previews, hover/focus and dismissal |
| `static/js/task-detail.mjs` | Draft sessions, autosave and explicit log commits |
| `static/js/collaboration.mjs` | Pure stakeholder/meeting-scene projections and role labels |
| `static/js/collaboration-editor.mjs` | Collaboration fields inside the existing task draft |
| `static/js/catalog-manager.mjs` | Project-level stakeholder and meeting-type management pages |
| `static/js/scope.mjs` / `scope-panel.mjs` | Shared agreement notice, optional alignment reflection and history |
| `static/js/history.mjs` | Shared four-column Action log tables, ordering and agreement-only filtering |
| `static/js/app.mjs` | Menus, forms and workspace coordination |
| `static/js/schedule.mjs` | Pure calendar, schedule, reference projection and timing-risk rules |
| `static/js/gantt.mjs` | Project-local timeline, task-pool cards, milestone display manager and association/date gestures |
| `static/js/ui.mjs` | Small DOM, icon, dialog and menu helpers |

## Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

Node is needed only for these frontend tests, not to run the board. Python regressions use temporary JSON files, not personal task data. Frontend tests cover workflow/filter behavior, Today grouping and drag intentions, fixed-choice answers, save snapshots, failed-save recovery, and write serialization.

For native DOM regressions and safe manual browser checks:

```bash
.venv/bin/python tests/browser_server.py
```

Open http://127.0.0.1:12346/__tests__ for the automated browser results. Open http://127.0.0.1:12346/ to test real mouse dragging and responsive layouts. This server creates isolated temporary task data and never reads or writes personal `data.json`.

For focused milestone/Gantt browser checks, open http://127.0.0.1:12346/__tests__/gantt-checks.html on that same isolated server.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/state` | All project/task data |
| GET | `/api/workflow` | Authoritative transition graph and question IDs |
| POST / PATCH / DELETE | `/api/projects[/{id}]` | Create, rename, delete projects |
| POST | `/api/projects/{id}/collaboration/{kind}` | Create a stakeholder or meeting scene |
| PATCH / DELETE | `/api/projects/{id}/collaboration/{kind}/{item_id}` | Edit a catalog item or delete and unlink it (`kind`: `stakeholders` / `scenes`) |
| POST | `/api/projects/{id}/move` | Reorder a project with `{index}` (zero-based final position) |
| POST / PATCH / DELETE | `/api/tasks[/{id}]` | Create, edit, delete tasks |
| PUT | `/api/tasks/{id}/dependencies` | Save project-local predecessor links and forward date adjustments atomically; reject cycles/stale links |
| POST | `/api/projects/{id}/milestones` | Create a project-local milestone |
| PATCH / DELETE | `/api/projects/{id}/milestones/{milestone_id}` | Edit or delete a milestone, including ordered task references |
| POST | `/api/projects/{id}/milestones/display` | Atomically select visible milestones with `{milestone_ids: [...]}` |
| POST | `/api/tasks/{id}/move?new_status=&parent_id=&index=` | Move/nest/reorder; omitted `parent_id` preserves ownership, explicit empty value makes top-level; optional `{checks}` is validated atomically |
| POST | `/api/tasks/{id}/scope` | Legacy scope-note/confirmation endpoint retained for compatibility |
| POST | `/api/tasks/{id}/agreement` | Record optional alignment reflection with associated three-tag change history |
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
