# Global AI Inbox

## Automation implementation progress

The approved simplified design is in `docs/prototypes/ai-automation-overview.html`.
Production now includes **execution-result notifications, view-only navigation and the simplified automation workspace**:

- Automatic draft application, subtask creation, Agent launch and insight-task creation use separate private `execution_notification` items, retaining the originating Inbox run, actual target, counts and error details. Generation alone does not produce a success notification.
- **View task** opens Task detail and highlights the applied fields (or the newly created task title). **View subtasks** opens the parent detail and highlights its subtask section and the created children. **View Today** expands the existing Today area and highlights target cards. **View run** opens the existing Run detail and highlights its content. Failure notifications use **View details**, with no retry or confirmation hidden behind the button.
- Locator feedback scrolls the target into view and flashes briefly, then clears. Repeated clicks restart the feedback. Reduced-motion preferences use a static highlight instead. Notification navigation refreshes board state through the serialized store command queue and refuses to overwrite an open dirty task draft.
- Partial automatic draft application leaves a separate pending draft containing only unapplied fields, including requirement proposals; already applied fields are not offered for confirmation again. Manual apply behavior remains unchanged.
- Notifications remain separate from Agent results awaiting human adoption. The pending-suggestion count excludes notifications. Run details is in the Inbox's upper-right header and has seven columns: Time, Trigger, Project, Action type, Action scope, Changes, Automatic execution.
- Notifications are bounded by the existing private result retention limit (200). They are neither board tasks nor exported history.

### Simplified production entry points

- Inbox tools are Refresh (refresh icon), Run details (History icon), and Automation settings (gear). There is no close icon or separate Prepare with AI button.
- Automation settings replaces the right workspace, retaining Inbox, project-view navigation and Today. Its three sections are Triggers, Suggestions and Automatic execution. Save and Discard preserve independent project × action cells. On compact screens the Inbox overlay closes when settings opens; Inbox can still be reopened or dismissed outside the panel / with Escape.
- `inbox_automation.py` owns the production scan and process-local scheduler. Startup, interval, task-change and Agent-result triggers are independent opt-ins beneath Enable automation. The service observes changes every 15 seconds; intervals run on the next tick at or after their configured time. No automation runs while the service is stopped. Baseline observation and own automatic writes do not create task-change events.
- Event scans prepare actions only for the directly related task. Their context is restricted to that task and, for a subtask, its parent and same-parent siblings. Project scope also applies.
- The Open queue is capped at 10 messages. Generation reserves slots for the single global Today plan and due Insights, trims task/result suggestions to the remaining budget, and publication/projection hide older lower-priority Open rows while keeping handled history and notifications intact.
- Today planning produces one global suggestion covering all projects (`today:all:<batch>`, `project_name: All projects`) instead of one per project. Each plan entry keeps its own `project_id` when applied; automatic Today execution only applies entries for projects currently allowed by the project × Today permission.
- Insights generation is throttled to at most once per `insights_interval_minutes` (default 1440 minutes, i.e. daily) using the persisted `last_insights_at` timestamp. Other suggestion types keep their normal triggers.
- Manual Refresh sends `mode: append` or `mode: replace` and never executes automatic writes. Only open, non-notification suggestions cause the Cancel / Append / Replace unhandled prompt. Failed generation retains the previous queue. Successful replacement retains handled records and notifications; automatic triggers always append distinct batch keys, without content deduplication.
- Automatic applications recheck the current global switch and exact project/action cell after generation. Safe draft wording/evidence edits, ready subtask creation, Today additions, frozen Agent plans and ready-Today launch reuse existing operations. Requirement proposals and Agent result adoption stay manual. Active or unknown runs block another launch. Today additions respect prepared free bandwidth and the existing atomic capacity/ownership checks; unselected proposals remain available.
- Insight generation is throttled by `insights_interval_minutes` (default 24 hours) and is independent of task creation. Every prepared insight retains source and destination projects. Creation needs both the global Auto create insight tasks switch and the destination project's Create insight tasks cell. Source-project routing is the default; fixed routing requires an existing collection project. New tasks start in Backlog without Today membership or launch.
- The old scan helper/settings remain readable for compatibility. Requests without a simplified mode/settings retain their legacy preparation behavior, but manual HTTP refresh cannot invoke legacy automatic writes. The UI and service scheduler use only the simplified path.

