<!-- SDLC-Dir: docs/sdlc/20261231-163935-ai-automation-design-restoration -->
<!-- Branch: feature/ai-inbox-auto-plan -->
# AI automation restoration specification

Status: approved implementation basis; implementation acceptance remains partial. Updated: 2026-12-31, Asia/Shanghai.
Authorization: the user approved the design and explicitly authorized coding in the current worktree. No deployment or commit authorization.
Sources: `intent.md`, [audit](../../ai-automation-design-audit.md), approved Demo/Overview and existing domain contracts. Requirement IDs below reference the audit. Proposed interfaces are design notation, not existing APIs.

## 1. Product invariants

1. A trigger prepares new suggestions for enabled types. Execution permission never determines whether an otherwise eligible suggestion is prepared.
2. Manual Refresh prepares only. Automatic triggers append and may execute authorized actions; they never warn, replace older suggestions or compare AI content with previous batches.
3. There are seven suggestion types and six execution columns. `follow` has no automatic mutation column. `agent` and `launch_today` are independent permissions, even though they share dispatch interfaces.
4. Each suggestion has one discoverable primary action. Preparing several actions for the same task creates distinct rows, not hidden artifacts behind one priority-selected button.
5. Existing-task requirement proposals and Agent-result adoption are manual. Progress, workflow status, ownership, Today membership and dispatch state remain independent.
6. Actual board changes use existing transactions/history. Prepared artifacts remain private. Launch uses frozen plans and current safety checks; active or unknown runs prevent another launch.
7. Execution notifications are separate view-only items, never unhandled suggestions or result-adoption prompts.
8. Preparation uses one frozen scoped snapshot. Execution checks current authoritative state, including complete global Today occupancy, inside the existing safety seam.

## 2. Interface restoration

### 2.1 Inbox and review

Keep the compact launcher: title, brief reason/meta, primary action and handling menu. Right-hand tools are Refresh, History (`Run details`) and gear (`Automation settings`), with English accessible names/tooltips and no close icon. Retain Open, Done, Later, Ignored and Activity semantics. Done means this suggestion is handled, not that its task is complete.

Refresh confirmation counts only unhandled suggestions, excluding execution notifications and handled items. Choices: `Cancel`, `Append`, `Replace unhandled`. Cancel does nothing. Replacement captures eligible old item IDs at request start; it must not delete suggestions arriving later or erase unrelated draft sessions.

Prepared content opens existing interfaces without implicit regeneration: `draft`/`follow` → AI improve; `split` → Plan subtasks; `today` → Today Planner; `agent`/`launch_today` → Launch dialog; Agent result → Result review; `insights` → existing task-creation confirmation/editor. Explicit retry/regeneration is a separate action. Cached content remains readable offline.

Support ready, stale, generation-failed, execution-failed and partially-applied explanations without changing the independent handling state. Failed saves preserve drafts; dirty task sessions still prevent unsafe closing/navigation. Applying selected draft fields retains all unapplied changes/questions. Applying selected Today proposals retains unselected proposals.

### 2.2 Automation settings: approved Demo, not a redesign

Display in the right workspace, leaving Inbox/project navigation/Today available. Preserve the Demo's layout, spacing hierarchy, typography and selected-card treatment in `ai-automation-demo.html` and `renderConfig()`; adapt only app integration and non-simulated wording.

| Section | Required structure and order |
| --- | --- |
| Automatic triggers | Enable automation; four trigger cards; Time interval (minutes); append/no-dedup explanation; direct-task/family-context explanation. |
| Suggestion types | Project scope first; seven two-column suggestion cards; explanation that triggers create fresh suggestions and blocker analysis is not a recurring reminder. |
| Automatic execution | Project × action table, caption and six independent columns; manual-refresh/proposal/result-adoption explanation; Insight tasks heading, creation switch, destination, collection project, complete routing/readiness explanations. |

