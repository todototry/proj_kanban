# Milestone planning and Gantt

The Board remains the primary task execution view. Gantt is a project-local planning workspace over the same task data. There is no cross-project overview or dependency inference. Explicit predecessor links constrain schedules within one project.

## Plan an outcome
1. Choose **Gantt**, then **+** beside **Manage** in the **Milestones / tasks** header. Manage also provides an add action.
2. Name a key outcome, add a target date, achievement criteria and confirmation owner. Incomplete definitions remain editable and show reminders.
3. Use the milestone's upper-right **Select tasks** button. Search and select any tasks/subtasks from this project. A task may support multiple milestones; selecting a parent does not select its children.
4. Open **Task pool** for the familiar task status columns. Drag a whole card into a named milestone group or use the card's association button. Dropping changes only the association; the task's existing Start date / Due date determine its position.
5. Click a task title or bar to open the existing task details. Drag/resize a bar to edit those same task dates. There is no separate Dates editor or second set of task fields.
6. Use **Complete** to explicitly confirm criteria, actual achievement date and evidence. Task progress, Delivering and archiving never complete a milestone automatically. Completed milestones are hidden by default and remain available in Manage milestones.

## References, not copies
The same task may appear in multiple groups. Every occurrence shares its status, progress and one schedule. The shared-milestone badge lists all references and navigates to a group. Removing a reference changes only that milestone membership; task data, dates, parentage, Today and other references remain. Deleting a milestone preserves tasks; deleting a task cleans references, including children deleted with a parent. Deletion warnings identify affected milestones.

Parent and child associations remain independent. Both may support the same milestone; a reminder warns not to double-count effort. Family roots sort by workflow status, then Start date ascending (undated last); children follow their parent with indentation and the same sibling sort. Filters never implicitly add associations.

Parent schedules span all their subtasks, even filtered or separately associated children: earliest known Start date and latest known Due date. Child date edits, creation, removal and reparenting publish the parent envelope in the same atomic write. Undated children do not erase a manual parent plan; explicitly clearing previously set child dates clears the corresponding derived parent dates. A former parent with no children keeps its last schedule. Derived parent bars are read-only summaries; edit child dates to change the range. No parent progress aggregation is added.

## Task dates and placeholders
Gantt uses only the existing `started_at` (Start date) and `deadline` (Due date). Estimated effort is not a calendar duration. A milestone has its own target date, but it does not provide a second schedule for a task.

Single-day tasks are valid bars, not milestone diamonds. Tasks with neither date show a dashed single-day placeholder at today; tasks with one date anchor at the known date. These are display defaults only: association does not write dates. An explicit bar drag may set real dates. A range outside the current time window offers Locate rather than moving the task to today.

Newly reversed task date edits are rejected against the merged task. Legacy invalid dates remain visible with warnings and do not block unrelated edits. Tasks due after a milestone target, child dates outside their parent's range, incomplete definitions and past targets are advisory. Board and Gantt use the same progress-date calculation. Milestone and task dates never automatically shift each other.

## Dragging and accessible alternatives
| Action | Meaning | Alternative |
| --- | --- | --- |
| Drag a whole pool card or task label into a milestone | Add an association, retaining the source and other associations | Select tasks or the card's association button |
| Drop in common timeline space | Choose a milestone, never guess the destination | Card's association button |
| Drag a linked task label to Independent schedule | Remove only its source milestone reference, retaining other associations and dates | Uncheck it in Settings → Select tasks |
| Drag a bar horizontally | Shift task Start date / Due date together | Existing task details |
| Drag a bar's left/right handle | Resize task Start date / Due date | Existing task details |
| Drag a milestone diamond | Open the milestone editor with a proposed target; do not shift tasks | Edit |

During reference drags, the entire destination group highlights with its name; a fixed target rail provides short drop targets for multiple milestones. Drop coordinates never determine task dates. Existing associations are visible no-ops, not duplicate entries. New references animate into their date-based positions. Escape cancels previews; nothing is written before drop. Bar edits update the shared task directly and report the number of affected milestones. Failed saves retain a proposal and offer Retry. Browser navigation warns about dirty forms and pending writes.

## Manage milestone display
**Manage milestones** is the central entry for search, Open/Completed/All filters, show/hide checkboxes, Only show, Show all and Restore default display. Visibility persists on the milestone, never removing references or changing completion. New open milestones appear by default; completion hides them by default. Manually showing a completed milestone keeps it completed. Old open milestones do not disappear merely because their target date passed.

Click the milestone information block to expand/collapse tasks; its title, status, target, owner and criteria remain visible. Upper-right icon buttons provide Select tasks, Edit, Complete/Mark incomplete, History and More actions without toggling expansion. More actions includes Show/hide and Delete; History moves there on narrow screens. Editors, history and deletion confirmation open in a centered modal, never attached below the milestone. Actions and Manage switch content within that same modal, with Back/Close returning to the previous view rather than stacking dialogs. Permanent timeline instructions and the separate common drop strip are omitted; dropping on timeline background still opens milestone selection. There is no Cancel milestone state/action. First-version cancelled records become hidden open records, with their cancellation history preserved.

Independent schedule always remains available as a drop target, even when empty. A task shared with another milestone stays associated there after a drop; it becomes independent only when its last reference is removed. The task-row × and manual reorder arrows are omitted.

Unassociated undated tasks remain in Independent schedule with honest placeholders, so removing an association never makes them disappear from planning.

