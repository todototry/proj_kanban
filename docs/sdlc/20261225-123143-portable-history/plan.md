<!-- SDLC-Dir: 20261225-123143-portable-history -->
<!-- Branch: main -->
# Portable history implementation

## Intent and authorization
The user approved incremental implementation of a readable, unified, portable history layer, with verification reported after each step. Preserve unrelated uncommitted project-execution work. No commit, push, server termination, or automated mutation against the personal board. Personal migration is checked on an isolated copy before any live cutover.

## Design and acceptance
- H1: One versioned event envelope; retain legacy raw values, timestamps, extensions and duplicate source positions.
- H2: Task stage interpretation and agreement bookkeeping work without loading full historical arrays; keep only bounded operational summaries.
- H3: Separate readable data.json/history.json, protected by a recoverable journal under the existing process lock. Missing/corrupt/mismatched histories fail closed.
- H4: Explicit, repeatable migration with a byte-preserving pre-migration backup; active Today entries remain state, historical entries/reviews become events.
- H5: All history UI uses on-demand queries; complete export/import and paired backups retain both layers, deleted entities and project-transfer provenance.

## Ordered steps and evidence
1. Pure event module and legacy seam. Event tests plus existing backend/frontend suites.
2. Operational summaries and resume-stage semantics. Focused history/workflow/agreement tests plus frontend regressions.
3. Journaled split storage and crash recovery. Fault injection at journal/state/history/cleanup publication, integrity and backup tests.
4. Migration and isolated-copy audit. Idempotence, lossless source coverage, active Today preservation, legacy compatibility and full suites.
5. Query UI and portable bundles. API/import/export tests, frontend/DOM checks on tests/browser_server.py, final diff and Git-ignore checks.

## Risks and release
Legacy data remains supported until an explicit migration; existing tests continue exercising that compatibility mode. Do not run old and new servers over the same store. Do not infer timezone or reverse-parse legacy string values. No history pruning. Export/import is an explicit complete-store operation, not an implicit merge. Rollback uses a complete pre-migration backup with the server stopped.

## Baseline
2026-12-25 (+08:00): backend 275 tests passed; frontend 130 tests passed. SDLC ignore helper reported already-current/effective. Existing worktree is main with unrelated project settings changes; no branch or remote operations are needed.
