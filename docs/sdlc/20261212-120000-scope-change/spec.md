# Behavior

- Cards show only `Scope changed · Confirm needed` (amber) or `Scope changed` (neutral), never child counts. Clicking opens existing details at the agreement.
- The right side starts with Work agreement: Scope/Deliverable/Criteria, expanded in Define and otherwise compact. Preserve persisted checks and stage gates; remove duplicates from Current/Other checks.
- Every scope write, including autosave and move answers, tracks one pending net change. First fill establishes a baseline for new tasks; pre-existing tasks have unknown initial scope. Returning to the reference removes the pending change. Silent autosaves do not create history rows.
- Pending change controls are inline: Wording only or Actual scope change. Actual changes require current nonempty scope, explanation, coordination/impact result, and explicit confirmation. Incomplete notes may be saved and details closed. Confirmation is checked against the pending ID and exact current scope to reject stale decisions.
- Wording-only changes remain ordinary field history, not scope events. Confirmed changes append before/after, explanation, resolution, timestamps and an ID. Subsequent edits create a new pending event. Legacy Change/Trade/Confirm rows remain readable and do not imply verified approval.
- Details show initial-scope comparison (unknown when unavailable), recent substantive event count, and inline history. No approval system or automatic property/status edits.
- Subtasks show all direct children as title and status, including archived children. Inline title-only creation uses the existing task endpoint and hierarchy restrictions. Open child details in the same dialog; return to parent after safely committing.
- Deliver movement shows current agreement, pending scope reminder and unfinished direct children without adding a gate.
