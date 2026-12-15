# Task checks and Today bandwidth

Authorized by the user's request to code the agreed model, with the correction that Scope-change follow-up design remains unresolved.

- Rename Input to Define without changing persisted status IDs. Use single-word tags: Pain/Value; Decide/Scope/Deliverable/Criteria/Who; Ship/Find/Risk; Stuck/Dependency/Follow-up; Verify/Fit/Next.
- Define separates scope, deliverable and acceptance criteria. Due date and estimated total effort remain task properties, not Today allocation. Remove Time from current tags and gates, preserving legacy answers/history.
- Default forward gates: Backlog exit Pain/Value; Define entry Scope/Deliverable/Criteria; In progress entry Ship; Blocked entry Stuck/Follow-up; Deliver entry Verify/Fit/Next. Find/Risk are optional while working, but reviewed when leaving In progress for Blocked or Deliver. Explicit no-findings/no-known-risk answers are valid. Optional-guidance setting still disables gates, not transition restrictions.
- Deliver confirmation displays current Scope/Deliverable/Criteria and Pain/Value. Verify covers delivery and receipt, Fit evaluates the original problem, Next requires an explicit follow-up or reason none is needed.
- Bandwidth is positive finite hours on each Today entry, mandatory even when capacity checking is disabled. Daily capacity defaults to 6 hours, configurable in Settings. Budget covers all projects, including completed entries still in Today; stress continues to describe pending entries only. Removing/finishing/archiving releases allocation. Moving status preserves allocation. Related-entry replacement excludes replaced allocations from capacity checks.
- Keep explicit over-capacity consent controlled by existing capacity/force settings. Allow editing an active entry's allocation without changing task data or recreating membership. Preserve old entry notes, flag missing legacy allocations rather than inventing hours.
- Preserve existing Scope API, autosave and scope logs. No new Scope dialog, mandatory follow-up fields, approval workflow, downstream automation or scope-save gate in this round.
- Work in an isolated feature worktree from a snapshot of the original uncommitted work. Do not modify personal data, commit, push or replace original changes.

Verification: Python workflow/API regressions, Node frontend tests, native-browser checks with temporary data; review incremental diff against the captured baseline.