Every section shows `Current draft`: automation enabled/paused, selected types and per-project execution summary. Footer: `Unsaved changes`/`Settings saved`, `Save settings`, `Discard edits`. It stays visible without obscuring controls: reserve footer space and scroll padding; focused controls remain visible. Cards collapse on narrow screens; the permission table has contained horizontal scrolling and row/column headers. Use explicit matrix-cell accessible labels `Project · Action`.

Switching sections captures the same draft, never saves. Save failure retains edits and displays the error. Discard restores the last saved settings. Navigating away with unsaved changes asks before discarding. Defaults remain current safe defaults, not Demo fixture values.

The exact persisted setting mapping is audit §6: keep existing names and one meaning per field. Legacy switches are not shown in this settings interface and cannot silently enable new automatic actions.

### 2.3 Run details and notifications

History opens a right-workspace `Run details` page, distinct from the existing Agent Run detail dialog. Seven columns: Time, Trigger, Project, Action type, Action scope, Changes, Automatic execution. English display labels translate internal IDs; `Yes` means an automatic execution was actually attempted, not merely that its cell was enabled. Failure/zero-change text remains explicit.

Generate and execute are distinct records. Never infer historical Changes from a surviving item, current task, notification or audit text. Freeze project labels and scope at the operation. Task ID is the task scope; project/global planning uses `Current project`/`All projects`, with stored IDs available for navigation.

Notifications open existing task/subtasks/Today/run interfaces by actual IDs and briefly highlight the target; repeated clicks restart highlighting and reduced-motion users receive static highlighting. Failure notifications open details only, never secretly retry. If a target is deleted, show an English unavailable-target message rather than navigating to a different task.

UI coverage: UI-01–04/14–15/20 → §2.1; UI-05–13 → §2.2; UI-16–19 → §2.3.

## 3. Module interfaces and data ownership

Keep a small coordination interface in `inbox_automation.py`; avoid placing generation, authorization, projection and board writes in one interface with a full-state escape hatch.

| Module / proposed interface | Contract |
| --- | --- |
| Scope preparation: `build_generation_context(snapshot, settings, trigger, target_task_id, source_run_id)` | Returns a frozen allowed context, explicit direct targets, global capacity facts and provenance. Validates IDs and project-scope eligibility. Never supplies unrelated task content to task-event generators. |
| Preparation: `prepare_suggestions(context, enabled_types, adapters)` | Produces typed artifacts plus per-action failures. Each type can prepare independently; generic enrichment failure does not block the other types. No board writes or Agent launch. |
| Execution: `execute_prepared(suggestion, latest_settings, adapters)` | Manual triggers are refused for automatic execution. Rechecks exact project/action and existing mutation/dispatch guards. Returns actual outcomes; cannot relabel generation as a write. |
| Private store: publish batch / record outcome | Serializes private-store changes under its existing lock. Publication atomically merges with current handled states and freezes records; does not hold the lock during AI/runner calls. |
| Observation: observe committed task changes / collect new run results | Produces direct-task trigger inputs with source run IDs. Reuses dispatch collection; no persistent event bus or terminal-resume system. |
| UI adapter: open prepared artifact / open execution target | Uses existing popups and store mutation queue. A view action cannot call execution. |

Adapters reuse `EnrichmentService`, Today/subtask payload builders, `orca_dispatch.prepare_plan()`/approval, existing main.py mutation callbacks and InboxStore. The coordinator receives explicit generation context rather than handing generators the original unrestricted `state_provider`.

Board/history files own real tasks, Today and normal events. InboxStore owns settings, suggestions, prepared artifacts, operation records and notifications. Dispatch owns exact plans, runs, reports and artifacts. Existing AI settings and editable Prompt configuration remain authoritative; no duplicate endpoint, credentials or templates in automation settings.

### 3.1 Scope rules

| Trigger | Eligible targets | Context |
| --- | --- | --- |
| Manual/startup/interval | Enabled types within selected project(s) | Existing bounded related context within that project scope; Today receives global capacity facts separately. |
| Task changes | Direct changed task, if its project is in scope | Direct task only; for a subtask, its parent and same-parent siblings may be contextual evidence, not automatic action targets. |
| Agent results | Direct run task, if in scope | Same family boundary plus the exact triggering run/report/structured result and artifact references. |

