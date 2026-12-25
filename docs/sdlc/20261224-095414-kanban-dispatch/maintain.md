<!-- SDLC-Dir: 20261224-095414-kanban-dispatch -->
<!-- Branch: main -->

# Round-one delivery

## Outcome

The project-scoped skill and standard-library CLI implement the authorized first round:
daily read-only analysis, stable project/repo mappings and task overrides, draft preparation,
explicit approval, guarded local Orca handoff, and independent result records. Local config
has been initialized with unconfirmed candidates, without modifying the personal board.

Implementation and fixture verification are complete; a real dispatch remains unverified
and intentionally unexecuted. See `verify.md` for evidence and operational limits. There
was no independent review, user acceptance of a worker result, global skill installation,
deployment, source commit, push or merge. No frontend build or service restart is needed.

## Next operational step

Use `kanban-dispatch` to analyze the current board. Confirm the selected task's exact local
repo and, where appropriate, its default binding. Non-code projects need no Git target.
Prepare and inspect one small task's prompt, then obtain explicit approval before dispatch.
Record its result only after reconciling the worker's identity and completion evidence.

The observed Today allocation exceeded capacity; discuss removing/rescheduling commitments
before adding more work. The skill does not silently change Today membership or hours.

## Round two remains separate

Project execution configuration UI, task repo overrides in persisted board state, dispatch
panels, controlled board writeback APIs, remote execution and supervision are not included.
The registry and ledger provide a small operational contract for later integration without
coupling execution state to task workflow or acceptance.

## Maintenance

Re-run `tests/test_kanban_dispatch.py` when changing the CLI, configuration contract, board
field interpretation or Orca receipts. Recheck installed Orca help/skill before adopting new
flags. Keep config/plans/ledger local and private; do not commit prompts or whole-board
snapshots. Never clear uncertain reservations or remove worktrees automatically. Removing
the feature's source/docs does not authorize deleting local execution records or user data.
