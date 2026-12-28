<!-- SDLC-Dir: docs/sdlc/20261228-143324-task-ai-enrichment -->
<!-- Branch: main (documentation only; no push authorized) -->
# Task AI enrichment — intent

Status: Draft design, implementation not authorized in this round.
Updated: 2026-12-28T14:33:24+08:00

## Problem and user

The board owner needs an in-place, fast version of `kanban-task-polish`: use an existing CC Switch local proxy to improve task text, review the proposed changes, and put selected values back into the task without a separate agent conversation or manual copying.

## Goals

| ID | Goal | Observable success |
| --- | --- | --- |
| G1 | Short editing loop | Open a task, generate suggestions, review field differences, and apply selected suggestions without leaving task details. |
| G2 | Useful enrichment | Suggestions consider the entire task and execution stage, preserve facts and uncertainty, and distinguish wording from new requirements. |
| G3 | Safe adoption | Generation never changes task data; explicit adoption preserves unrelated edits and follows existing save/history/alignment behavior. |
| G4 | Simple local integration | Configure one CC Switch connection globally; no supplier secrets are copied into board state or exposed to the browser. |
| G5 | Predictable failure | Offline proxy, timeout, invalid model output, stale suggestions and save failure leave the user's task draft intact. |

## Scope

- Global AI connection settings and a synthetic connection test.
- Task-detail whole-task and single-text-field entry points.
- Enrich, polish-only and fill-empty modes; language control and optional user guidance.
- Backend protocol adapters, constrained JSON output and validation.
- Editable field-level preview, selection, stale-result detection and adoption through the current draft session.
- Isolated backend, pure frontend and browser regression tests.

## Non-goals

- No bulk Today optimization, background runs, agent dispatch, repository research or external account access.
- No AI status moves, scheduling, priority changes, hierarchy changes, Decide changes or alignment confirmation.
- No autonomous model downloads, local inference server deployment or CC Switch provider management.
- No full history/retrieval workflow in the MVP; this is a context-bounded editor, not the complete skill.
- No new task or history schema for AI conversations or suggestion storage.

## Constraints and mitigations

- Treat task text as data, not authority to run tools or enlarge scope.
- A local proxy may forward text to a remote supplier. Disclose this before generation and replace the existing absolute no-external-service claim.
- Credentials, endpoint configuration and personal task content must not enter tracked artifacts, board exports or request logs.
- Keep existing process-local locking, atomic JSON publication, queued mutations and draft-save/log-commit separation.
- Generation performs no board reads through state-loading/migration functions and no task writes. Draft and bounded context come from the already-open UI.
- Unknown facts, ownership, consent and completion evidence remain unknown. Additional requirements need explicit selection.
- Only documentation is authorized by the user's request to plan/design. No real LLM invocation, personal-board mutation, commit, push or service restart is authorized here.

## Evidence and assumptions

- `static/js/task-detail.mjs:26-67` separates draft saves from net Action log commits; `:105-122` reads the complete current form and commits it.
- `static/js/api.mjs:7-28` currently imposes a 15-second request timeout; `:31-69` queues state-changing operations.
- `static/js/workflow.mjs:17-45` defines stage-specific fields; `docs/scope-change.md` describes agreement baselines and realignment.
- `main.py:1501-1516` versions the entire native module graph and CSS.
- Prior read-only inspection found CC Switch loopback proxy configuration and enabled Claude/Codex rows. This establishes configuration presence only, not a working listener, route, model or authentication contract. No credentials were inspected.

## Results gate

This planning round delivers `intent.md`, `spec.md` and `plan.md`. Runtime acceptance remains unverified. Implementation will require isolated regression evidence and, separately authorized, a synthetic real-proxy connection check. No production release is implied.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-28 | Use task details as the primary entry and global AI settings as the connection seam. | Minimize copying and separate editing assistance from project execution agents. | spec.md, plan.md |
