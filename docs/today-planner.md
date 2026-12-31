# Global Cares note and Today Planner

The Today Planner helps choose what deserves attention today across **all projects**. It has two independent parts:

1. A board-wide **Cares** note shared by every project (stored at the top-level `cares` field).
2. A **read-only AI Today plan** generated on demand from deterministic board signals plus the Cares note. Nothing changes on the board until the user explicitly clicks **Add N to Today**.

Neither feature changes workflow transitions, task status, priority, Attention, dates, progress, parent relationships, project Today rules or shared daily bandwidth rules.

## Global Cares note

- One free-form note applies to the whole board, not one project. Stored at the top level of `data.json` as `cares: { text, updated_at }`; missing or malformed values normalize to `{ text: "", updated_at: null }` on load and are persisted by the next successful write.
- It never appears in Today Focus, a project board, a task, task history/action log or a project Today plate. The only board entry is the quiet heart-icon **Cares** button in Today Focus's action area. Its title explains `Cares · applies to all projects` and its update age.
- Clicking the entry opens the single-textarea **Cares · all projects** dialog. Writes keep the original wording (trimmed only at the outer edges); AI extraction never rewrites the stored note. **Done** saves, **Cancel**/Esc/backdrop discards edits, **Clear** saves an empty note and **Cmd/Ctrl+Enter** saves.
- Saving empty text clears the note and its timestamp. A changed note records a board-wide **Cares** history entry (`before` → `after`, including cleared; field `Cares`, metadata `cares_cleared`). No task history/action_log event or Today plate change is written. Normal lock, atomic save, daily backup and split-store history publication rules still apply.
- Cares history is global and independent of the active project. In legacy mode it lives in top-level `cares_history`; explicit history migration turns it into portable `cares`/`global` history events (`cares_changed`) and removes the embedded array. In split mode each Cares edit adds a normal `cares_changed` event in `history.json`. The Cares dialog footer includes **History**, which reads through `createStore().history()` and shows the shared timeline from any project.
- Pre-rename data (`focus` / `focus_history` / `focus_changed` / `Focus note` / `focus_cleared`) migrates automatically on load under the existing lock, before daily backup replacement and history publication rules: the pre-migration bytes stay in the daily backup, split event IDs/sequence are preserved, the history revision advances and `history_ref` is rewritten. Imports of old bundles are migrated the same way.
- Notes older than 7 days are **stale**: the planner shows a gentle warning and keeps the note unchanged. Staleness never hides content or clears the note.

API: `GET /api/cares` returns the normalized note; `PUT /api/cares` accepts `{ "text": "..." }` (max 8,000 characters) and returns the complete board snapshot; `GET /api/cares/history` returns the cares slice of the portable history store (equivalent to `/api/history?entity_type=cares&entity_id=global`). The Today plan response uses `schema_version: 2`, prompt `today-plan-v7`, a top-level `cares` object and `cares_match` candidate sources.

## Deterministic scan and urgent badge

`GET /api/today-plan/scan` is local, read-only and model-free. It scans every non-archived task in every project, including parents and subtasks. Today allocations and the shared daily bandwidth are global across projects. Existing Today validity rules (non-archived tasks, one parent/child edge) match the normal Today logic.

Deterministic evidence includes:

- Overdue tasks and near-due tasks (within 7 days; due today/tomorrow or within 3 days with High/Blocked/Attention urgency thresholds are urgent), weighted by priority, Blocked state and Attention.
- High / Very high priority tasks, Attention At Risk / Follow up, stale no-update tasks and explicit urgent wording in task title/description/Attention note/answers (`Urgent wording “urgent”`, `紧急`, `加急`, `尽快`, `截止`, etc.).
- Open milestone target dates (overdue or within 7 days) are included in the AI context and deterministic **Beyond your cares** notices; they do not pretend to be addable tasks.
- Task description and bounded fields (not only title/Cares) are included in the bounded planning context, so important deadline/priority/urgent descriptions outside the Cares note are perceived.
- Blocked age and an overdue `When` follow-up date; missing `Wait` / `When` is a notice and decision gap.
- Explicit dependency chains that block other non-archived tasks (`blocks 2 tasks`).
- Delivering tasks waiting for acceptance beyond the threshold and missing acceptance checks.
- Parent/child families are deduplicated for urgent items so a rolled-up parent schedule does not duplicate the child's signal.