Tests: `tests/test_inbox_notifications.py`, `tests/inbox.test.mjs`, and the locator/notification cases in `tests/inbox-browser.mjs`. All new execution tests use temporary private state and fake callbacks, never real AI or Agents.

New automation coverage is in `tests/test_inbox_automation.py`, including append/replace, failed generation, project/action permissions, mid-generation disabling, direct-task events, routing, Today notifications and duplicate-launch guards. Verification uses fake AI/executors and isolated state, not personal data. Changes remain uncommitted.

Verified integration: backend 653/653, Node frontend 222/222, isolated browser regressions 148/148. Desktop workspace and narrow-screen behavior were checked on the isolated `tests/browser_server.py` service at `127.0.0.1:12358`; that temporary service and browser tab were stopped/closed afterwards. No real AI or Agent execution was used for verification.

## Legacy implementation reference

The sections below describe the original stable-key scan and settings for compatibility; the simplified production behavior above supersedes their trigger, queue and automatic-execution semantics.

The **AI Inbox** is a collapsible notification center: board signals → optional precomputation → explicit review/execution → Done/Activity. It complements Today Planner, AI improve and Agent launch rather than replacing them:

- deterministic board scan produces grounded items even with AI disabled or offline;
- optional loopback AI enrichment adds a concise **Why now** and **Next step** to known items;
- a review draft or prepared Agent plan is created only on demand (or on opt-in), never silently applied or launched;
- every board write still goes through `main.py`'s `LOCK`-protected `update_state` transaction, daily backups, history collection and workflow rules.

## Sources and item shape

Items are built from the same read-only deterministic scan used by Today Planner (`today_planner.scan_board`) plus a few Inbox-specific signals. Sources cover all projects:

- tasks and subtasks: overdue/near-due schedule, High/Very high priority, urgent wording, Attention At Risk / Follow up, Blocked age, missing Wait/When, dependency waits and blocked-dependent counts, Delivering acceptance waits, stale updates, missing definition checks and missing due dates;
- open milestones with overdue/near target dates (with linked task count);
- shared Today capacity: over capacity, unallocated Today entries or empty Today;
- the global Cares note: matches as verbatim quotes on task items, plus a stale-Cares item (older than 7 days);
- recent update/history evidence (`No update Nd`) and dependency relationships.

Every item carries:

- `source.evidence` and `evidence` — deterministic strings copied from board signals or a verbatim Cares quote;
- `impact.scope` — task/subtask, parent/children count, blocked dependents, Today membership, milestone links or global Today capacity;
- `why_now` — why the item is surfaced now (AI override only when grounded by the supplied snapshot);
- `next_step` and `action` / `actions` — suggested action with a tier, eligibility and explicit approval requirement;
- stable `id` / `key` (for example `task:<task_id>`, `milestone:<project>:<id>`, `today:capacity`, `cares:stale`) and `source_revision` so repeated scans do not duplicate items and stale drafts/plans are detected.

Items are bounded (10) and sorted by severity/score. Lower-priority omissions are reported in snapshot warnings.

## Launcher UI and closed loop

The production Inbox uses the validated **Launcher list** interaction (Variant A):

- Each Open row shows only: task/idea title, one compact meta/why line, one primary action label, and a small overflow menu for Later/Ignore.
- Precomputed items open existing dialogs in **preloaded mode** — no second AI generation wait: AI improve uses the stored draft result, subtask plan uses the stored split response, Launch agent uses the stored frozen plan, Today Planner uses the cached plan, and Result review uses the saved run result. Cached drafts/splits can be reviewed and applied without loading AI settings or contacting the provider. All prepared draft fields remain visible, including fields outside the current stage's default selection.
- The row label and click share one artifact choice: usable frozen plan → fresh draft → fresh split → normal navigation. A missing/unreadable frozen plan is not advertised as a prepared review. Unprepared/stale draft and split rows say **Open task** and open Task detail without a hidden model call. **Launch agent** and **Today** clearly open their normal preparation/generation flows when no usable cache exists.
- Inbox draft/split actions open the existing AI improve / Plan subtasks dialogs directly as a single modal layer using store context and the normal recorded PATCH/subtasks transactions; no hidden Task detail dialog is stacked behind them. (Opening AI improve manually inside Task detail keeps its existing contextual layering.)
- Clicking the row does **not** expand a giant inline card. It opens the existing feature dialog:
  - AI draft -> existing AI improve popup, preloaded with the prepared suggestion when fresh (status tabs / field rail / Before-Suggested / Apply);
  - Ready Agent plan -> existing Launch agent dialog, preloaded with the exact frozen plan (Prompt / repo / agent / Approve & launch);
  - Subtask split -> existing Plan subtasks dialog with proposed subtasks and confirmation;
  - Run result -> existing Result review dialog;
  - Prepared Today plan -> existing Today Planner dialog with the cached plan;
  - Insight/Idea -> existing New task dialog, creating in the dedicated insight project;
  - Capacity/Today/milestone/Cares -> existing Today Planner / Gantt / Cares editor.