For events, project scope is a filter, never a fan-out instruction. Event Today proposals may target only the direct task. Event insights must derive from that task/run, not an unrelated project scan. A deleted target records a skip and does not fall back to project generation.

Global capacity facts include capacity and occupied hours across all projects, with only aggregate out-of-scope facts passed to the model. Do not pass unrelated task descriptions just to compute occupancy. Candidate IDs, permissions and application checks remain separate from those aggregates.

## 4. Seven preparation paths and six execution permissions

| Type | Prepared artifact / review | Automatic execution |
| --- | --- | --- |
| `draft` Improve task | Existing field-change schema: before/after/reason/kind, questions/warnings and source fingerprint. Open AI improve. | Source-project `draft`; apply permitted wording/evidence through existing allowlist and field conflict checks. Retain proposals/unapplied fields. |
| `split` Split task | Existing subtask plan, summary/gaps/questions, parent fingerprint and editable rows. Open Plan subtasks. | Parent-project `split`; reuse exact parent/stage/title/atomic creation rules. Report created IDs; no automatic parent/child workflow synchronization. |
| `today` Today planning | Existing schema v2 with candidate/project IDs, hours/reasons, global capacity snapshot and relevant revision facts. Open Today Planner. | Per-candidate project `today`; only authorized candidates within current global capacity. Existing atomic application, parent/child and ownership checks, no implicit force or replacement. |
| `follow` Blocker and risk analysis | Distinct task-improvement artifact focused on `checks.next`, `attention_note` and evidence/questions/decision needs. Open AI improve, as Demo `draftResult("follow")`/`openTaskResult()` does. | None. Suggestions remain manual and do not clear a blocker, move workflow or create reminders. |
| `agent` Agent plans | Existing options/template/Prompt preparation with frozen plan/input hashes and exact source snapshot. Open Launch dialog. | Source-project `agent`; existing approval checks, exact frozen plan and active/unknown guard. |
| `launch_today` Auto launch ready Today tasks | Independently enumerate ready active Today tasks and prepare frozen plans even without execution permission. Open the same Launch dialog. | Source-project `launch_today`, not `agent`. Require active Today, In progress, scope/approach, unchanged plan inputs and every existing launch guard. |
| `insights` Auto generate insights | Title, description, `checks.scope`, `checks.deliverable`, `checks.criteria`, source project/task/run, evidence references and frozen destination ID. Open existing create-task flow with all fields preloaded. | Global creation switch AND destination-project `insights`. Create one Backlog task with provenance, no implicit Today/launch/result adoption. |

The six columns are `draft`, `split`, `today`, `agent`, `launch_today`, `insights`. Unchecked actions stay reviewable. Authorize against current settings immediately before the existing write/dispatch call, with serialized settings-update/execution admission so a switch disabled before admission prevents execution. This does not claim to cancel an external launch already admitted.

### 4.1 Follow and insights must be real preparation, not aliases

Reuse the task-improvement field schema for follow with an explicit blocker-analysis instruction and allowed output fields; generic why/next row enrichment is not a substitute. Validate before values and keep its output in a separate type-specific artifact/row. Its content can identify people, missing evidence or decisions but never contacts anyone or executes the next step.

Insights have a separate validated generation input, using existing AI client/settings/Prompt mechanisms. They may inspect scoped task evidence even if the deterministic signal list is empty. An empty project with no usable evidence produces an explicit no-insight outcome, not an invented task. Run open questions may be grounded sources; legacy merging into a special `AI Inbox` project must not run for new batches.

Source and destination are separate IDs. Fixed routing does not overwrite source task/run provenance or inherit source permissions. Setting changes affect newly prepared insights only. Missing destination fails explicitly with the original artifact retained; no fallback project or name lookup.

