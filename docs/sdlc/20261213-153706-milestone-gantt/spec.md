<!-- SDLC-Dir: 20261213-153706-milestone-gantt -->
<!-- Branch: main -->
# Specification (revision 2)

## Current acceptance criteria (supersedes revision 1 below)
- A1: Single-project Board/Gantt switching over the same task data and existing Today behavior.
- A2: Familiar task-pool status columns/cards with whole-card dragging and keyboard association controls. Parents/children associate independently with unlimited milestones.
- A3: Explicit whole-milestone drop targets with named highlight and drag target rail. A common-area drop opens a milestone chooser; no destination guessing. Drops only add references, never dates/status/parent/Today changes. Repeated links are no-ops.
- A4: Timeline bars use existing started_at/deadline only. No new task date properties or separate Dates editor. Undated tasks display a dashed single-day placeholder at today; one-date tasks anchor at that date. Association never persists placeholder dates. Invalid legacy ranges show a warning.
- A5: Dragging/resizing bars edits existing task dates directly and updates every reference; task titles/bars open the existing task editor. Missing-date placeholders may become real dates only through explicit date editing/dragging. Failures retain retry proposals. Late dates are advisory.
- A6: Milestones have Open/Completed only, explicit achievement criteria/date/evidence, and independent hidden visibility. Completing hides by default; manually showing a completed milestone keeps it completed. No Cancel action. Mark incomplete is secondary. Past targets do not automatically hide or complete.
- A7: A central Manage milestones entry supports search, Open/Completed/All filtering, visible checkboxes, restore-default display, edit/history/delete and completed correction. Visibility persists and never removes references. Legacy cancellations remain safely represented as hidden records/history.
- A8: Day/week/month, Today/window navigation, collapsible groups, animated association/date placement, local timeline scrolling and mobile/keyboard alternatives. Reduced motion disables animation.
- A9: Shared task data, single-reference-per-milestone, project scoping, deletion cleanup, action history, atomic saves and backups remain intact. No independent task dates survive migration; original existing date values are never overwritten silently.
- A10: Existing workflow/Today regression gates and actual-page native drag acceptance pass on isolated data. No cross-project or automatic scheduling feature.

## Revision history
Revision 1 below documents the original implementation. The user explicitly rejected its added task planning fields, separate date editor, flat handle-only pool and prominent Reopen/Cancel actions. Revision 2 is the only current acceptance source.

## Model
Projects own `milestones` arrays. Each milestone contains id, title, target_date, criteria, owner, status (open/achieved/cancelled), achieved_at, achievement_note, ordered task_ids and action_log. Ordered references are project-local and unique within each milestone, but unlimited across milestones. Tasks add nullable planned_start/planned_end. Existing started_at, deadline, progress and parent_id retain their meaning.

## Acceptance criteria
- A1: Switch Board/Gantt within the current project; preserve Today and existing task actions. Preferences are browser-local; business data remains server-side.
- A2: Create/edit milestones, select multiple project tasks/subtasks, remove references, reorder references and delete milestones without deleting tasks or schedules. Parent selection never implicitly selects children. Search reveals existing associations and parent context.
- A3: The same task can support any number of milestones; every occurrence reads one task and one schedule. Cross-project links and duplicate references within one milestone are rejected. Task deletion cleans all references, including cascading child deletion, and warns in UI.
- A4: Incomplete ranges appear as unscheduled within each milestone. Fully scheduled unassociated tasks appear in Independent schedule. Unassociated incomplete tasks remain on the board/in the task selector. Archived tasks are hidden by default, optionally visible; Delivering remains visible.
- A5: Planned dates are valid calendar dates, inclusive and may be same-day. Validate merged PATCH state. No invented dates, effort-derived duration, automatic shifts or automatic parent averages. Warnings expose planned end after deadline/target, parent-range overruns, parent/child overlap, missing criteria/date and unresolved pending work. Filtering never changes milestone membership.
- A6: Explicit achievement requires target criteria, actual achievement date and evidence note. No task status/progress inference. Reopening and cancellation preserve achievement history. Milestone target changes do not shift tasks.
- A7: Drag a left-hand task handle into another milestone to ADD a reference, retaining the original. Same-group drops reorder milestone references only. Horizontal bar dragging shifts both planned dates; handles resize one end. Dragging a diamond updates only target_date. Unscheduled grid drops open a date form with proposed start and no invented duration. Escape cancels; no writes before drop. Shared schedule edits list affected milestones and require confirmation. Late plans remain allowed.
- A8: Date forms and selection/reordering buttons are alternatives to dragging. Day/week/month scales, Today positioning, fixed task labels, synchronized rows, collapsible groups and mobile scrolling/list controls are available.
- A9: Save feedback is explicit, errors preserve forms/drag proposals with Retry, pending changes warn on leaving. Successful planning changes have history. Milestone history and existing task history remain available.
- A10: No automatic legacy schedule conversion. Missing project milestones defaults to empty; existing task fields and custom data survive. Tests use isolated data, never personal data.json.

## Visual semantics
Diamond = milestone target, bar = task plan, fill = completion, thin marker = deadline, vertical line = today. Associations are grouping, not dependency arrows. Shared task badges link to all supporting milestones. Milestone achievement and calculated lateness/risk are separate.

## Interfaces
Milestone CRUD at `/api/projects/{project_id}/milestones[/{milestone_id}]`, returning complete state through the existing serialized store. Task schedule edits use the existing PATCH endpoint with record_log. Milestone edits support partial fields and replace ordered task_ids atomically. UI planning calculations live in a pure schedule module; rendering and gesture handling live in a Gantt module.
