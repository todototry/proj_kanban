<!-- SDLC-Dir: 20261213-153706-milestone-gantt -->
<!-- Branch: main -->
# Intent: milestone planning and Gantt view

Authorization: the user approved the design in conversation and requested durable requirements, planning, and implementation on 2026-12-13 (local timezone CST).

## Goals
- G1: Keep the board as the primary task execution view; add a project-local milestone planning view over the same task data.
- G2: Define key outcomes, associate tasks/subtasks freely with multiple milestones, and explicitly confirm achievement.
- G3: Schedule associated and independent tasks, expose incomplete schedules and timing risks, and support accessible drag operations.
- G4: Preserve existing workflow, nesting, Today, autosave, backups and personal data.

## Scope and constraints
Single project only. No portfolio, cross-project links, automatic scheduling, critical path, resource planning or dependency inference. Parent/child membership is independent; associations never create copies. Shared tasks have one schedule. Warnings do not prohibit valid associations or late plans. Invalid dates and cross-project references are rejected.

## Decisions from discussion
1. Milestones are independent project outcomes, not task flags or task workflow stages.
2. Task/milestone associations are many-to-many, including parents and children. Earlier single-milestone advice was rejected by the user.
3. No per-task auto/include/exclude field: association and schedule determine display.
4. Planning dates are distinct from existing start records and deadlines.
5. Achievement is explicit, never inferred from progress or Delivering.

Results gate: ordinary local feature verification, including isolated Python, Node and native browser tests. No benchmark/data run artifacts or deployment are required. No commit/push is requested.

## User correction: revision 2 (2026-12-13)
The user rejected separate task planning fields after using the first implementation. Tasks must use only their existing started_at (Start date) and deadline (Due date); only milestones introduce new properties. Remove the separate Dates editor. Task pool must look like the task board and allow whole-card dragging. Dropping into an explicit milestone creates only an association; dates determine horizontal placement, with an honest today placeholder for undated tasks. Multiple milestones need visible drop targets and a central management/show-hide entry. Simplify milestones to Open/Completed, remove Cancel, and move correction/recovery actions out of the primary row. This correction supersedes decisions 3–4 where they imply a second task date model. The user authorized implementing all other proposed interaction corrections.
