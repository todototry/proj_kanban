# Scope changes and subtasks

## Layout

Cards keep the existing content and add one clickable line below the title: amber `Scope changed · Confirm needed`, or neutral `Scope changed` after confirmation. Child completion never determines this line.

Details keep basic properties on the left. The right side shows Work agreement (Scope, Deliverable, Criteria), other current-stage checks, all direct Subtasks, and other-stage check tags. Work agreement expands in Defining or when a scope decision is pending; otherwise its summary is compact. Agreement fields remain persisted checks and retain their original gate rules, without duplicate inputs.

## Editing and confirmation

The first scope fill establishes the initial snapshot for a new task. Later edits keep one pending net change across autosaves. Choose Wording only to retain ordinary field history without a scope event. Choose Actual scope change to show the inline explanation and impact/coordination result. Both texts and a nonempty current Scope are required only when pressing Confirm change; incomplete drafts can be saved and closed. Explicitly state when there is no impact or extra coordination. Dates, effort and acceptance fields are never updated automatically.

Confirmed history retains before/after, explanation, coordination result and timestamps. A new edit needs a new decision. An exact scope value and rotating pending revision token prevent stale or repeated confirmations. Returning to the reference clears the pending change. Details show initial-scope comparison and confirmed substantive changes started in the last seven days. Legacy records remain readable; unavailable initial scope is marked unknown rather than reconstructed.

## Follow-up

All follow-up work is an ordinary subtask. The parent's Subtasks section shows every direct child, including archived children, using only its title and status indicator. Enter a title and press Add or Enter to create a child through the existing endpoint; failures preserve the title and repeated submissions are guarded. Opening a child reuses the detail dialog with Back to parent. There is no scope-child association or separate action data.

Scope confirmation accepts the agreement and coordination result, not subtask completion. Delivery continues to use existing Verify/Fit/Next gates; the move dialog adds nonblocking pending-scope and unfinished-subtask reminders. Existing parent status propagation, progress and Today behavior remain unchanged.

## Storage and compatibility

- `checks.scope`, `checks.deliverable`, `checks.criteria`: current agreement.
- `scope_initial`: first known scope; null when unavailable.
- `scope_reference`: latest confirmed or wording-only scope used for net comparison.
- `scope_pending`: optional `{id, before, after, at, kind, change, resolution}` draft; `kind` is null or `actual`.
- `scope_shifts`: newest-first confirmed events, plus preserved legacy rows. New events include pending fields and `confirmed_at`.
- `action_log`: field history, never a work list.
- Child tasks use the existing `parent_id`, status and fields; no new task type.

`POST /api/tasks/{id}/scope` accepts `operation: draft | wording | confirm`, `pending_id`, `expected_scope`, `change`, and `resolution`. Missing required confirmation text returns 400; stale decisions return 409. The previous `{change, trade, confirm}` endpoint payload remains supported for compatibility. `scope_auto` is a retained legacy setting; new safety tracking is always active, independent of it and of log-commit mode.
