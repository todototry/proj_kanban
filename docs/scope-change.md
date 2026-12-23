# Work agreement changes and subtasks

## Layout

Cards keep one clickable line below the title only when alignment is pending: amber `Work agreement · Awaiting alignment`. A saved alignment draft also keeps the entry available. Decide, Who, Scope, Deliverable and Criteria all contribute; child completion never determines this line. Confirmed history remains in details. Cards have no Defining readiness count or missing-field summary sentence.

The global Scope filter applies to the board and Today and combines with search, priority, stress and Attention across workflow statuses. Awaiting alignment uses the same pending marker as cards (including saved reflection drafts); Alignment recorded requires an explicit recorded alignment/legacy confirmation and no current pending marker. Changes / history includes any agreement marker or field history; No changes / history is its complement. Initial field definitions alone are history, not confirmed changes. A recorded reflection is not proof of stakeholder consent, and later edits return the task to Awaiting alignment. Matching children retain their parent as context.

Details keep basic properties on the left. The right side shows Work agreement (Scope, Deliverable, Criteria, Who, Decide), Current checks, Other checks, then Subtasks. Work agreement is always expanded with a distinct border. Defining's Current checks are a five-tag summary that focuses the agreement editors; other statuses use ordinary current-stage editors. Required labels have asterisks, and missing required tags and input boxes are red with short inline hints. No extra agreement-gap summary appears in any status. History sits on the right of the heading; saved changes offer a compact Re-align entry. All five fields are required in Defining, but incomplete drafts can still be saved and closed.

## Editing and reflection

The first fill of each blank agreement field establishes its baseline. Later edits to any of the five fields keep one pending net change across autosaves, comparing against the last recorded alignment rather than using AI semantic judgment. Nothing auto-expands while typing or saving. Click Re-align to open one optional Alignment note textarea, with Goal, Cost, Consensus and Next questions as gray placeholder prompts. Clicking the empty textarea (or pressing Enter in it) inserts four editable headings: Goal-changed, Cost-changed, Consensus-aligned and Next Actions. Clearing it restores the placeholder; existing notes are never replaced, and an untouched template is treated as an empty note. The small bold realignment reminder sits to the right of the label; changes remain available in History rather than a summary above the note. There is no classification or Confirm change form.

Record alignment stores the reflection and moves the comparison baseline to the current agreement. Empty notes and explicitly unresolved consensus are valid: recording reflection does not assert that everyone agreed. Later collapses the panel without dismissing the marker; the note autosaves with the task and survives reopening, failures and even reverting the agreement. No operation blocks normal saving, closing or stage transitions. Dates, effort and subtasks are never changed automatically.

History is one Action log table filtered to Decide, Who, Scope, Deliverable, Criteria (including legacy Finish), Agreement alignment notes and legacy agreement/scope confirmation fields. Changes and notes share the same newest-first timeline; there is no separate notes list or Related changes table. The global history reads the same records without filtering. A rotating revision token rejects stale requests, and recording the same revision twice is idempotent. Missing field-log rows from API autosaves are backfilled from their known net differences. Draft note edits never become history until Record alignment.

## Follow-up

All follow-up work is an ordinary subtask. The parent's Subtasks section shows every direct child, including archived children, as an input-style clickable row with its title and independent status. Rows navigate rather than edit inline; separate Mark delivered / Reopen actions save and close the current draft before opening the normal move confirmation. The section shows a derived completed/total summary; manual 100% progress is not delivery. Enter a title in the final blank input and press Enter to create a child in Defining with its own progress; there is no Add button. Failures preserve the title and repeated submissions are guarded. Opening a child reuses the detail dialog with Back to parent. There is no agreement-child association or separate action data.

Reflection records goal, cost, consensus and next-step thinking, not subtask completion. Verify/Fit/Next are checked before archiving (hover bypasses mandatory checks). Parent/subtask status is independent: no move or reopen cascades. The move dialog adds nonblocking pending-alignment, unfinished-child and completed-parent reminders. All children delivered suggests overall parent review, never automatic completion. Cross-column references and Today point to the same tasks; only explicit Make top-level detaches a child. Existing dates and milestone associations remain unchanged.

## Storage and compatibility

- `checks.class`, `checks.who`, `checks.scope`, `checks.deliverable`, `checks.criteria`: current agreement.
- `agreement_reference`: five-field snapshot at the last recorded alignment.
- `agreement_pending`: one rotating revision with `id`, stable `cycle_id`, and five-field `before`/`after` snapshots. Old three-field snapshots are extended from existing values without inventing changes or discarding evidence.
- `agreement_note`: optional autosaved reflection draft; clearing it does not delete recorded history.
- `scope_initial`: first known scope; null when unavailable.
- `scope_reference`: latest confirmed or wording-only scope used for net comparison.
- `scope_pending`: optional `{id, before, after, at, kind, change, resolution}` draft; `kind` is null or `actual`.
- `action_log`: the only history store, including agreement field changes and recorded reflection notes in `new_state`. Agreement field rows may retain `agreement_cycle` for autosave deduplication; recorded reflection rows retain `agreement_id` for retry protection. The UI needs no links or joins.
- Child tasks use the existing `parent_id`, status and fields; no new task type.

`PATCH /api/tasks/{id}` saves `agreement_note` with other task fields, without logging every draft edit. `POST /api/tasks/{id}/agreement` accepts `operation: align`, `pending_id`, `expected_agreement` (all five fields), and optional `note`. Stale snapshots/revisions return 409; first definitions or reverted edits do not cause a missing-pending error. The older `draft | wording | confirm` operations and `/scope` endpoint remain supported for compatibility but are no longer used by the UI. `scope_auto` is a retained legacy setting; tracking stays active independently of it and of log-commit mode.

On load, legacy `agreement_shifts` and `scope_shifts` are imported into `action_log` and removed. Existing records are reused by event ID or matching time/content, and copied `field_log` rows are deduplicated. Known snapshot differences absent from the log are retained; unknown dates stay explicitly unknown. Drafts are unchanged. The migration is persisted atomically after the existing daily backup and is safe to repeat. New operations never write separate history arrays.