- When the action completes in the existing dialog, the Inbox reminder is marked Done and disappears from Open immediately, while remaining in **Done** and **Activity** with its outcome (for example `Launched · run-2`, `Applied 2 field(s)`, `Created task t1`).
- New follow-up events (for example an Agent run finishing after a launch) arrive as new Inbox rows, closing the loop instead of mutating an old card.
- Adopting/dismissing a run result, launching a prepared plan, applying a Today plan, applying an AI draft/split from the existing dialogs all mark the corresponding Inbox item handled through the normal completion/audit seam.
- Later/Ignore remain in their own tabs with **Restore to Open** in the small menu; the menu supports keyboard focus and Escape. Handled and deferred reminders retain bounded context even when their original signal disappears on a later scan. Done shows the actual selected-field/created-subtask count or result-review outcome, not an invented claim that every proposal was accepted.

### Trigger → review → execution → completion

| Item | Trigger / preparation | Review and explicit execution | Completion / follow-up |
| --- | --- | --- | --- |
| Task signal, no artifact | Deterministic priority, maturity, deadline or Attention scan | Open Task detail; generate AI only through its explicit controls | Navigation alone is not completion; Later/Ignore can clear the reminder |
| AI draft | Explicit generation or opt-in precomputation | Existing AI improve, preloaded; Apply selected fields using recorded board writes | Reminder Done; only applied field count is recorded |
| Subtask split | Explicit generation or opt-in precomputation | Existing Plan subtasks, preloaded; edit/select and Create | Reminder Done with created count; children remain ordinary independent tasks |
| Agent plan | Task in Today; explicit/opt-in preparation | Existing Launch agent with exact frozen Prompt/hashes; approve launch | Reminder Done; finished result creates a separate run reminder |
| Today plan | Explicit/opt-in precomputation | Existing Today Planner, preloaded; select and Add | Reminder Done; a freshly prepared plan reopens the plan reminder |
| Agent result | Local ledger contains a finished parsed result awaiting a decision | Existing Result review with saved output; Adopt or Dismiss | New run reminder Done, retained across scans; open questions can become insights |
| Failed/unknown run | Local ledger failure or unresolved reservation | Existing Run detail, not an empty Result review; inspect/reconcile explicitly | Ignore/Later available; opening the log never silently retries or completes it |
| Insight/idea | Grounded AI idea or saved run open question | Existing New task dialog; confirm title/project creation | One Backlog task, reminder Done; duplicate protection remains intact |
| Capacity/milestone/Cares | Deterministic board signal | Existing Planner/Gantt/Cares editor | Normal feature writes remain authoritative; navigation alone does not mark Done |

**Reminder boundary:** Done acknowledges handling this notification, not delivery, acceptance, a workflow transition, or acceptance of all AI proposals. Stable task reminders remain handled until restored; run follow-ups have independent run IDs. Explicitly preparing a new Today plan after applying the old one reopens that reminder. No new automation defaults are enabled by these refinements.

## Maturity, readiness and precomputation

Every task item carries a deterministic `maturity` assessment computed from its definition fields and scope:

- `ready_to_start` — Pain, Value, Scope, Deliverable, Criteria, Who and Decide are complete, the task is not blocked/in delivery, and no split is suggested. It adds a `Definition ready to start` signal and marks the item **Ready**; the **Ready** tab and header count highlight these tasks and prepared plans.
- `needs_split` — The definition is complete, the task is top-level with no children, and scope heuristics (estimate ≥ 8h, description ≥ 500 chars, ≥ 4 criteria lines, or estimate ≥ 6h with ≥ 3 criteria lines) suggest splitting. A **Prepare subtask split** action proposes direct subtasks using the existing AI subtask-plan contract.
- `needs_definition` — Missing agreement/definition fields or in-progress Ship/Approach. The item lists the missing labels.
- `blocked` — Blocked tasks are surfaced as blocked rather than ready.
- `idea` — Sparse Backlog items are recognised as immature ideas instead of pretending to be ready.

Prepared artifacts are cached privately and invalidated by source revision/fingerprint:

- **Review drafts**: generated on demand or by opt-in `auto_draft_tasks` (max 2 per scan, once per source revision). Each draft is a concrete field-by-field suggestion (before/suggested/reason/kind) still pending review by default.
- **Safe draft auto-apply**: opt-in `auto_apply_safe_drafts` applies only non-proposal (`wording`/`evidence`) changes from pending drafts on tasks currently in Today, through the normal locked board transaction/history/conflict guard. `proposal` changes (new requirements) always stay for explicit review.
- **Subtask split proposals**: generated on demand or by opt-in `auto_prepare_splits` (max 1 per scan). Show summary, definition gaps/questions and proposed subtasks. **Create N subtasks…** requires a second explicit confirmation and validates the parent is still a top-level task at a supported stage; `stale_split` returns 409 without partial writes if the task fingerprint changed or a proposed title collides with an existing child.
- **Prepared Today plan**: the existing `today_planner` AI plan can be precomputed by opt-in `auto_prepare_today_plan` when AI scan runs (or manually from the capacity item). The cached plan appears as a `today:ai_plan` item with **Review prepared Today plan**, opening the existing Today Planner dialog with the prepared plan and its exact selection/apply rules. When the board changes, the cached plan is marked stale on the next scan and the item points to regenerate via **Open Today Planner** instead.
- **Prepared Agent plans**: opt-in `auto_prepare_agent` prepares frozen plans (max 2 per scan). No Agent is launched unless `auto_launch_ready_today` is also enabled.
- **Ready Today auto-launch**: opt-in `auto_launch_ready_today` (default **false**) checks tasks already in Today whose deterministic maturity is ready for an Agent (core definition complete, not blocked, no split suggested, no missing in-progress Ship/Approach, no active/unknown run). It prepares a fresh frozen plan if needed and launches at most one run per scan through the normal `prepare_plan` → `dispatch_plan` approval/safety/ledger path. Failures are recorded once per source revision and are not retried automatically; task workflow status is not changed by a launch.

## Historical run scan

The deterministic scan also reads the local `.kanban-dispatch` ledger (read-only) and surfaces:

- finished runs with a parsed `kanban.result.v2/v1` result and pending adoption decision — **Review Agent result** with summary, field/artifact counts and first open question; the action opens the existing **Result review** tab where adoption remains explicit and conflict-checked;
- failed runs — **Review failed Agent run** with the error and a link to the run detail;
- reserved/worktree-created/unknown runs — **Reconcile Agent run** so unresolved reservations get attention instead of being retried blindly;
- open questions from finished runs (even already-decided historical runs) — extracted as **Insight** idea items with source run/task provenance. These are standalone candidates for a dedicated project (default `AI Inbox`, configurable with `insight_project_name`). **Create task…** can be confirmed manually, or opt-in `auto_create_insight_tasks` auto-creates them as Backlog tasks in that project via the normal board transaction/history and records `idea_task_created` with trigger `auto`. The project is created on demand if missing; existing ideas/tasks are not duplicated.

This lets the Inbox remind you which run outputs are ready to confirm/record back into a task without duplicating the existing adoption path. Each Inbox reload also reconciles notifications from the **local ledger**, so a recorded finished result appears without enabling background/AI scan. It does not poll/control Agents or mutate the ledger/task data; only private Inbox notification context is updated. External execution must first record its outcome in the existing dispatch ledger.

## Captured ideas and reminders

When opt-in AI scan runs, the model may optionally return up to 4 `ideas` grounded in supplied text (`title`, `description`, `project_id` from the supplied projects list, and a verbatim `evidence` quote that must appear in the supplied payload; ungrounded/unknown-project ideas are dropped). Ideas are stored privately in `.kanban-inbox/state.json` and appear as **Idea** items:

