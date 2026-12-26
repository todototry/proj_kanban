# Move a task to another project

Open a task card's **… → Move to another project…**, choose a destination, then **Confirm transfer**. Cancel makes no changes. After saving, the board opens the destination project. Failed saves retain the selection and show an error for retry.

- Existing task IDs, stages, progress, checks, attention, notes, dates, tickets and history are retained. A project-transfer history row is added.
- A parent moves with all its direct subtasks, preserving their independent states and parent links. A subtask moved alone becomes top-level; its former parent and siblings stay in the source project.
- A subtask transferred alone records the parent change in its own History and a **Subtask moved out** row in its former parent's History, with operation-time names and both project snapshots. Transferring an intact family does not add relationship-change rows. See [Parent relationship history](parent-history.md).
- Source milestone references and dependency links crossing the project boundary are removed. Milestones stay in their project; dependency links within the moved family are retained. Removing links does not pull dates earlier. The former parent's schedule follows the existing subtask-summary rules.
- Active Today entries move with their existing hours and timestamps; inactive entries and reviews remain in the source project's history. If the destination's Today is closed, reopen it before moving an active Today task.
- Referenced stakeholder and meeting definitions are copied when missing, retaining communication notes and IDs. Conflicting definitions are rejected rather than silently changing their meaning.

`POST /api/tasks/{task_id}/transfer` accepts `project_id` and `expected_project_id`. A stale source project is rejected. The complete transfer uses the existing locked, atomic transaction and serialized frontend mutation queue.
