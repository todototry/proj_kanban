<!-- SDLC-Dir: 20261224-095414-kanban-dispatch -->
<!-- Branch: main -->

# Verification

Checked on 2026-12-24 (local CST), against the working-tree implementation of
`.agents/skills/kanban-dispatch`, `tests/test_kanban_dispatch.py`, README and ignore rules.
Assessment by the implementing agent; no independent review or human approval claimed.

| Criterion | Evidence | Verdict |
| --- | --- | --- |
| A1: daily candidate selection and capacity | New fixture tests cover Today persistence, closed plates, completed/archived handling, High/Very high, Blocked, At Risk, due dates, aliases, parent/child references and global allocations | Pass |
| A2: board read safety | File analysis/init/result tests preserve fixture board bytes; API mocks cover loopback-only requests, workflow validation, TLS/HTTP error refusal and connection-only fallback | Pass |
| A3: mapping and prompt boundaries | Tests cover ambiguous/unconfirmed/remote refusal, candidate visibility, explicit target confirmation, task overrides, missing agreement, bounded literal prompts, read-only investigation and installed Agent selection | Pass |
| A4: dispatch safety | Fake Orca/Git tests cover exact routing, branch/common-dir/upstream validation before launch, stale/tampered approval, duplicate/concurrent/family reservations, terminal/chat prompt receipts, timeout and lost-reply recovery IDs | Pass under mocked execution |
| A5: independent ledger results | End-of-worker attestation/evidence required; board bytes unchanged; existing final results cannot be overwritten | Pass |

## Executed checks

- `.venv/bin/python -m unittest discover -s tests`: **245 passed**, including **38 new tests**.
- `node --test tests/*.test.mjs`: **118 passed**. Frontend source has not changed since
  this check; subsequent changes were confined to the CLI, its tests and documentation.
- `git diff --check`: passed.
- AI-Native Git policy helper `apply`, then `check`: effective, no unexpected outputs.
- CLI `init`: initialized seven stable project-ID entries with no confirmed targets.
- CLI `bind`: added three CPS and one ACR local candidates, all unconfirmed; Git root
  checks were read-only. No target ownership has been inferred as authorization.
- CLI `discover`: actual local Orca discovery succeeds, output is redacted and paginated.
- Actual board `analyze --source file`: seven projects, 24 candidates, 12 Today entries,
  9.5 allocated hours against capacity 6, zero missing allocations. This is a snapshot,
  not a permanent recommendation or a new board allocation.
- CLI `ledger`: no runs. No real worktree or worker Agent was created.
- Personal `data.json` SHA-256 before and after development/smoke checks remained
  `65b9250ce3321ba3f81442810f421613a9621cf6f4ff06e1a9c2ace367406e21`.
- `.kanban-dispatch/config.json` and ledger paths are ignored. Fixture config permissions
  are owner-only; no environment file, backend/UI/schema or personal board data was changed.

## Findings and limits

The initial dispatch fixtures exposed a path-alias mismatch (`/var` vs `/private/var`);
repository identity comparisons now canonicalize paths and the tests pass. Attention
normalization was aligned to `attention.mjs`: canonical empty notes win over old mirrors,
legacy labels are explicit, and retired flagged risk becomes At Risk.

Real worktree creation, real Agent launch/prompt delivery, and real board HTTP requests
were not exercised. Launch behavior is validated against the version-matched installed
Orca guide and fake receipts, not operational proof. No autonomous approval, supervision,
remote execution, board writeback, acceptance, merge or push is provided. Prompt instructions
do not constitute an enforcement sandbox inside a worker. A real launch needs explicit
target ownership confirmation and approval of its current prepared prompt.
