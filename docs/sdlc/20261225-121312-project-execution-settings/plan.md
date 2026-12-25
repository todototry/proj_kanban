<!-- SDLC-Dir: 20261225-121312-project-execution-settings -->
<!-- Branch: main -->

# Project execution settings

## Intent and scope

The user approved the first slice of round two: a project settings page with multiple
repository associations, editable names/aliases, generated internal identities, one optional
default, optional Agent/model/effort, and per-repository run/verification instructions.
Saving is an explicit association, not approval of a task launch. Legacy candidates enter
an unsaved draft only. Preserve unrelated task-transfer changes and all personal board bytes
during development. No real worker, merge, push, deployment or credential-file work.

## Design

- Add `Project menu → Project settings`, using a draft-preserving dialog and queued writes.
- Save `project.execution` through a strict, optimistic, LOCK-protected API transaction.
  No read migration adds this field. Explicit empty targets suppress legacy fallback.
- Existing local mappings are a manual preview endpoint next to DATA_PATH, projected to
  known fields for the selected project; never expose connection settings or credentials.
- Internal keys stay stable while names/aliases change; users do not edit keys. Saved paths
  are verified as local Git roots without fetching or modifying repository state.
- The Skill overlays saved Project configuration over all legacy per-project mappings.
  Local source/ledger configuration remains; old mappings cannot override saved empty config.
- Exact task alias mentions can select a repo; multiple matching repos require clarification.
  Explicit selection wins, then aliases, then the optional default. No alias authorizes launch.
- Run/verification guidance enters the selected task's Prompt without automatic execution.
- Remote execution, Task overrides UI, result panels and task-state writeback remain out of scope.

## Acceptance and checks

- P1: Backend validation, defaults/IDs/aliases, explicit clear, stale save, failed publication,
  project isolation and unchanged task/Today state have temporary-path tests.
- P2: Candidate import is a selected-project read-only projection; no silent association.
- P3: Frontend tests cover stable keys, draft import, one optional default, payload snapshots,
  failed-save preservation and close prevention; native DOM checks use isolated browser server.
- P4: Skill tests cover saved-config precedence/empty configuration, ambiguous alias refusal,
  rename identity, instruction injection and stale launch approval after a config change.
- Run backend and Node suites, inspect native UI where available, check diff/Git policy and
  personal data hash. No additional Python dependencies or environment file are required.

The original data hash at start is
`be3aac6054536f01a1a3653846838f68a3787bfdb685befa1cbf967dddbd1856`.
Ordinary feature verification uses lightweight records, not data-analysis run artifacts.