Creation passes all validated checks through `TaskIn`/`append_new_task()` and adds source references through the existing normal creation/history seam. If the current schema lacks dedicated provenance fields, use a structured creation-history payload plus a readable source block in the description rather than dropping provenance or inventing a new repository-wide domain model. Navigation uses returned created task/project IDs, never the last task or a matching project name.

### 4.2 Stale and partial application

Draft compares selected before values; split uses existing fingerprint/stage checks; dispatch uses frozen plan hashes and existing approval checks. Today stores preparation facts for candidates and global occupancy. Relevant changes mark it stale, and Apply rechecks current facts under the board lock; unrelated task wording alone need not invalidate a plan. UI must not force `stale=false` for new batch items.

Successful partial application produces an immutable outcome, a view-only notification and remaining proposals in the same suggestion. It does not mark the whole item Done until nothing actionable remains. Authorized Today candidates are selected in the existing plan order and constrained by current global capacity; deferred/unselected candidates remain reviewable. A rejected atomic write makes no partial board changes.

## 5. Trigger timing and observation

### 5.1 Approved timing

- Startup fires once per app process startup when enabled. No reconstruction of previous jobs or Agent sessions.
- First interval is due one configured interval after process initialization/interval enablement; startup does not also imply an immediate interval run. Setting an interval resets that timer prospectively.
- Serialize generation with the existing busy mechanism. An interval while busy becomes one pending interval request; there is no backlog of missed timer ticks. Task/run events retain their direct target/source identity rather than becoming a global scan.
- No promise of every intermediate edit: committed changes to one task while generation is busy may coalesce to its latest committed state. Different task targets and different result sources remain distinguishable. No AI-content deduplication is involved.

### 5.2 Task changes

Observe changed task IDs from successful board transactions, not only a scheduler fingerprint baseline that is reset after a long scan. Capture before/after inside the existing transaction; notify the in-process observer after successful publication and after releasing the board lock. Existing reads/migrations are not user task-change events.

Pass mutation origin from automatic execution through the existing mutation request/callback seam. Its own committed writes do not recursively schedule the same automation. User writes that occur during generation remain queued. Task deletion records an unavailable target instead of widening scope. Interval/startup scans still see all permitted current state on their next run; no durable event queue is proposed.

### 5.3 Agent results

Use the existing dispatch live listing/collection path, not ledger-only final-state reads. The observer can collect completed reports without a user opening Run details. Only existing tracked runs are inspected; no agents are launched during observation. Preserve the source run ID and result identity/fingerprint in the trigger.

Remember which newly collected result identities were delivered for observation, so repeated polling of the same report is not a new result event. This is event identity tracking, not AI-suggestion deduplication. A later actual new result event creates a new batch. Collection failures record an observation error and leave already prepared suggestions readable; they must not pretend a result is complete. Result adoption stays manual.

Both the observer and `GET /api/inbox` use the same non-legacy projection contract. New-config GET must not rebuild/replace generated result rows or reroute insights. Old routes/tests may retain an explicitly isolated legacy adapter; reading new state cannot invoke legacy generation/merge side effects.

## 6. Publication, failures and historical facts

### 6.1 Batch lifecycle

Capture trigger, scope, source IDs, settings and board snapshot; prepare independent actions locally; publish new rows and generation records in one private-store update; then execute eligible actions and publish each actual outcome. A running status is not a succeeded scan. Preparation results and handling states are separate.

Recommended Demo-consistent Replace behavior: replace captured old unhandled suggestions only when at least one new actionable artifact prepared successfully; publish successful artifacts and explicit failed-action rows together. All-failed or cancelled generation retains old suggestions. No eligible output retains old suggestions with `No new suggestions prepared`. Whether partial success should instead preserve all old items is a review decision (§9), not a hidden default.

On cancellation before batch publication, retain old content and record cancellation. Once published, do not roll back unrelated user changes. Cancellation prevents further automatic actions, not reversal of already committed writes or dispatch.