Urgent items are tasks over the deterministic threshold that are **not already in Today** (including High priority and explicit urgent-wording tasks, regardless of Cares). Urgent detection does not read the Cares note or call the model, so the **1 urgent** badge is stable even when Cares is empty, stale or the LLM fails. Non-urgent deadlines/priority/milestone notices still surface in **Beyond your cares**, and the bounded AI prompt carries the same whole-board evidence. Explicitly unchecking an urgent item in the plan dialog shows a compact reminder that it is left out of today's plan; items left out by the default capacity selection do not trigger it, and the badge keeps prompting until the task is added or otherwise handled.

## AI Today plan

`POST /api/ai/today-plan` accepts only `{ "schema_version": 1, "request_id": "..." }` and returns suggestions; it never writes board state. It reuses the existing loopback-only AI configuration, endpoint/model aliases, same-origin/loopback guard, cancellation, shared concurrency slots, timeout, error categories and tolerant JSON extraction from `llm_client.py` / `task_enrichment.py`.

The server deterministically scans and bounds the context before calling the model: all urgent items, deterministic board signals and a capped list of highest-signal candidate tasks (strings, checks and descriptions are length-bounded). Whole-board unbounded history is never placed in the prompt. Prompts contain no AI credentials or private endpoint config.

All eligible non-urgent, non-Today tasks are included in the candidate snapshot (up to the bounded context/byte budget, with any trimming reported in warnings), and the prompt tells the model to decide candidate priority and order itself: read the cares note first, compare every candidate against it semantically, treat related tasks as highest priority and include them when they exist, then rank by High/Very high priority, tasks urgently needing the user's push (overdue/deadline risk, Blocked/dependencies, urgent wording, Delivering/acceptance waits), then other work. The server also computes deterministic cares hints (word/plural/fuzzy matching and CJK phrases) for prompt context and UI recall: they annotate urgent and candidate entries with verbatim `cares_matches`, prefer cares-matched family representatives when deduplicating urgent families, upgrade a candidate to `cares_match` when a grounded keyword match exists, and backfill missing strong cares candidates up to the candidate limit. If the model returns candidates with no `cares_match` while a cares note exists and eligible candidates exist, the server retries once with a corrective cares-recall reminder; if no candidate legitimately matches, the model may keep its plan and explain in decisions. The model returns:

- **AI reads**: short display-only extraction of cares / worries / hopes / open questions. These are not stored user fields and the Cares note is never rewritten.
- **Today candidates**: 3–5 core suggestions when eligible tasks exist, with up to 8 total when strong deterministic cares recall adds missing matches; each has a real task ID, project, status/priority/due, suggested hours, grounded reason and source:
  - `Cares match · “quoted text”` only when the quote appears verbatim in the Cares note.
  - `Board signal · <deterministic evidence>` copied from that task's computed signals.
- **Decision needed**: at most two conflicts, omissions or follow-up gaps (for example, a Cares worry about access while a Blocked task lacks Wait/When).

The server combines/pins results independently of the model:

- All deterministic urgent items are always present in the `urgent` section even if the model omits them. Urgent IDs and their parent/child family are never duplicated as regular candidates.
- Unknown, archived, already-in-Today, duplicate or out-of-family task IDs are dropped. Invalid quotes or evidence downgrade to grounded Board signal labels. Reason/decision bounds are enforced.
- **Beyond your cares** is built from deterministic lower-severity notices that did not become candidates or urgent items.
- **AI reads** and the memory-basis line explicitly state that the plan combines what the user wrote with whole-board records, and flag missing/conflicting/stale items. With no Cares note, planning runs from board signals, history and dependencies only.
- Oversized prompt/context or malformed model envelopes return the existing stable AI error categories; no partial state is written.

### Prompt preview and dialog

The **Today plan · all projects** dialog loads immediately on open with a loading state, a stable error message and **Retry**, and aborts the browser request on close/cancel; the server cancels the upstream call when the client disconnects. Its compact cares strip shows the raw Cares note (or an empty-state explanation), meta/`Updated Xd ago`/stale warning and **Edit**, which closes the plan dialog and opens the Cares editor; AI reads live in the **More** tab.

The dialog is kept compact with category tabs, in priority order:

1. **Cares** — candidates matched to the Cares note by the AI.
2. **High priority** — Very high / High priority work.
3. **Needs push** — urgent board signals, overdue/deadline risk, Blocked work and Delivering/acceptance waits needing the user's push.
4. **Other** — remaining identified work.
5. **More** — **Decision needed** (at most two entries), **Beyond your cares**, **AI reads**, memory basis, warnings and the collapsed **View prompt** panel fetching `POST /api/ai/prompt-preview` with `{ "kind": "today_plan", "request": ... }`. More uses the same compact two-column card grid and typography as task categories: decision entries and Beyond notices are compact cards without checkboxes, while AI reads, plan basis and warnings share a labeled meta card with View prompt.

Each task card is compact: custom checkbox (selection area toggles, unselected cards dim), truncated title, suggested hours and one-line meta (project, priority, status/attention chips, Cares match / Board signal source); the full AI reason is in the card tooltip. A small info icon button on every card opens the regular task detail dialog for that task (without toggling selection or closing the plan), so the full task fields can be reviewed before adding it to Today; closing the task detail returns focus to the card's info button. All tabs use a dense two-column grid on desktop and one column on narrow screens so a single task does not stretch across the whole dialog. The tab strip is a continuous row of bordered tabs; selecting a tab does not repeat its title below. Urgent and candidate entries with deterministic `cares_matches` route to the Cares tab. Default selection greedily checks tasks in Cares → High priority → Needs push → Other order only while they fit the remaining shared free hours. Urgent items are always included server-side and appear in their matching category tab. Unchecking an urgent item explicitly shows a compact single-line reminder above the footer (never a long list); urgent items omitted by the default capacity selection do not trigger it. Selecting more than the remaining shared free hours shows the overage in the single footer summary and disables **Add N to Today**.

### Explicit apply rules

`POST /api/today-plan/apply` is the only write from the planner. Body:

```json
{
  "items": [{ "task_id": "t1", "project_id": "p1", "bandwidth": 1.5 }],
  "replace_related": false,
  "force": false
}
```

- Validation runs before any mutation in one `LOCK`-protected atomic transaction. Success returns the complete board snapshot through the normal `createStore().mutate()` queue.
- Each task enters its **own project's** Today. Task status, priority, Attention, dates, progress, parent links, text and task action logs are untouched.
- Bandwidth uses the existing shared global capacity; over-capacity needs the existing `plate_force` setting and explicit force, while the planner dialog itself disables Add whenever the selection exceeds remaining free hours.
- Parent/child overlap requires explicit confirmation (`replace_related: true`); selecting both parent and child in the same batch is always rejected. Related entries are deactivated only after all validation succeeds.
- Archived tasks, missing tasks/projects, already-planned tasks, capacity conflicts and parent/child conflicts return HTTP 409 with structured `detail.code`, `detail.message` and `detail.conflicts`; nothing is partially applied.
- Split history records normal Today entry/bandwidth events; Cares saves write no task history.

## Privacy and non-goals

- Cares text and selected task context are only sent to the configured loopback AI proxy when the user opens and runs the planner, exactly like task enrichment. The board never scans ports, reads CC Switch credentials or logs prompt/output bodies/credentials.
- No background timer, automatic Today mutation or automatic plan scan runs for the Today Planner itself. Opening the planner and the deterministic badge scan are on demand/local. The separate [AI Inbox](ai-inbox.md) may run opt-in background scans, but it never mutates Today or starts an Agent automatically.
- This round does **not** add per-column AI fields/magic, change the workflow state machine, recreate workflow gates, or change existing Today entry rules. Suggestions are not applied automatically and the Cares note is never silently edited or cleared.

## Tests

Backend coverage in `tests/test_today_planner.py` covers Cares defaults, legacy focus→cares state/embedded/split/import migration with backups, no task history, global Cares history across legacy/split stores and projects, split-store Cares saves, cross-project scan scope, archived/subtask exclusion, parent/child dedupe, shared bandwidth, cares-independent urgent detection, read-only scan/preview, exact prompt preview vs generation, grounding/downgrade/urgent pinning, failure categories, atomic apply across projects and all conflict/capacity/force cases.

Frontend coverage in `tests/today-planner.test.mjs` covers the Cares entry, single-input editor and global history view, AI reads, deterministic badge view, plan dialog view model/selection/overage/urgent reminder, empty/stale cares messaging, apply payload safety and serialized store queue behavior. DOM behavior is verified with the isolated browser server as part of the feature check.
