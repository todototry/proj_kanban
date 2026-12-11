# Delivery and pending decisions

Implemented the agreed task checks and Today bandwidth model in `/Users/I744932/workstreams/categorization/proj_kanban_task_checks`, branch `feature/task-checks-bandwidth`. Current checks, backward-compatible migration, entry/edit APIs, UI summaries and settings are verified (61 Python, 46 Node, 34 browser tests).

The worktree includes a snapshot of the original uncommitted changes. Do not replace or reset the original workspace; integrating this work requires applying the feature's incremental changes against that snapshot, accounting for later work there. No personal data was copied, no original service was restarted, and nothing was committed or pushed.

Scope follow-up is explicitly pending: exact questions, required fields, communication/downstream-impact handling, approval state, and whether/how to intercept Scope autosave must be agreed before changing that separate workflow. Existing Scope behavior remains intact.

Bandwidth is allocated time, not actual time tracking; completion does not automatically free an entry's allocation. The daily capacity applies to the current Today collections across projects; existing explicit finish/reopen behavior is retained. Legacy entries remain unallocated until edited.