Per-action failures do not block other independent preparation paths. Automatic execution checks current settings and latest safety guards for each action. Execution failure retains the prepared artifact, records actual zero/partial outcomes and offers manual review; retry is explicit, not a new automatic execution loop.

### 6.2 Board commit versus private publication

Board/history and Inbox private storage are separate transactions. Do not promise cross-store atomicity. Publish an execution-attempt record before invoking the board/dispatch seam; after it returns, save actual IDs/counts and the notification. If outcome publication fails after a board commit, report uncertainty and stop further automatic actions in that batch. Never retry the write merely because its Inbox receipt is missing.

On restart, interrupted attempts are shown as outcome-unknown, view-only pending inspection of existing task history/run detail. There is no automatic reconciliation, resumption or replay. Existing per-item duplicate submission and dispatch unknown-run guards remain. Cross-batch identical suggestions are allowed, but they do not bypass current field fingerprints, Today membership or dispatch safety checks.

### 6.3 Private records

Extend current private structures rather than creating a job platform:

```text
Suggestion: unique batch-local ID, batch ID, generated time, trigger,
  type, source project/task/run, target project/task, preparation fingerprint,
  typed artifact/pointer, artifact status, independent handling state,
  remaining proposals, error;
  insight: evidence references + frozen destination;
  Today: relevant revision/capacity facts;
  dispatch: frozen plan pointer/input hashes.

Operation record: time, trigger, phase (prepare/execute), type/action,
  project IDs and name snapshots, explicit scope kind/IDs,
  actual counts/changed fields/created IDs/run pointer, outcome/error,
  automatic attempt flag, source IDs, suggestion pointer.

Notification: originating operation, actual target IDs and focus locator,
  concise success/failure summary, view-only action.
```

Source text/model output cannot set arbitrary target IDs or automatic flags. Validate IDs against preparation context and derive historical outcomes from real return values. Freeze records even when suggestions are removed, projects renamed or notifications trimmed.

Keep unhandled suggestions and their artifacts reachable: do not apply legacy result/enrichment caps by silently deleting open work. Retain existing bounded history with explicit pagination/retention disclosure; historical rows must remain self-contained within the retained window. No automatic retention change or deletion of existing personal state in this round. Legacy rows lacking facts display `Not recorded`, never reconstructed pseudo-facts; their artifacts remain reviewable where possible.

## 7. Existing operation seams and API contracts

No new board-writing HTTP platform is required. Browser operations keep `createStore().mutate()` serialization for complete state responses and `command()` for metadata. Backend automation uses the same locked validation/history functions directly, not HTTP to itself.

| Operation | Existing interface / required restoration |
| --- | --- |
| Settings and projection | `PUT /api/inbox/settings`, `GET /api/inbox`; return private metadata, preserve draft errors, separate legacy projection. |
| Refresh | `POST /api/inbox/refresh` with append/replace; manual preparation only, per-action outcome and cancellation semantics from §6. |
| Draft/follow | Existing improve/prompt preview and Inbox artifact routes; PATCH/task apply callbacks keep field conflict checks and normal history. |
| Split | Existing subtask generation and parent subtasks/application callbacks; no bypass of title/stage/parent checks. |
| Today | Existing prepare/apply interfaces; schema v2, current global capacity and no implicit force/related replacement. |
| Agent/ready Today | Existing options/prepare/approve interfaces; exact plan IDs/hashes, repo/base/worktree/template checks and ledger outcomes. |
| Result observation/review | Existing dispatch list/detail collection, adopt/dismiss; collection is automatic when enabled, adoption is not. |
| Insight creation | Existing task creation callback/schema; persist all checks/provenance and return actual target IDs. |
| History/artifacts | Existing history query and dispatch artifact references; never re-embed historical arrays in complete board state. |

Do not change defaults, credentials, Prompt settings, workflow gates, export contents or paired-store recovery. Validation occurs at the existing seam; UI optimistic messages cannot establish success.

## 8. Gap-to-design and acceptance map

The table defines required acceptance evidence; actual execution and unresolved coverage are assessed in verify.md. Use temporary split/legacy boards, private stores and fake AI/runner adapters while exercising real modules.

