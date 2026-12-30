# Project board

A local, calm workspace for projects, stage questions, and today's focus. FastAPI serves native HTML/CSS/JavaScript modules; current task data stays in `data.json`, with an optional separate readable `history.json`. No database, frontend build, or external service is required. The server listens only on localhost.

## Start

```bash
./start.sh
```

Open http://127.0.0.1:12345. Alternatively, use `just run`. Change the port with `PORT=8080 ./start.sh`; it stops an existing listener on that port before starting. The first launch creates `.venv` and installs the Python requirements.

**After upgrading an already-running board, stop and restart the server, then refresh the browser.** Existing data stays supported. To explicitly separate history, choose **Settings → Separate history**; a byte-preserving migration backup is created first. Never let an older server write a migrated store. See [Portable history](docs/portable-history.md).

HTML, API responses, and static UI assets are served with `Cache-Control: no-store`. A content-versioned import map covers the entire module graph (including dependencies) and CSS, so previously cached assets cannot mix with an upgraded UI. Startup script failures appear as a visible notice rather than an empty board. Refresh older open tabs after restarting the server; no task-data reset is needed.

## Optional daily planning and Orca dispatch

The project-scoped [kanban-dispatch skill](.agents/skills/kanban-dispatch/SKILL.md) reads
Today, High/Very high and Blocked tasks across projects, with a local repo registry and
independent execution ledger. Analysis is read-only; creating a worktree/Agent requires
approval of an exact prepared plan. See [configuration and commands](.agents/skills/kanban-dispatch/references/config-and-usage.md).

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py init
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py analyze --source file
```

Use **Project menu → Project settings** to save repository names/aliases, local paths, one
optional default, Agent preferences and per-repo run/test instructions. Internal identities
are generated; there is no key to fill in. **Import local candidates** adds draft rows from
the old registry, without saving. Saved Project settings take precedence over old mappings,
including explicitly empty repositories. See [Project execution settings](docs/project-execution.md).

Agent preferences in **Project settings** and the **Launch agent** dialog both use the same
installed-agent dropdown (with Orca default). The Agent launch/run/template flow exposes four
tabs — Launch agent → Run detail → Result review → Templates — and template selection uses
tabs instead of a dropdown. Global **Settings → Agent templates…** and the launch dialog's
**Manage templates…** edit one
shared Git-tracked template library at `config/agent-prompts.json` (`id`, `label`, `hint`,
`stage`, `objective`, `target_fields`, `expected_artifacts`, `prompt`) separate from personal
`data.json`. Templates are optional stage playbooks only — not phases, modes or gates; the
Launch tabs also include a Blank temporary-query option that starts with an empty prompt. The launch dialog renders the task snapshot and
selected template into one fully editable Complete Prompt with `Request` first, then the task
snapshot (explicitly labelled `Task description`), Output contract and the prompt footer at
the end. The footer is an editable global default in `config/agent-prompts.json`; changing
the footer syncs into the editable prompt, and the frozen prompt sent to Orca is exactly that
edited text. Target fields are whitelisted server-side; results use the
shared `kanban.result.v2` JSON contract (v1 remains readable). Adopted artifacts are stored per run under `.kanban-dispatch/runs/<project_id>/<run_id>/<target_key>/artifacts.json` and read back through the task artifacts endpoint, keeping `data.json` lean. Incomplete task information or status/readiness never
blocks launching; Today, worktree/base-commit and Orca checks still apply. Prepared plans
freeze the edited Prompt snapshot and template id, so later template edits affect only future
launches. Historical phase-based runs remain readable without conversion.

Legacy bindings and the SQLite execution ledger stay ignored in `.kanban-dispatch/`; board backups automatically include a consistent snapshot of `ledger.sqlite3` alongside `data.json`/`history.json`. Saving project
settings associates repositories but never starts an Agent, runs instructions, or changes
tasks/Today. Local Orca execution still requires approval of a prepared Prompt. Automatic
supervision, task-state writeback, merge and push are not provided. No environment file or
additional Python dependency is needed.

## Optional new-task drafting skill

The project-scoped [kanban-task-create skill](.agents/skills/kanban-task-create/SKILL.md)
turns a short description into an editable Markdown draft in ignored `.kanban-task-create/`.
Describe the task and project, edit the returned file or request revisions, then explicitly
approve the current version to create it through the board API. Drafting never edits board files.

Creation supports one standalone Backlog/Defining task and requires explicitly separated history.
It uses the existing server's lock, backups and atomic save path; approval is bound to the exact
draft hash. A private attempt record prevents automatic re-POST after timeout or interruption.
The tool verifies fields, request-scoped history and unrelated board changes without rolling back
user edits. See [draft format and mappings](.agents/skills/kanban-task-create/references/draft-format.md).

## Using the workspace

- **Communication planning:** switch **Board / Gantt / Stakeholders / Meetings**. Stakeholders and Meetings reuse Board's status columns, task cards, drag-and-drop and column controls, with top person or meeting-type filters. Selecting people in Stakeholders adds each selected person's name, role and two-line communication-note preview to their task cards; hover/focus shows the full note, and clicking opens details. Board, Meetings and Today cards stay unchanged. Use the project menu's **Manage stakeholders / Manage meetings** pages for catalog creation, editing and deletion. Task details also offer a small, muted **＋** at the right edge of each communication heading: management overlays the still-open details and synchronizes catalog changes without losing drafts. New projects start with four editable meeting types: **Project weekly / Technical review / Business alignment / 1:1**; existing catalogs and deliberate deletions are preserved. Task details have horizontal multi-select tags under **Communication**, before Description, with per-person notes and optional roles. **Filter** opens shared filters on demand; selections remain as removable chips across views. No global role filter, dropdowns or inline catalog creation appear in task communication, and there is no saved-filter feature. Associations do not replace Who, inherit between parents/children or affect workflow gates. See [Stakeholders and meetings](docs/collaboration.md).
- **Selection visibility:** selected communication tags, people/meeting lists and task choices use a dark fill and white text; selected tags/choices also show a checkmark. Priority and Decide retain their existing color families using darker shades for selection. Hover remains distinct from selection; the overall palette is unchanged.
- **Attention:** choose **None / Clarify / Align / Solve / Follow up / At Risk** as one category. At Risk signals a threat to timing or acceptance and appears as a red tag on task thumbnails; there is no separate risk checkbox or field. One **Attention note** retains the concern, next action, owner and risk context, with English-only guidance when empty; tag hover/focus explanations are English-only. All input placeholders are English-only and existing answers are preserved. Attention and its note share one History shortcut showing only these two fields and their legacy aliases; other fields remain in full task history. Card tags/notes open details directly at Attention. None stays quiet on cards. See [Attention categories and history](docs/attention.md).

- **Milestone planning:** switch **Board / Gantt** within the current project. The **Milestones / tasks** header has separate **Manage** and **＋** actions; Manage also supports creation. Click a milestone information block to show/hide its tasks without hiding its basic information. Its upper-right **Settings** combines task selection, editing, completion, visibility, history and inline deletion confirmation in one content layer. Tasks sort by status then Start date, with indented children directly below their parent. Child dates automatically update the parent's earliest-start/latest-due envelope; parent summary bars are read-only. Drag task labels to **Independent schedule** to remove only their source milestone reference—no row × or manual reorder arrows. Task pool still supports association-only whole-card drops, and shared references retain one task and schedule. Undated tasks use honest placeholders; bars edit the original task dates. Completion hides milestones by default, without changing their tasks. See [Milestone planning and Gantt](docs/milestone-planning.md).
- **Projects:** use the tabs to switch, New project to create, and the project menu to rename or delete. Drag tabs to reorder; the insertion line shows where to drop. The order is saved in `data.json` and survives refresh/restart without switching the active project. Keyboard: focus a tab and use Alt + Left/Right. Double-click rename remains available on desktop. Destructive actions require confirmation.
- **Task dependencies:** in Gantt, drag a predecessor's right finish dot to a waiting task's left start dot, or click the two dots in that order. Arrows point into the waiting task; multiple incoming links are separated and date conflicts use dashed red lines with solid arrowheads. Hover a task or hover/focus a line to highlight its relationship. **Dependencies** opens a searchable multi-select picker for off-screen tasks too. Escape or an invalid drop saves nothing. Overlapping schedules move after the latest predecessor finish, preserving duration; removing links does not pull dates backward. Dependency operations do not add history entries; old link-operation and dependency-scheduling explanation entries are cleaned on load, without changing links, dates or other history.
- **Tasks:** Backlog has two creation entries: its header plus opens a full form with required Pain/Value, and the input below its cards creates a title-only task with Enter (fill in Pain/Value later). Backlog is visible by default; the compact folder/archive switches control optional columns. On narrow screens, choose Backlog in the status selector to create a task.
- **Compact filters:** Filter expands one full-width inline row above the board, without covering task cards: Priority → Stress level → Attention → Scope state → Meeting types. Meeting tags remain multi-select and scroll horizontally; narrow screens scroll the row rather than wrapping it. Changes apply immediately and keep the row open, including when working elsewhere on the board. The toolbar shows two removable conditions, with the rest under **+N**, and Filter shows the active condition count (including search). Click Filter again or press Escape to collapse the row without clearing selections; clicking outside closes the **+N** popover. **Clear filters** resets all conditions.
- **Finding work:** search titles, notes, Attention notes, ticket links, and stage answers; combine it with priority, stress, Attention and Scope filters. Attention includes At Risk. Stress uses the existing bands (0–3, 4–5, 6–8, 9–10), plus High stress (6–10). For example, combine High stress and Clarify to find concerns worth clarifying first. Filters apply to the current project's board and Today across workflow statuses; matching subtasks keep their parent visible for context and expand automatically. Clear filters resets every filter. Stress summaries and bandwidth still describe the full workload, not just filtered cards. `/` focuses search.
- **Cards:** priority appears only as a colored left border, not repeated text. Cards show the title, Attention, due date and current-stage check tags. Completion is a thin shaded strip along the actual bottom border, with no extra percentage row. Green means on track/ahead, muted brick red means behind, and gray means dates are missing or invalid. Hover or keyboard-focus the edge for a single-line preview such as `Expected 50% · Current 60% · Δ +10pp`; positive/negative differences mean ahead/behind, and missing dates show `—`. Stress stays off cards. The top-left sun adds an unplanned task to Today; once planned, a blue-purple bottom-right Today badge replaces it and can remove the reference. Each board column scrolls independently.
- **Editing:** open a card with a click, Enter, or Space. Only the current status appears beside the title; move tasks by dragging or from their menus. Associated milestone links appear directly below the title; clicking one saves/closes the task and opens that milestone's actions in Gantt, including hidden/completed milestones. Task details have no Delete task action; deletion remains in task menus. Priority, Attention, and fixed-choice stage answers use visible buttons with keyboard support. Prose answers and notes support multiple lines. Data saves after a 3-second pause or on blur/change; choice buttons save immediately. History and the standard close icon live in the top-right; Save & close stays in the footer with save feedback. Both close actions commit this session's net changes to History. Retry keeps the draft. Closing is prevented if saving fails; leaving the page warns about an unfinished draft.
- **Finding a parent:** click the parent-name badge (tooltip: **Find the Parent-Task.**) at the top of a standalone subtask card in Board or Today to reveal, scroll to and focus its parent on Board. The parent flashes three times, then clears; repeated clicks replay it. Hidden Backlog/Archived columns open automatically before highlighting, and narrow screens switch to the parent's stage. No details open and no task statuses change. Reduced-motion preferences use a brief steady highlight instead.
- **Finding a subtask:** expand a parent's subtask list to see same-status children as normal cards and other-status children as muted title/status references below them. Click a muted reference to reveal, focus and flash the actual child card three times in its own status column, without opening details or changing task data. Hidden columns and narrow-screen status selection are handled automatically; reduced-motion preferences use a steady highlight.
- **Moving:** drag to another column or use the task menu. Every status change opens a dedicated confirmation. Answer missing forward-stage questions and choose Confirm move. Cancelling writes nothing. Editing/autosaving a task never triggers a pending move.
- **Work agreement changes:** Decide/Who/Scope/Deliverable/Criteria share one comparison baseline and one pending change across autosaves. The highlighted agreement offers Re-align after saved changes: view differences, consider Goal/Cost/Consensus/Next, and optionally write one note. Record alignment stores the reflection; Later preserves the marker and autosaved draft. This is not approval and never blocks normal task operations. History uses the five tags' Action log rows and retains associated reflection records, including unresolved consensus. Follow-up work uses ordinary subtasks: input-style rows open their details, and the final blank row creates a subtask with Enter, without an Add button. See [Work agreement changes and subtasks](docs/scope-change.md).
- **Subtasks:** create a subtask from a top-level Defining, In progress, Blocked or Delivering task's details, menu or top-right plus shortcut. New children inherit the parent's current status at creation unless an API caller explicitly chooses another stage. Progress remains independent: it defaults to 0%, or 100% for Delivering. Parent relationships describe ownership, not shared status: moving, delivering, reopening or archiving a task does not automatically change its family members. Parent move confirmations offer **Also update subtasks**, unchecked by default, with affected titles and source/target statuses. Selecting it synchronizes all direct children to the target, allowing child stage skipping and requiring only the parent's normal transition and required checks. Child answers are preserved, not copied from the parent; the entire family saves atomically. Children already in the target stage stay untouched. Delivery/archive synchronization sets affected children to 100% execution progress; reopening preserves saved progress. History identifies the parent-directed move. Children can later move independently and follow again on another selected parent move. This also works for parent moves into/out of Today, without saving before the final confirmation. Child moves never change the parent and retain their own normal transition/check rules. A child's heading offers Mark delivered / Reopen through the normal confirmation and checks; details offer the same actions. Parents show a derived completed/total summary (Delivering or Archived counts as completed, a manual 100% does not). All children delivered prompts overall parent review; delivering a parent with unfinished children and reopening a child under a delivered/archived parent show nonblocking reminders. Children stay under the parent's expand control across stages, with independent status labels; children in another column also have a reference card naming their parent. Only explicit Make top-level removes ownership. Root same-column center drops can still nest; child drops only move/reorder, never implicitly reparent. Make a subtask can select a supported parent in another stage without changing either status. Only one nesting level is allowed. Deleting a parent still deletes its children.
- **Global Cares note and Today Planner:** one board-wide heart-icon **Cares** entry in Today Focus's action area opens a single free-text note shared across every project (stored at top-level `cares` in `data.json`; legacy `focus`/`focus_history` and old history events migrate on load with backups; never shown in Today/board/task history; its **History** button inside the Cares dialog shows the global Cares change timeline across projects; Clear/Cancel/Done with Esc and Cmd/Ctrl+Enter; stale after 7 days without auto-clearing). **✨ Plan today** runs an on-demand, read-only AI plan (response schema 2, prompt `today-plan-v2`) across all non-archived tasks and subtasks in all projects using bounded deterministic signals, shared global Today bandwidth and the Cares note. Deterministic urgent items (including near/overdue deadlines, High/Very high priority, urgent wording in task fields, At Risk, Blocked/dependency risk, Delivering acceptance waits and stale work) are pinned above candidates and drive the `N urgent` badge independently of Cares/the model; unchecking them shows an explicit left-out reminder. Milestone target dates and lower-severity board anomalies surface in Beyond your cares and bounded prompt context even outside the Cares note. Cares matches cite verbatim Cares quotes, Board signals cite computed evidence, and the dialog shows AI reads, Beyond your cares, at most two decisions, memory-basis/stale messaging, a left-out reminder, live selected hours/overage disabling and a real **View prompt** preview. Only **Add N to Today** writes, through one atomic locked transaction and the existing store queue: each task enters its own project's Today with normal bandwidth, parent/child replacement confirmation and capacity rules; task status/priority/Attention/dates are never changed. Empty Cares still plans from board signals. See [Global Cares and Today Planner](docs/today-planner.md).
- **Today focus:** non-archived tasks and subtasks can enter independently, without changing parent relationships. References use the same status columns as the main board, including empty/hidden columns; narrow screens stack the groups. A planned subtask is directly visible in Today with a small parent-name caption, even when the board's parent is collapsed. Its parent's expand control shows how many children are in Today. A parent and its child cannot both occupy Today: explicitly confirm replacing their related entries (even if capacity checking is disabled). Sibling subtasks may each enter. Every new entry requires **Bandwidth in hours**, including when capacity checking is disabled. Settings defines daily bandwidth (default 6 hours), shared across all projects. The header shows allocated/available hours and percentage alongside the existing pending-task stress distribution. Completed entries retain allocated hours until removed; finishing Today or archiving releases allocation. Click a Today's card hours, or choose Adjust bandwidth in its menu, to edit its allocation. Over-capacity consent requires the existing Settings permission and an explicit choice. Legacy entries without hours show as unallocated, not invented estimates; old entry notes remain in review history.
- **Membership vs. status:** moving any task between board status columns preserves ownership and Today membership and updates both views. Root drops onto different Today columns require status and entry confirmations together. A subtask dropped anywhere in Today retains its original status and is displayed in that status column. Dragging its Today reference back to a board column removes that reference; a different target stage changes only that subtask after confirmation. Archiving ends only that task's Today references, not its children's. Nesting preserves membership unless it would overlap with a related entry.
- **Reviewing:** Finish today saves a short project-level review, clears the focus collection, and closes it without completing tasks. Start again reopens it. Review history shows stored reviews and entry history.
- **Temporary Today size:** drag the top edge of Today focus upward to enlarge it (downward to shrink). The board retains some visible space and Today cards scroll within the tray. Double-click the edge to restore the default; keyboard users can focus it and use ↑ / ↓ or Home to reset. Height is not saved and resets on refresh.
- **Settings:** stage questions may be required or optional; this does not enable arbitrary stage skipping. Settings also contains capacity/force controls, complete backups/export, explicit history separation, and confirmed complete-package import (replacement, not merge).
- **AI task enrichment:** each eligible text field has a compact **✨** button for single-field improvement, and **✨ AI improve task** runs a whole-task review. Every entry opens a small popup and generates immediately using the whole current task context and field shadow comments. UI chrome, tooltips and model summary/reason/questions are English; suggested field content follows the task title language. The whole-task popup organizes improvement by horizontal **status tabs** (Backlog, Defining, In progress, Blocked, Delivering, Archived) and a vertical **field rail** for the active status defaults from `status_defaults`; opening selects the current task status and generates it immediately, while switching status uses session cache and ungenerated statuses offer **Generate N fields**. Only fields with suggestions carry an **OK** checkbox (wording/evidence start checked, proposals start unchecked); editing Suggested clears that field's OK. Each field detail shows field name/kind, the field's **question** before Current/Suggested, reason, and **Regenerate this field**. **Fields…** edits only the active status target set (Back discards, Reset defaults restores, Regenerate applies and requires fresh results); **Apply N fields** batches accepted fields across visited statuses through one guarded save and closes on success. Regenerate opens an instruction dialog and targets the current field, accepted fields or the single field using the previous comparison. **Settings → AI settings…** stores private loopback endpoints with a default endpoint and editable model aliases; connection tests are optional diagnostics and never gate generation. The popup header **⋯** menu offers **View prompt** (final rendered System/User prompt for current status targets with field questions, instructions, templates, locked contract and `prompt_revision`), **Prompt settings…** and **AI settings…**. Editable schema v2 prompt configuration lives in Git-tracked `prompts/task-ai-enrichment.json` with separate whole-task/single-field system prompts, global instructions, 18 field questions/instructions/templates and per-status defaults; v1 files migrate on read and the server always appends its locked JSON/safety contract. Private endpoints stay outside board state/backups/exports. AI never changes status, dates, links, Attention category, relationships or agreement confirmation. For subtasks, the bounded context sent with both whole-task and single-field requests includes the parent task definition and sibling subtask summaries; top-level tasks include key direct child summaries, guided by the editable system prompts. See [AI task enrichment](docs/task-ai-enrichment.md).
- **AI subtask planning:** top-level tasks in Defining, In progress, Blocked or Delivering have an independent **✨ AI plan subtasks** action inside the **Subtasks** section. It first checks whether Pain, Value, Scope, Deliverable, Criteria and related definition fields are clear enough to split; unclear definitions show one numbered tab per unclear definition field (up to all 8) with a prefilled editable draft/question on the right and an **OK** checkbox at each tab's right end (plus **Accept all**). Accepted tabs are distinctly marked, the save button names how many accepted answers will be saved, and only accepted answers are applied before re-checking. A ready plan proposes at most six direct one-level subtasks as a compact title + one-line outcome checklist; each row's **Details** exposes editable description and key fields. The user edits, selects and explicitly creates them, and children inherit the parent's saved current stage and alias. AI field suggestions are encouraged to be concise (target 240 chars, hard cap 320) while still filling every shadow-comment slot. No board state is written by checking or planning. See [AI subtask planning](docs/subtask-planning.md).
- **Ask AI quick panel:** a global floating **Ask AI** button opens a draggable, resizable, pin-able quick-chat panel on every view. It uses the saved default AI endpoint/model from **Settings → AI** and streams replies over SSE with incremental Markdown display, a **Stop** control that preserves partial output, and follow-up context within the conversation. The left **History** list shows each conversation's title and time, supports **New chat** and confirmed deletion, and persists history outside board state/export in the project-local ignored `.ask_ai/` directory (`index.json` plus `threads/<id>.json`), separate from `data.json`/`history.json`. All UI copy is English; only quick chat is included (no agent mode). Interrupted streams recover as cancelled after restart.

### Compact move confirmations

Move dialogs use English UI copy and show the task title, source/target statuses, required checks and only relevant short reminders. Check explanations remain available on label hover. Delivery references and subtask previews start collapsed; **Also update subtasks** stays unchecked. Selecting it explains that only parent checks apply and warns by title if completed children will be reopened. There are no child question forms; the parent's workflow validation and atomic saving remain unchanged.

### Daily backups

The first visit each day automatically copies `data.json` to `backups/daily-YYYY-MM-DD.json`, using the server's local date. Opening the board or reading/updating state triggers the check, so a tab left open overnight is also covered on its next state request. The snapshot is taken before migrations or edits and written atomically. Refreshes and server restarts do not overwrite that day's snapshot. Backups are kept without automatic deletion; manual backups in Settings remain available separately.

After history separation, daily/manual backups contain **both** JSON files plus a checksum manifest in an immutable directory. Export downloads one readable `board-export.json` package containing both layers; import validates the complete pair and backs up the current files before replacement. Missing or mismatched history blocks reads/writes rather than silently starting an empty history. All History entry points query the same event layer. See [storage, recovery and portability](docs/portable-history.md).

If a daily backup fails (for example, disk full or directory permissions), the request fails with an error rather than silently continuing; fix the issue and retry. Days with no visits/state requests do not produce backups. These are local snapshots, not protection against losing the disk—copy `backups/` elsewhere for that.

Cards across all statuses show only current-stage check labels, without inline answers, ellipses or empty-value dashes. Filled tags use a soft solid fill; unanswered tags use dashed borders, retaining the existing requirement and gap markers. An answered Decide tag shows only Idea / Suggestion / Decided work in its existing color family. Full answers remain available on hover or keyboard focus, and clicking still opens the check in task details. This applies to Board, Today, communication views and task-pool cards; Archived keeps its existing no-current-checks behavior. Task details additionally flag all missing checks from earlier normal stages, and missing Work agreement fields in every status. Red tags/inputs and an asterisk identify gaps; filling an answer clears its gap marker immediately. These are advisory: saving, editing and closing remain available; status-transition gates are separate.

## Workflow

Approach belongs only to In progress, not Defining or Work agreement. It describes the current execution path and first experiment or validation; like Ship, it is required in In progress and on forward entry in required-guidance mode. Existing drafts can still be saved and closed, and approach edits use ordinary check history without triggering agreement realignment.

The detail checks column is ordered **Task definition → Current checks → Other checks → Subtasks**. Task definition stays expanded in every status: Pain / Value appear first, followed by Work agreement in **Scope / Deliverable / Criteria / Who / Decide** order. Each field has one editor; these fields never repeat in Current or Other checks. Backlog and Defining omit the empty Current checks section, and Defining no longer repeats an agreement-tag summary. Other stages retain directly editable current checks. All five agreement fields flag missing answers in every status, including Backlog, Blocked and Archived; Pain / Value retain their existing stage and past-check requirements, not a new universal gate. Every earlier normal-stage check flags a missing answer, including Find/Risk after In progress. Current-stage optional checks and future-stage empty checks are not gaps, except for the universal agreement fields. No extra agreement-gap summary is added. Board and Today cards keep only current-stage tags without readiness counts or missing-field summary text. Decide uses three colored choices (Idea, Suggestion, Decided work); Who uses one text input. Pain / Value changes use ordinary field history and do not join agreement realignment.

The first row contains project tabs, New project, the project menu, and Settings, without an extra app heading. The second combines project statistics, compact column switches, search, and priority/stress/Attention/Scope filtering. Scope offers Awaiting alignment, Alignment recorded, Changes / history, and No changes / history across Scope, Deliverable and Criteria. Recorded alignment means a saved review, not guaranteed stakeholder consent; new pending changes take precedence over past records. Narrow screens wrap those controls; mobile retains a column switcher, not a global status filter. Today stays in a bottom tray at all window sizes, collapsed by default unless previously expanded; click its heading/chevron or drag a task to expand it.

Task details use a compact two-column layout: properties beside all stage checks, including unanswered tags. Every Task definition field shows its short tag and history icon on the left and its existing editable answer on the right. Concise English fill-in templates appear as muted input placeholders, not as separate question rows or stored answers. Pain follows who / situation / job / barrier / negative impact; Value, Scope, Deliverable, Criteria and Who guide the desired change, boundary, usable output, evidence and responsibility. Decide keeps its three choice buttons. Current checks retain a tag beside their directly editable answer. Click a tag to toggle its history underneath, without creating another editor. Other stages retain grouped chips: hover/focus previews the explanation and full value; click expands editing and history beneath the entire stage row, spanning the full checks width without rearranging sibling chips. Only one history panel opens at a time, and switching preserves all drafts. Every history table has **Timestamp / Field name / Agent run / Original state / New state**, newest first, with an empty-state row when needed. Agent-generated changes show a clickable Agent run ID that opens that run; task description input has no fixed length cap. Opening a check's history confirms the session's net changes and refreshes the table after saving; failed saves keep the draft and Retry feedback. Long content and history scroll locally rather than stretching the entire dialog. Small screens stack the two sections. Fixed-choice Today entry questions are buttons, not dropdowns.

Task definition and Work agreement use the same compact tag/input layout in all six statuses, not a Defining-only mode. English templates appear only when the input is empty; existing answers remain untouched, and accessible input labels retain the template after typing. The complete English hints remain available through tag hover and keyboard focus. Text answers start with one line and grow within the existing scroll region; longer templates wrap inside textareas. The tag and input columns stay aligned, and hidden choice labels do not widen the dialog. Only the separate Current checks change with the task's stage. Missing answers retain red markers and asterisks without workflow-reminder text such as "Missing answer from Backlog" or "Saving and closing are not blocked"; actual invalid-value errors remain visible. This presentation is limited to task details: cards, task creation, move confirmations, field IDs, required checks and realignment rules are unchanged.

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

Priority (Very high/High/Medium/Low), Attention (None/Clarify/Align/Solve/Follow up/At Risk), completion progress (0–100%), stress (0–10), status, and Today membership are separate concepts. Attention is one category and never automatically changes workflow status. Canonical fields are `attention_action` and `attention_note`; old `stress_type` / `block_reason` remain synchronized compatibility mirrors and accepted request aliases. Legacy At risk directly corresponds to At Risk; incompatible legacy categories also map to At Risk, retaining note text. The intermediate `delivery_risk` field is removed on load, folding flagged tasks into At Risk. Existing history is retained and included in the filtered group/note History entries. Priority IDs remain backward compatible: **0=Very high, 1=High, 2=Medium (formerly Mid), 3=Low**, default Medium. Buttons and card borders share the same palette.

Every task/subtask has independently editable completion progress in details (slider and number). New/legacy unfinished tasks default to 0%; legacy Delivering/Archived tasks default to 100%. Existing percentages are preserved. Moving to Delivering sets only that task's completion to 100%; setting 100% manually does not bypass workflow checks or change status. Reopening does not rewrite the saved percentage or the parent's status. Parents do not automatically average child percentages. The percentage does not imply value confirmation or follow-up is finished.

Expected progress is a linear calendar-day estimate over the task's Start date / Due date, clamped to 0–100%; a 5-percentage-point tolerance prevents tiny deviations turning red. Past-due unfinished tasks with a valid schedule remain behind even within that tolerance. Missing, reversed, or same-day date ranges show neutral progress, not invented pace. Board and Gantt use the same dates. Entering In progress sets Start date if it is empty; editing only Due date does not invent a start. Date changes reject newly reversed ranges while unrelated edits to legacy reversed ranges remain available. Ticket links must use HTTP/HTTPS.

Stress appears in details with a score, band label and band-colored slider: **0–3 Low (gray-teal), 4–5 Medium (blue), 6–8 High (amber), 9–10 Very high (muted purple)**. Hover or focus the Stress label for these score ranges. Stage-header bar previews show only the total and four compact bars with counts and percentages, without score ranges or average explanations. High-stress statistics combine the last two bands (6–10). Pressure is distinct from urgency and completion.

## Code layout

| File | Responsibility |
| --- | --- |
| `main.py` | Validation, authoritative workflow graph, API, atomic JSON writes |
| `history_store.py` | Portable event schema, legacy adapters, queries and bounded operational summaries |
| `history_migration.py` | Exact-source migration audit and transaction event collection |
| `json_store.py` | Readable state/history pair, checksummed journal recovery and paired backups |
| `static/index.html` | Workspace and accessible dialog shells |
| `static/board.css` | Neutral visual system and responsive layouts |
| `static/js/api.mjs` | HTTP and serialized state mutations |
| `static/js/project-tabs.mjs` | Project tab drag/keyboard ordering and insertion previews |
| `static/js/workflow.mjs` | Questions, server-rule interpretation, filters and sorting |
| `static/js/board.mjs` | Cards, Today collection, drag previews |
| `static/js/check-tooltip.mjs` | Shared top-layer check previews, hover/focus and dismissal |
| `static/js/task-detail.mjs` | Draft sessions, autosave and explicit log commits |
| `ai_settings.py` | Private loopback AI profile, sanitized projection and atomic test metadata |
| `ask_store.py` | Private ignored `.ask_ai/` history store: index, threads, atomic writes and interrupted recovery |
| `ask_ai.py` | Quick Ask AI prompt, request validation and streaming answer service |
| `ai_prompts.py` | Git-tracked schema v2 prompt configuration, v1 migration, defaults, validation and revision |
| `prompts/task-ai-enrichment.json` | Complete shipped v2 prompt defaults: system prompts, field questions/instructions/templates and status defaults |
| `task_enrichment.py` | Field/whole-task contracts, config-driven prompts, locked safety contract, refinement and strict validation |
| `today_planner.py` | Deterministic cross-project Today scan, bounded plan prompt and grounded output validation |
| `static/js/cares.mjs` / `today-planner.mjs` | Global Cares editor/view helpers and Today Planner dialog/view model/apply wiring |
| `llm_client.py` | Loopback protocol adapters, SSE streaming, deadlines, concurrency and redacted failures |
| `static/js/ai-api.mjs` | Dedicated AI metadata/generation requests outside board mutation queue |
| `static/js/ai-settings.mjs` | Global AI settings: endpoints, default selection, model aliases and optional connection tests |
| `static/js/ask-ai.mjs` / `ask-api.mjs` | Floating Ask AI panel, streaming chat UI, history list and SSE client helpers |
| `static/js/ai-prompts.mjs` | Prompt settings v2 dialog: system prompts, field guides, status defaults, reset and locked rules |
| `agent_workflow.py` / `agent_results.py` | Shared Agent template library, Request/Task/Output prompt rendering, configurable footer and `kanban.result.v1` parsing |
| `config/agent-prompts.json` | Git-tracked flat shared template library and result schema |
| `static/js/agent-templates.mjs` / `agent-run.mjs` | Shared template management UI and Agent run/result presentation helpers |
| `static/js/dispatch.mjs` | Editable Prompt launch dialog, run history/detail, changes/log and result adoption UI |
| `static/js/task-enrich.mjs` | Status × Field tab AI improve popup, field questions, batched apply, prompt preview and refine UI |
| `static/js/collaboration.mjs` | Pure stakeholder/meeting-scene projections and role labels |
| `static/js/collaboration-editor.mjs` | Collaboration fields inside the existing task draft |
| `static/js/catalog-manager.mjs` | Project-level stakeholder and meeting-type management pages |
| `static/js/scope.mjs` / `scope-panel.mjs` | Shared agreement notice, optional alignment reflection and history |
| `static/js/history.mjs` | Shared five-column Action log tables (including clickable Agent run ID), ordering and agreement-only filtering |
| `static/js/app.mjs` | Menus, forms and workspace coordination |
| `static/js/schedule.mjs` | Pure calendar, schedule, reference projection and timing-risk rules |
| `static/js/gantt.mjs` | Project-local timeline, task-pool cards, milestone display manager and association/date gestures |
| `static/js/ui.mjs` | Small DOM, icon, dialog and menu helpers |

## Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

Node is needed only for these frontend tests, not to run the board. Python regressions use temporary JSON files, not personal task data. Frontend tests cover workflow/filter behavior, Today grouping and drag intentions, fixed-choice answers, save snapshots, failed-save recovery, write serialization, global Cares editor semantics and Today Planner selection/apply safety.

For native DOM regressions and safe manual browser checks:

```bash
.venv/bin/python tests/browser_server.py
```

Open http://127.0.0.1:12346/__tests__ for the automated browser results. Run it in a desktop browser viewport of at least 1280×900 (1440×1100 recommended): these regressions assert desktop board, dialog and Gantt layout, and a narrower viewport fails fast with a clear viewport message instead of layout false negatives. Open http://127.0.0.1:12346/ to test real mouse dragging and responsive layouts. This server creates isolated temporary task data and never reads or writes personal `data.json`.

For focused milestone/Gantt browser checks, open http://127.0.0.1:12346/__tests__/gantt-checks.html on that same isolated server.

For portable-history migration/import checks, start a fresh isolated server and open http://127.0.0.1:12346/__tests__/history-checks.html. This intentionally migrates only its temporary store; run legacy DOM regressions separately.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/state` | All project/task data |
| GET | `/api/workflow` | Authoritative transition graph and question IDs |
| GET / PUT | `/api/cares` | Read or save the global board-wide Cares note (`{text}`); no task history or plate changes |
| GET | `/api/cares/history` | Global Cares change history from the portable history store (same as `/api/history?entity_type=cares&entity_id=global`) |
| GET | `/api/today-plan/scan` | Deterministic read-only whole-board urgent/notice scan for the planner badge |
| POST | `/api/today-plan/apply` | Explicitly add reviewed plan items to each owning project's Today atomically; structured 409 conflicts |
| POST / PATCH / DELETE | `/api/projects[/{id}]` | Create, rename, delete projects |
| POST | `/api/projects/{id}/collaboration/{kind}` | Create a stakeholder or meeting scene |
| PATCH / DELETE | `/api/projects/{id}/collaboration/{kind}/{item_id}` | Edit a catalog item or delete and unlink it (`kind`: `stakeholders` / `scenes`) |
| POST | `/api/projects/{id}/move` | Reorder a project with `{index}` (zero-based final position) |
| POST / PATCH / DELETE | `/api/tasks[/{id}]` | Create, edit, delete tasks |
| PUT | `/api/tasks/{id}/dependencies` | Save project-local predecessor links and forward date adjustments atomically; reject cycles/stale links |
| POST | `/api/projects/{id}/milestones` | Create a project-local milestone |
| PATCH / DELETE | `/api/projects/{id}/milestones/{milestone_id}` | Edit or delete a milestone, including ordered task references |
| POST | `/api/projects/{id}/milestones/display` | Atomically select visible milestones with `{milestone_ids: [...]}` |
| POST | `/api/tasks/{id}/move?new_status=&parent_id=&index=` | Move/nest/reorder; omitted `parent_id` preserves ownership, explicit empty value makes top-level; optional `{checks, update_subtasks}` validates parent checks and synchronizes direct children atomically |
| POST | `/api/tasks/{id}/scope` | Legacy scope-note/confirmation endpoint retained for compatibility |
| POST | `/api/tasks/{id}/agreement` | Record optional alignment reflection with associated three-tag change history |
| POST | `/api/tasks/{id}/plate` | Enter Today; supports entry answers, explicit force, optional status/checks |
| POST | `/api/tasks/{id}/unplate` | Leave Today; optional status/checks are applied atomically |
| POST | `/api/projects/{id}/plate/close` | Save review and clear/close Today |
| POST | `/api/projects/{id}/plate/open` | Reopen Today |
| PATCH | `/api/settings` | Update guidance and Today checks |
| GET / PUT | `/api/ai/settings` | Sanitized local AI profile and contract including field questions and status defaults; save loopback-only configuration |
| GET | `/api/ask/history` | List Ask AI conversation summaries from `.ask_ai/index.json` |
| GET / DELETE | `/api/ask/threads/{id}` | Read or delete one Ask AI conversation |
| POST | `/api/ask/quick/stream` | Stream a quick Ask AI reply as SSE (`meta`, `delta`, `done`, `error`) and persist partial/final content |
| GET / PUT | `/api/ai/prompts` | Read/write v2 Git-tracked prompt config with v1 migration, defaults, validation and locked rules |
| POST | `/api/ai/prompt-preview` | Render exact System/User prompt with prompt_revision for field/task enrichment or `today_plan`; no model call or board writes |
| POST | `/api/ai/test` | Synthetic protocol/model connection test; does not save an unsaved candidate |
| POST | `/api/ai/field-improve` | Improve one allowlisted field from whole-task context with shadow comment/question/refinement; no task/board writes |
| POST | `/api/ai/task-improve` | Whole-task reviewed suggestions with shadow comments, questions, field questions and directional regeneration; no task/board writes |
| POST | `/api/ai/today-plan` | Read-only cross-project Today plan suggestions from bounded board signals + global Cares; never writes state |
| GET / PUT / POST / DELETE | `/api/agent-templates[/{id}]` | Shared Git-tracked Agent template library (alias `/api/agent-prompts`); validates target field whitelist |
| GET | `/api/tasks/{id}/dispatch/options` | Task snapshot, templates, configured footer, repository/agent options and non-blocking hints |
| POST | `/api/tasks/{id}/dispatch/prepare` | Freeze exact edited Complete Prompt (footer included); no worktree or launch |
| POST | `/api/dispatch/plans/{id}/approve` | Approve exact plan and launch in task worktree |
| GET | `/api/dispatch/runs[/{id}]` | Run list/detail including Prompt snapshot, changes/commits, logs, parsed result and decision |
| POST | `/api/dispatch/runs/{id}/adopt` | Adopt parsed result into target field atomically with conflict protection |
| POST | `/api/dispatch/runs/{id}/dismiss` | Mark run not adopted without task changes (alias `/not-adopt`) |
| GET | `/api/stats?project_id=` | Open-task and stress statistics |
| POST | `/api/backup` | Write a local backup |
| GET | `/api/export` | Download task data |

State-changing API responses return the complete state. Backup returns its relative file path. Interactive API docs are at `/docs`. Status keys remain `backlog`, `todo`, `doing`, `blocked`, `done`, `archived`; existing IDs and task schemas are preserved.

`update_subtasks: true` is supported by parent status moves and combined Today entry/exit moves. Legacy `subtask_checks` payloads remain accepted (only for direct children), but do not modify child answers or add child gates. Independent subtask moves still require their own valid transitions and checks.

`data.json`, `backups/`, `.venv/`, `.ask_ai/`, and `.env*` are not tracked. First launch copies `data.example.json` only when personal data does not already exist.