Use Day/Week/Month, earlier/later windows and Today to navigate. Groups collapse independently. Task filters retain milestone context and report hidden references. Archived tasks are hidden by default and can be shown; Delivering remains visible. Small screens keep the existing task editor and locally scrollable task-pool columns/timeline. Reduced motion disables association animation. Today retains its existing tray and allocation rules.

## Timeline readability and planning risks

- **Compact** is on by default and remembers the density choice locally. It narrows the sticky task column and reduces row height; long titles and warnings keep full hover text. Turning it off restores expanded information.
- The calendar separates month labels from day/week ticks, shades weekends, and marks **Today** with a stronger line and label. Earlier/later arrows sit on opposite sides of **Today**. Each milestone diamond has a target-date line spanning only its own group, including its visible task rows; folding the group shortens the line, and dragging the diamond previews both together. **Fit all** fits the currently displayed milestones and filtered task dates (including collapsed groups) into the available width. It does not create dates for placeholders. Day/Week/Month, Today and earlier/later navigation exit fit mode; Locate resets horizontal scrolling.
- **Risks** counts distinct displayed tasks, not milestone references, with overdue, behind-plan, milestone-target or dependency-overlap warnings. Its toggle shows risky tasks and associated parents for context, without removing associations. Past-due open milestones are counted separately and highlighted. Existing task filters and archive visibility still apply.
- Wide task bars show the task name and progress; short bars keep compact progress. Original undated/partial-date placeholders are unchanged. Dragging immediately shows a bounded floating task name, operation and proposed dates, and highlights every visible occurrence of that task. Start/Due handles are larger. Escape cancels without saving.
- **Undo dates** restores the last successful task bar drag/resize, including its shared references, through the normal task-date API and history. Drag, retry and undo requests carry an atomic date snapshot check, so changes from another tab are not overwritten. It refuses if dates have since changed; failed undo remains retryable. It is not global undo or a milestone-change undo.

## Manual task dependencies

Connect **predecessor finish → successor start**: drag the right finish dot to the waiting task's left start dot. Clicking the finish dot and then the start dot is a keyboard-friendly alternative; Escape, pointer cancellation, or dropping outside a start dot cancels without saving. Valid targets glow; self, parent/own-child and cyclic targets are invalid. Clipped or undated endpoints do not offer misleading drag handles. Task details retain the **Dependencies** editor; neither the timeline's task label nor an idle start dot opens a duplicate manager. Existing arrows still open their searchable multi-select picker with atomic saving and preserved drafts on failure.

Rounded orthogonal arrows point into the waiting task. Multiple incoming links use distinct entrance heights and gutter routes around task bars. Hover a task to highlight its visible links, or hover/focus an arrow to highlight both tasks and show “B depends on A”. Clicking an arrow opens B's dependency configuration. Each conflicting relationship is individually marked with a red dashed arrow, rather than marking every link to a task as conflicting.

The dependency dialog shows current saved links and immediate removal actions, without an operation history panel. Link creation/removal and dependency scheduling explanations are not logged. Existing `predecessor_ids` and `Dependency scheduling` history rows are removed on load; current links, task dates and other history remain unchanged. Ordinary date changes and parent date-summary records are still retained. Search and checkbox selection remain a draft until **Save dependencies**; cancelling the dialog discards that selection draft.

These are finish-to-start links with calendar-day precision: overlapping successors shift to the day after the latest predecessor finishes, preserving their duration and propagating to downstream tasks. Moving a predecessor earlier does not pull tasks backward. Removing a link keeps current dates. Incomplete dates are not invented. Links, adjusted dates and history save atomically, without changing workflow, progress or Today allocations. Stale link writes, self-links, duplicates, cross-project links, cycles and parent/own-child links are rejected. A dependent date-summary parent shifts its children's dates too. Parent envelopes remain a separate rule, explicitly recorded as **Schedule source**, not an inferred dependency.

Bar titles and completion percentages have separate layout slots: short titles retain `title · percentage`, long titles truncate while completion stays visible. Very narrow bars use a compact overflowing label without enlarging the actual date geometry. Start and finish dots sit above the bar, away from date-resize hit areas, and become more prominent on hover/focus or during linking. Date resizing remains available at the wider transparent edges, without permanent shaded handles.

**Links** toggles the dependency overlay. One arrow is drawn per explicit relationship, preferring a group containing both tasks rather than multiplying shared references. Filtered, collapsed, undated or off-window endpoints are not drawn; links remain stored and listed in the records viewer. Conflicting dates produce a dashed risk-colored arrow. No critical-path calculation is included.

## Storage and implementation
Milestones are project-owned records with ordered `task_ids`, hidden visibility, explicit completion/evidence and action logs. Tasks optionally store `predecessor_ids` for explicit dependencies; legacy tasks need no migration. Complete-state mutations use the existing serialized store and atomic JSON writes. Missing legacy milestone arrays are treated as empty. Retired first-version planning keys are removed: original task dates are retained; old nonempty values are only adopted into missing original dates when valid, otherwise preserved in action history. Automatic backups precede migration.

Backend: `main.py`. Pure calendar/projection rules: `static/js/schedule.mjs`. Gantt, milestone forms and gestures: `static/js/gantt.mjs`. Shared task editing: `static/js/task-detail.mjs`. Requirement and plan records: `docs/sdlc/20261213-153706-milestone-gantt/`.
