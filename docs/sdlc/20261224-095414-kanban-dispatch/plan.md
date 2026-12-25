<!-- SDLC-Dir: 20261224-095414-kanban-dispatch -->
<!-- Branch: main -->

# Round-one kanban dispatch

## Intent and authorization

The user approved the first of two rounds: a read-only daily planner, local project-to-repo
registry, explicitly approved Orca dispatch, and an independent execution ledger. No board
API/UI/schema changes, personal board mutations, real worker launches during verification,
global client configuration, commits, pushes, or merges are authorized by this development.

## Decisions

- Package a project-scoped `.agents/skills/kanban-dispatch` skill with a standard-library CLI.
- Keep personal config, prompts, plans and ledger ignored under `.kanban-dispatch/`.
- Map stable project IDs, permit multiple repo targets and task overrides, and require explicit
  target confirmation. Non-code projects remain valid with no target.
- Use loopback GET state/workflow or filesystem-only snapshots. Auto fallback only handles
  connection failure; server backup failures must remain visible.
- Local Orca only. Refuse remote targets in this round; do not pretend local Git inspection
  verifies a remote checkout. Preserve bounded investigation as a separate read-only mode.
- Freeze prepared task/family/prompt/config identity; dispatch requires the exact plan ID,
  fresh source/config, a durable reservation and no overlapping active task/family dispatch.
- Create without the requested Agent and with setup skipped, validate feature branch and
  remove productive upstream bindings, then launch once with the frozen prompt. Unknown
  receipts block duplicates and require reconciliation; no blind retry or worktree cleanup.
- Record worker results only with explicit end-of-worker attestation. Execution status is
  independent of task workflow and user acceptance.

## Acceptance and verification

- A1: Today references, legacy compatibility, High/Very high, Blocked, At Risk, due dates,
  parent/child deduplication and global allocations have deterministic fixture tests.
- A2: Analysis/prepare never mutate board files, import the server or call mutation APIs.
  No config/ledger writes during analysis; API errors do not silently fall back.
- A3: Unconfirmed/ambiguous/remote targets and missing implementation agreements refuse;
  prompt contains bounded context and explicit scope, verification and safety constraints.
- A4: Fake Orca/Git verifies exact local repo routing, feature/upstream safety before Agent
  launch, freshness, prompt receipts, duplicate reservations and ambiguous failure recovery.
- A5: Independent result recording cannot alter the board. No real launch is tested.

Run the new focused unittest file, the full backend suite and the existing Node suite.
Check Git diff/policy and personal data hash. No environment file is required by this
standard-library feature; none will be created or modified. No independent review claimed.
Reproducible data-analysis runs/results are not applicable to this ordinary development.