- they are not board tasks until you explicitly confirm **Create Backlog task…** (second click; creates one Backlog task in the idea's project through the normal locked board transaction/history);
- related existing tasks in the same project are noted as evidence when keywords overlap;
- ignore/snooze/restore work like other items, so an idea can be revisited later (snooze presets 4h/1d/3d) and surfaces again when its snooze expires or related work appears.

## Automation tiers

| Tier | Example | Behavior |
| --- | --- | --- |
| Read only | Open task, open milestone, open Today Planner, open Cares note | Navigation only; no model call or board write. |
| Review draft | Generate review draft | Calls the existing loopback whole-task AI improve contract and stores a pending draft in the Inbox for review. Nothing changes on the board until explicit apply. |
| Prepared Agent plan | Prepare Agent plan | Calls the existing `orca_dispatch.prepare_plan` with a task that is already in Today Focus. Freezes the exact Prompt in `.kanban-dispatch/plans/`; creates no worktree and starts no Agent. |
| Explicit approval | Approve & launch Agent, Apply draft | Requires a second explicit confirmation. Agent launch binds the exact frozen `plan_id` + `prompt_hash` + `input_hash` and verifies the task is still in Today. Draft apply verifies every field's launch-time `before` value and writes only allowlisted AI fields through the normal board transaction/history. |

Product boundary: automatic board writes and Agent launches are **off by default** and only possible through explicit opt-in settings. Safe draft edits, run-derived insight tasks, and ready Today launches use the existing locked board/Agent safety paths, conflict guards, duplicate protection and audit; everything else stays explicit approval. Workflow status transitions and Agent launches never bypass existing gates.

## Background scan and opt-in

Inbox settings live in the private ignored `.kanban-inbox/state.json`:

- `background_scan_enabled` (default **false**): a single in-process asyncio loop wakes every 15 seconds and runs a scan at most once per `scan_interval_minutes` (1–1440, default 15). No external service or timer daemon is required. Only the local board process scans while it is running.
- `ai_scan_enabled` (default **false**): explicit/manual refreshes and background scans also call the saved loopback-only AI profile to enrich items. If disabled, scans are deterministic and model-free. Ignored/snoozed/done items are excluded from the AI payload.
- `auto_prepare_agent` (default **false**): after a scan, prepare at most two frozen Agent plans for eligible open items (task in Today, high-signal task item), once per source revision. Failure is recorded per item and not retried automatically for the same revision; no Agent is launched.
- `auto_draft_tasks` (default **false**): after an AI scan, generate review drafts for up to two eligible tasks, once per source revision. No draft is applied automatically.
- `auto_prepare_splits` (default **false**): after an AI scan, prepare at most one subtask split proposal for a mature large task, once per source revision. No subtasks are created automatically.
- `auto_prepare_today_plan` (default **false**): after an AI scan, run the existing Today Planner AI contract and cache the plan for review. Nothing is added to Today automatically; stale caches are flagged on later scans.
- `auto_apply_safe_drafts` (default **false**): apply non-proposal draft field edits on Today tasks automatically; conflicts/stale values are still rejected and recorded.
- `auto_launch_ready_today` (default **false**): auto-prepare and launch at most one ready Today Focus task per scan using the normal frozen-plan/dispatch safety checks; no active/unknown run duplicates.
- `auto_create_insight_tasks` (default **false**): auto-create Backlog tasks in the dedicated insight project for new run-derived open-question insights.
- `insights_interval_minutes` (default **1440**): minimum minutes between Insights generation runs (1–43200). The scan records `last_insights_at` and skips Insights with a warning until the interval elapses; other suggestion types continue normally.
- `insight_project_name` (default **AI Inbox**): name of the project used for run-derived insight tasks; created on first use or reused if a project with that name exists.

Manual **Refresh** runs a deterministic scan; if AI enrichment is enabled it also runs the AI pass. A manual scan never changes board data or creates backups (the read-only snapshot provider is used). Background or AI failures are recorded as failed runs while deterministic items remain visible and usable.

**Prepare with AI** is the visible one-time preparation entry point. It requests AI enrichment, up to two task drafts, one eligible split and a cached Today plan even when all saved settings are off. It does not enable settings, apply edits, create tasks, prepare/launch Agents or add anything to Today, even if automatic-write settings were previously enabled. Clicking a prepared row then opens the existing prefilled dialog without another AI request. Repeat preparation reuses fresh drafts/splits and retries their failed attempts; bounded batches mean not every task is prepared in one pass. A scan failure's Retry performs this same AI preparation instead of silently switching to a model-free scan.

The status explicitly says **AI not run** for deterministic-only scans. **AI enrich scan** only supplies Why/Next step text, not dialog prefills. Saving draft/split/Today preparation enables its required AI scan and immediately refreshes; Background scan is needed to repeat it automatically. Preparation requests allow six minutes for the bounded sequence of model calls; individual calls keep their existing timeout limits.

## Result states, retry, cancel, audit

- Item states: **Open**, **Later** (snoozed until an ISO time; presets 4h / 1d / 3d), **Ignored** and **Done** (handled reminder). Restore clears the state. State and bounded reminder context survive rescans; expired snoozes read as Open. Retention uses the private store's existing item-state limit (400), not unbounded history.
- Runs have explicit statuses: `running`, `succeeded`, `failed`, `cancelled`, with stable error `code`/`message`. A failed item keeps its latest run error and offers **Retry** using the same action. Drafts/plans can be regenerated or discarded.
- Cancel: client disconnect cancels the request via the existing boundary; the Inbox also exposes `POST /api/inbox/scan/cancel`, `POST /api/inbox/items/{id}/cancel` and `POST /api/inbox/runs/{id}/cancel`. Prepared plans are cancelled by **Discard plan** (the frozen file remains unattempted and cannot be approved from the Inbox). Interrupted running jobs from a previous server process are marked cancelled/failed on startup and audited.
- Duplicate/concurrency protection: a running scan blocks a second scan (`409 busy`); a running item action blocks another action on the same item; prepared plans are reused only for the same item/source revision; a plan already launched/attempted cannot be launched again through the Inbox.
- Audit trail: `.kanban-inbox/state.json` stores bounded audit entries (scan, AI failure, ignore/snooze/restore, draft generated/applied/failed, plan prepared/approved/discarded, cancellation, settings changes, interrupted recovery) with actor `local-user`/`background`, trigger, item key and run id. Prompt/output bodies and credentials are never written to audit. The Inbox **Activity** tab shows the audit trail.

## Integration with existing features

- **Today Planner**: capacity/milestone/cares items open Today Planner directly; Today's urgent/notice scan remains the single deterministic source for plan candidates and urgent badges. Inbox does not duplicate or change the Today plan contract.
- **AI improve**: draft generation reuses the existing `task_enrichment.EnrichmentService.improve_task` contract, prompt configuration, target defaults, related-task context and tolerant validation. Review drafts are stored separately; applying them uses the same allowlisted fields and conflict semantics (stale `before` returns `409 stale_draft` without partial writes). The existing AI improve dialog and `POST /api/ai/task-improve` remain unchanged.
- **Agent launch**: prepared plans use the same `orca_dispatch.prepare_plan` / `dispatch_plan` functions and ledger. Approving a plan from the Inbox is equivalent to approving the exact frozen plan in the launch dialog; task status/Today are not changed by a launch. Prepared plans still respect the existing Today Focus prerequisite.
- **Cares**: the global Cares note is read as untrusted data; Inbox never rewrites it. The stale-Cares item links to the existing Cares editor.

## Privacy and storage

- All Inbox endpoints are local-only (`require_ai_request`: loopback host, same-origin and no cross-site fetch).
- `.kanban-inbox/state.json` (directory/file mode 0700/0600) is private and ignored by Git, outside `data.json` / `history.json`, exports and board backups. It is written atomically with fsync; corrupt state fails clearly instead of resetting.
- AI scan/drafts send only the bounded deterministic Inbox snapshot/task context to the configured loopback endpoint using the existing client concurrency slots, timeout/error categories and redaction. No prompts, responses, credentials or provider envelopes are logged.
- Non-goals: no default-on automatic Agent launch/draft application, no unsupervised Agent control, no merge/push/deploy, no new dependency/service, no provider credential storage. The explicitly opted-in exceptions are listed above.

## API

All routes require the local loopback/same-origin guard. Item actions resolve by stable item id.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/inbox` | Current projection: status, settings, items, results/runs, summary, warnings and activity |
| PUT | `/api/inbox/settings` | Update opt-in settings (`background_scan_enabled`, `scan_interval_minutes`, `ai_scan_enabled`, `auto_prepare_agent`) |
| POST | `/api/inbox/refresh` | Run a manual scan (`{use_ai?, auto_prepare?, prepare_artifacts?}`; defaults follow saved settings; `prepare_artifacts: true` requests one-time AI previews only) |
| POST | `/api/inbox/scan/cancel` | Cancel a running scan |
| POST | `/api/inbox/items/{id}/ignore` | Mark ignored |
| POST | `/api/inbox/items/{id}/snooze` | Snooze with `{hours}` (1–336) |
| POST | `/api/inbox/items/{id}/restore` | Return to Open |
| POST | `/api/inbox/items/{id}/draft` | Generate a pending review draft (loopback AI) |
| POST | `/api/inbox/items/{id}/complete` | Acknowledge handling after the existing dialog succeeds (`kind`: `draft`, `split`, `plan`; optional `detail`, allowlisted applied `fields`). Does not write board data or validate execution by itself. |
| POST | `/api/inbox/items/{id}/discard-draft` | Discard a pending draft |
| POST | `/api/inbox/items/{id}/apply-draft` | Explicitly apply draft fields (`{fields?}`); returns complete board state; `409 stale_draft` on conflict |
| POST | `/api/inbox/items/{id}/prepare-split` | Prepare a reviewable subtask split proposal (loopback AI) |
| POST | `/api/inbox/items/{id}/discard-split` | Discard a pending split proposal |
| POST | `/api/inbox/items/{id}/apply-split` | Explicitly create proposed subtasks (`{confirm: true}`); returns complete board state; `409 stale_split` on stale/changed parent |
| POST | `/api/inbox/items/{id}/create-task` | Explicitly create one Backlog task from a captured idea (`{confirm: true}`); returns complete board state |
| POST | `/api/inbox/today-plan/prepare` | Prepare and cache an AI Today plan for review; never modifies Today |
| POST | `/api/inbox/items/{id}/prepare-plan` | Prepare a frozen Agent plan (task must be in Today) |
| POST | `/api/inbox/items/{id}/approve-plan` | Explicitly approve and launch exact prepared plan (`plan_id`, `prompt_hash`, `input_hash`, `confirm: true`) |
| POST | `/api/inbox/items/{id}/discard-plan` | Discard a prepared plan pointer |
| POST | `/api/inbox/items/{id}/cancel` | Cancel the item's running action |
| POST | `/api/inbox/runs/{id}/cancel` | Cancel one running Inbox run |

## Tests

Backend coverage in `tests/test_ai_inbox.py` covers whole-board deterministic sources/evidence/impact/actions, maturity/readiness and split detection, local read-only refresh and audit, opt-in background interval and settings validation, job cancellation, AI enrichment grounding/unknown-id filtering, AI failure degradation and retry, ignore/snooze/expiry/restore persistence, draft generation/review/apply with history in legacy and split stores, stale-draft conflict without writes, failed-draft retry, subtask split proposal/confirmation/stale guard, grounded idea capture and explicit task creation, run-insight extraction and dedicated insight-project manual/auto task creation, historical run review/failure scanning, opt-in auto-draft/split/prepared-Today-plan, auto-apply safe draft edits with proposal protection, auto-launch ready Today tasks once, exact-plan preparation/approval/duplicate protection, opt-in auto-prepare cap, and corrupt-store failure without touching board state.

Frontend coverage in `tests/inbox.test.mjs` covers Open/Done/Activity tab counts, status and AI failure views, item evidence/action/draft/plan/split/maturity view models, exact plan approval payload, shared launcher labels/navigation (including stale/missing artifacts), cached Today routing, run detail vs result review, selected completion fields, and snooze presets. `tests/inbox-browser.mjs` adds single-layer offline preloaded draft/split review and selected execution to `/__tests__`. Backend regressions also cover retained Done context, selected completion fields, invalid completion payloads, new Today plan reopening, and local-ledger follow-ups without a rescan. The lightweight prototype at `docs/prototypes/ai-inbox-closed-loop-prototype.html` uses only in-memory fixture data; Variant A includes Later/Ignore/Restore and Refresh preserves decisions (its Later preset is a simulation, not a wall-clock scheduler).
