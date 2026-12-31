<!-- SDLC-Dir: docs/sdlc/20261231-163935-ai-automation-design-restoration -->
<!-- Branch: feature/ai-inbox-auto-plan -->
# Proposed implementation order

Status: implementation authorized; core changes and regression checks landed, complete acceptance still open. Updated: 2026-12-31, Asia/Shanghai.
Sources: `intent.md`, `spec.md`, existing audit. Preserve all existing work; no commits/deployment implied.

## Review gate

The user approved the specification and its recommended §9 details, then authorized coding. Keep the Demo unchanged as the reference. Do not claim that the implementation or historical test totals satisfy the complete specification.

## Work packages

| Order | Scope / likely files | Exit evidence |
| --- | --- | --- |
| 1 | Private artifact/operation interfaces and non-legacy projection: `inbox_store.py`, `ai_inbox.py`, Inbox adapters | Typed independent rows, frozen records, legacy compatibility, open-work retention, failure injection. |
| 2 | Scope and independent preparation: `inbox_automation.py`, payload builders in task enrichment/Today/dispatch | Real-module payload capture for every trigger/type; full global capacity without unrelated content; follow and complete insights. |
| 3 | Existing execution seams: main.py callbacks, Inbox apply paths, `orca_dispatch.py` | Six cross-project permissions, revocation before execution, stale/partial rules, checks/provenance, no bypassed history/launch safeguards. |
| 4 | Observation: successful transaction hooks and existing dispatch collection | User changes during scans preserved; automatic-write recursion suppressed; live results delivered without UI; exact task/run scope. |
| 5 | UI restoration: `automation-settings.mjs`, `inbox.mjs`, `app.mjs`, styles | Approved Demo layout and wording, Current draft, right-workspace Run details, preloaded review and exact-ID notification navigation. |
| 6 | Complete isolated verification and deliverable report | Every UI/ACT/GAP mapped to pass/fail/not-run evidence, including desktop/narrow screenshots and split/legacy history paths. |

Each package must retain partial work/failure states rather than adding a recovery platform. Any additional module should reduce the coordination interface, not duplicate existing board/dispatch behavior. Do not relocate unrelated code as part of restoration.

## Verification strategy

- Backend: real FastAPI routes, InboxStore, payload builders, validation, transaction/history and dispatch-plan logic; fake only AI/network/runner adapters. Temporary DATA_PATH, BACKUP_DIR, history and private-store paths for every test.
- Node: settings draft lifecycle, suggestion/action labels, row visibility, response-type handling, frozen-record presentation and queued mutations.
- Isolated browser server: no personal-board mutations; preloaded dialogs, dirty sessions, History workspace, settings fidelity, notification targets/highlights and accessibility.
- Failure cases: one-generator/all-generator failures, cancellation, permission revocation, changed task/Today occupancy, unknown dispatch and post-commit private publication failure. Assert actual stored state, not only mocked callback counts.
- Existing suites remain necessary regression checks. Acceptance must additionally cite individual scenarios in `spec.md` §8; totals alone do not establish delivery.

Verification uses the repository's local-only isolated browser harness on 127.0.0.1:12358, not the personal service or an external application deployment. See browser-01/browser-02 for exact process IDs, source identity, access, outputs and cleanup.

## Completion and operational boundaries

Design completion means reviewable specification and traceability, not delivered functionality. Implementation completion requires evidence above and explicit residual gaps. Deployment/restarting the personal service is a separate user-authorized operation; no automatic configuration changes or commits.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-31 | Executed packages 1–5 and isolated regression checks; package 6 remains partial. Removed the unused previous coordinator. | Restore the approved behavior without retaining two competing scan implementations. | inbox_generation.py, inbox_automation.py, main.py, UI modules, tests, verify.md |
