# Personal-app AI automation Demo

Design-only, in-memory prototype. No production automation, personal JSON, AI provider, Agent or existing dialog code is modified.

Demo and Overview use English UI, including labels, messages, sample task content, run details and accessible names. A Demo-only presentation adapter translates legacy labels in reused dialogs; the production modules and dialog behavior are unchanged.

```sh
python3 docs/prototypes/serve_ai_automation_demo.py
```

- Demo: http://127.0.0.1:12357/docs/prototypes/ai-automation-demo.html
- Overview: http://127.0.0.1:12357/docs/prototypes/ai-automation-overview.html
- Optional: `--port 12358`. Stop the dedicated static server with Ctrl-C.

## Agreed behavior

- Inbox's top-right Refresh is the manual generation entry.
- If there are unhandled suggestions, manual refresh reuses the existing confirmation dialog: Cancel / Append / Replace unhandled. Replacement waits for successful generation; all-failed generation keeps old suggestions. Processed records remain.
- Automatic triggers always append new suggestions, with no pending-queue warning, overwrite or content comparison. Similar AI suggestions may appear again even if prior suggestions were processed or removed.
- Settings retain startup, time interval, task changes and Agent results; suggestion types/project scope; and coarse automatic execution by project and action.
- Task-change and Agent-result triggers are task-local: only the directly related task is triggered, never a project/global rescan. If it is a child task, scope may extend only to its parent or siblings sharing that parent. Project scope is an eligibility filter, not permission to widen an event. Expanded family actions retain each actual target task ID in run details; this does not synchronize stages or automatically adopt Agent results.
- Automatic execution is a project × action matrix: rows are projects, columns are Apply task suggestions / Create subtasks / Add to Today / Launch Agent / Launch ready Today tasks / Create insight tasks. Each cell is independent; no shared action selection applies to all projects. Settings use `auto_execution: { project_id: [action_ids] }`, defaulting to no permissions. Only automatic triggers execute checked cells; unchecked cells stay manual. Manual refresh, new-requirement proposals in task-field suggestions and result adoption stay manual; there is no field-level authorization UI.
- Inbox's top-right header contains Run details, Refresh and Automation settings.
- Suggestion types include Auto launch ready Today tasks and Auto generate insights. Ready Today launch reuses the Agent dialog/launch path and must pass existing launch checks. Demo readiness checks active Today membership, In progress, scope/approach, unchanged snapshot and no active Agent; these simplified fixtures do not replace production checks.
- Insights generation does not itself create tasks. `auto_create_insights` defaults to false; `insights_destination` defaults to `source`, or can be `fixed` with `insights_project`. Creation requires both the global switch and the **destination** project's Create insight tasks permission. A source project's permission never authorizes writes to another destination. Existing-task requirement proposals and result adoption stay manual.
- Each prepared insight saves its source and destination. Changed settings affect newly prepared suggestions, not older ones. Manual review reuses the existing confirmation dialog; create one Backlog task via the existing task-create seam, retaining the source in the sample record. No implicit Today addition or launch, and no fallback if the destination is unavailable.
- Run details contain only time, trigger, project, action, action scope, change description/count and automatic execution. Action scope follows the target: a single task ID, current project, or all projects; it is saved with the record. Generated suggestions are not reported as actual changes.
- No budgets, versioned policies, parent jobs, receipts/reconciliation, repeated follow-up reminders or interruption/restart resumption.

## Walkthrough

1. Refresh an empty Inbox; open a draft / split / Today / Agent suggestion in the real frontend dialog.
2. Refresh again to inspect the existing confirmation dialog. Test Append or Replace.
3. Click the bottom simulated time button twice. Both generations append, without confirmation or content deduplication.
4. In AI automation → Automatic execution, check Component Service × Add to Today and Personal Work × Apply task suggestions. Save and simulate a time trigger. Each project executes only its own checked actions: Component task fields remain manual, and Personal Today candidates remain manual. The seven-column run list records target scopes and actual counts.
5. The bottom buttons simulate startup, task-change and Agent-result triggers according to the saved settings; they do not register real timers. Task change generates only the changed `draft` task's suggestion; Agent result adds only the `agent` task's result. Parent/sibling expansion is a design boundary, not simulated in this Demo. Startup and interval can still use configured project/global scope.
6. Offline, stale and partial-failure scenarios reset only fixture data. Review cached content offline; update stale content or retry failed generation explicitly.
7. Select Launch ready Today tasks for Component Service in the matrix and simulate a time trigger. The ready task launches once; another trigger cannot launch a second active Agent for the same task.
8. Enable Auto create insight tasks and configure destination routing. With source routing and only Component Service permission, its insight becomes a task while Personal Work stays pending. With fixed routing to Component Service, both insights can create tasks there only when that destination has permission. With automatic creation off, review an insight and confirm manual creation instead.

## Existing integrations

The demo imports real `task-enrich.mjs`, `subtask-plan.mjs`, `today-planner.mjs`, `dispatch.mjs` and `board.css`. Dialog markup comes from `static/index.html` without executing `app.mjs`. All generation/settings/preview callbacks and request/store/history operations are injected in-memory adapters. Unexpected API-shaped operations fail rather than contact production.

Overview is standalone HTML. The interactive demo requires the dedicated server to resolve frontend modules. The server exposes only approved documents/static assets; GET and HEAD cannot expose personal JSON, environment files or `/api`.

The existing browser check script is `tests/ai-automation-demo-browser.mjs`; evaluate it only on the dedicated demo page, not the personal board. Frontend regression suite: `node --test tests/*.test.mjs`.

## Verification

- Simplified Demo browser checks: 24/24 passed, including English pages/dialogs, header actions, task-local events, independent matrix permissions, ready Today launch, insight creation and routing.
- Existing frontend regression suite: 219/219 passed.
- Demo and Overview visually checked at 1440px and 390px widths; Overview's eight navigation anchors resolve correctly.
- Trusted browser clicks verified the refresh button and original pending-content confirmation. Both pages reported no console entries.
- Module syntax and `git diff --check` passed. All work remains uncommitted.