| Audit gap | Design | Required evidence |
| --- | --- | --- |
| 01 settings fidelity | §2.2 | Desktop/narrow screenshots for all three sections; Current draft, save/discard/dirty navigation and keyboard focus. |
| 02 Run workspace | §2.3 | History opens workspace; Agent Run detail still opens its existing dialog. |
| 03 launch_today preparation | §4 | Manual/unpermitted preparation visible; separate columns; active/unknown prevents duplicate launch. |
| 04 full-chain scope | §3.1 | Capture actual task/subtask/Today/dispatch/insight payloads; no unrelated task content in event paths. |
| 05 live result observation | §5.3 | Fake external completion reaches Inbox with UI closed and exact run provenance; no adoption. |
| 06 legacy interference | §5.3/7 | GET preserves appended batches and destinations; legacy regression suite still works. |
| 07–08 frozen records | §2.3/6.3 | Rename/delete targets and trim notifications; retained seven-column facts remain unchanged. |
| 09–10 insight provenance/navigation | §4.1 | Scope/Deliverable/Criteria and source recorded; fixed/source routing, deleted/renamed/duplicate-name projects and exact created IDs. |
| 11 Today stale | §4.2 | Candidate/occupancy changes invalidate or reject stale application; unselected proposals persist. |
| 12 global capacity | §3.1/4.2 | Out-of-scope occupancy consumes capacity while its task content is excluded from model input. |
| 13 independent preparation | §4.1/6.1 | Empty deterministic signals still allow grounded insights; enrichment/single-generator failure does not block other types. |
| 14 follow/multiple actions | §2.1/4 | Follow opens preloaded field review; multiple task actions each remain visible and independently handled. |
| 15 publication/replace | §6 | Partial/all failures, cancellation, concurrent handling and private-store failure injection preserve old work and honest statuses. |
| 16 concurrent edits | §5.2 | User edit during generation triggers later direct-task preparation; automatic writes do not recursively trigger themselves. |
| 17 retention | §6.3 | More open suggestions than legacy caps remain reachable; retained records are self-contained. |
| 18 insufficient tests | All sections | Real-module API/store/UI paths with fake external adapters; test totals are supplementary, not completeness evidence. |

Additional acceptance: project × action cross-permissions; current switch revoked while generation runs; manual refresh never writes; identical content on later triggers appends; selected draft proposals stay manual; all six execution notification targets/highlights; dirty drafts, reduced motion and offline cached review; both normal history modes and recoverable paired-file publication.

## 9. Adopted implementation decisions

| Question | Recommended design / reason |
| --- | --- |
| First interval/startup overlap | §5.1: wait a full interval; avoid an unintended immediate second scan while preserving independent trigger choices. |
| Replace on partial generation success | §6.1: follow Demo's any-ready replacement, with explicit failure rows; all-failed/cancelled retains old work. An all-success-only alternative is safer but changes Demo semantics. |
| Same-trigger draft/Today/launch chain | Freeze all preparation from the initial snapshot. If earlier authorized writes invalidate a later plan, retain it for explicit regeneration/review; do not silently reprepare or launch a different Prompt. No implicit multi-stage job. |
| Both Agent launch columns enabled for one task | Prepare both distinct suggestions. The first admitted launch succeeds; the second is blocked by the existing active/unknown guard and remains inspectable. Consider explicit already-launched skip wording, not content deduplication. |
| All seven suggestion types unchecked | Allow an empty selection and show `No suggestion types selected`; Agent result delivery is governed separately by its trigger. Existing normalization currently restores defaults for an empty list, so this requires a deliberate contract change. |

The user approved proceeding with these recommended details before coding. Core preservation requirements in §§1–4 do not depend on choosing a new orchestration system or changing the approved Demo.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-31 | Adopted §9 recommendations after user approval; began implementation. | Explicit coding authorization, not inferred from artifacts or test results. | intent.md, plan.md, verify.md, results.md |
