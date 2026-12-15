<!-- SDLC-Dir: 20261213-153706-milestone-gantt -->
<!-- Branch: main -->
# Completion and maintenance

## Revision 2 status
User-requested correction is complete. Current delivery: tasks gain no properties; Start date / Due date are authoritative, the independent Dates editor is removed, familiar whole-card task-pool columns associate into stable named milestone targets, common drops use a chooser, and a central manager controls persisted visibility and Open/Completed status. Completed milestones hide by default; correction/history/delete are secondary actions. Prior cancelled records/history and original task dates are preserved safely.

Current gates: 128 Python, 77 Node, 64 full browser and 9 overlapping focused browser cases pass. Browser-level card drags into two milestones and unstubbed mouse/pointer-capture date dragging were verified against the isolated server. Task status, parent and Today remained unchanged. See verify.md revision-2 assessment for exact observations.

Restart the already-running local server and refresh to use the revised endpoints/models/UI and automatic compatibility cleanup. No personal data writes, user-service restart, commit or push was performed. The delivered sections below are revision-1 history and are superseded where they describe separate planning dates or lifecycle controls.

## Delivered
- G1: project-local Board/Gantt switching over shared state; task execution and Today remain on their existing paths.
- G2: independent milestones, many-to-many task/subtask references, ordered selection, removal/deletion cleanup, criteria and explicit achievement/reopening/cancellation with history.
- G3: planned start/end, incomplete and independent schedules, timing-risk reminders, shared-impact confirmation, reference/bar/resize/target gestures and form/button alternatives.
- G4: additive schema, preserved legacy dates/custom fields/parentage, serialized mutations, atomic JSON persistence and regression coverage.

Requirement/design/plan: intent.md, spec.md, plan.md. User guide: `docs/milestone-planning.md`; vocabulary: `CONTEXT.md`; actual evidence and known limits: verify.md.

## Delivery status
Implementation and all recorded gates pass: 124 Python, 76 Node, 64 complete browser regressions, and 9 focused Gantt browser cases. The focused cases repeat part of the full suite rather than adding nine independent criteria. This is author-reviewed development, not independent review or deployment. No commits or pushes were requested or performed.

## Use and next steps
Restart an already-running local board server, then refresh the browser to load the new milestone endpoints and versioned UI. Existing tasks are retained; choose Gantt, create a milestone, select tasks and enter planned dates. No legacy schedule is silently inferred.

Future work only if needed: real-device gesture checks, very-large-board rendering optimization and multi-tab conflict detection. Cross-project overview and automatic scheduling remain explicitly out of scope.
