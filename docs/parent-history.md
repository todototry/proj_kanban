# Parent relationship history

Relationship changes use the existing task **History**, not a separate log panel or task array. Each operation records:

| Task | Field | Original / new state |
| --- | --- | --- |
| Moved task | Parent | Old parent → new parent |
| Former parent, when present | Subtask moved out · child title (ID) | Old parent → new parent |
| New parent, when present | Subtask moved in · child title (ID) | Old parent → new parent |

An empty parent is displayed as **Top-level task**. Parent names and child names are snapshots taken at the operation, with stable IDs; later renames and deletions do not reinterpret these records. Missing historical names fall back to the saved ID, never the current title.

## Recorded operations

- Attach a top-level task, change its parent, or explicitly **Make top-level task**.
- Create a subtask: the new child records its initial parent and the parent records the incoming child.
- Transfer one subtask to another project: the child becomes top-level and the original parent records its departure. The snapshot includes both source and destination projects; the existing **Project transfer** record is retained.

Sorting within the same parent, moving across stages while keeping the parent, and transferring a parent together with its children do not create relationship records. Failed operations save neither the relationship nor its audit rows. Existing workflow, progress, Today, milestone and parent date-envelope rules are unchanged.

## Implementation and compatibility

`main.change_parent()` is the shared seam for `assign_place()`, task creation and single-child project transfers. The moved task keeps its existing `parent_id` before/after IDs. Parent-side rows use the same before/after IDs and name the moved child in the History field label.

Rows carry `parent_change` metadata containing a shared `operation_id`, child/old-parent/new-parent ID and title snapshots, source/target project ID and name snapshots, and a reason (`attach`, `reparent`, `detach`, `create`, or `project_transfer`). All affected rows share one operation time and are written inside the existing locked transaction.

Legacy boards retain rows in `action_log`. Split boards publish them as ordinary `field_changed` events through `history_migration.collect()`, then strip the staging arrays from state. Explicit history separation retains the metadata and original legacy rows. No new history schema version, endpoint or frontend mutation sequence is required.

`static/js/history.mjs` renders both representations using the same five-column table (including the clickable Agent run column) and literal text nodes. Older ID-only relationship logs stay readable; no historical titles or missing parent-side events are backfilled. There is no new actor identity, undo action or automatic task-status synchronization.

## Verification

- Backend: `tests/test_parent_history.py` covers both storage modes, correlated snapshots, creation, attach/detach, transfers, rename/delete, explicit migration, no-op moves and rejected writes. Existing transfer and date-envelope regressions remain applicable.
- Node: `tests/parent-history.test.mjs` covers legacy/split/migrated rendering and honest fallbacks.
- Browser: the relationship-history case in `tests/browser-regressions.mjs` checks all five columns, frozen names, top-level labels and safe rendering of markup-like titles against `tests/browser_server.py`.
