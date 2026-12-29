# Investigate → human review → Implement (first round)

## Module contracts

- `agent_workflow.prompt_parts`: editable generated/custom body + code-owned locked
  rules/sources/current inputs/context/result contract. Neither custom body nor tracked
  templates remove the read-only/no-board-write rules. Full Prompt and hashes are frozen.
- `orca_dispatch.prepare_plan` / `dispatch_plan`: shared new-plan interface for UI and CLI;
  Today/readiness/configured-base checks, stable task worktree and exact-plan launch. Older
  frozen plans retain their original branch/path dispatch adapter. No automatic relocation.
- `agent_results.parse_final`: only the final trailing `KANBAN_RESULT_V1` JSON block of a
  done Investigate run, schema 1 and matching plan ID. Facts have evidence; proposals are
  bounded text fields and wording/evidence/requirement kinds. The server supplies `before`
  from the frozen launch snapshot, never trusting an Agent-provided original.
- `POST /api/dispatch/runs/{id}/review`: explicit confirmed selection + result hash. New
  selected fields must still equal their launch originals; any conflict rejects the entire
  mutation. Uses `update_state`, agreement tracking and `log_change`, not raw JSON edits.
  Prior adoption is additive and never an implicit undo or repeat write over later edits.
- `task.agent_review`: bounded latest confirmed handover; prior per-run adoption remains
  accessible from normal history. Board values/review/history publish atomically, with no
  second authoritative review ledger. Only latest review can seed a continuation.

## User path

Today → Launch agent → Investigate → enter brief/additional instructions/sources → edit
Prompt body if desired → inspect locked rules and exact frozen Prompt → Approve & launch.

**Task fields to investigate** defaults to the task's current stage and lets the user select
focus fields explicitly. Each selected field must receive a `field_reviews` assessment:
`proposed`, `no_change`, or `needs_input`, with a summary, evidence references and field-specific
questions. Only `proposed` has a corresponding adoptable before/after. No arbitrary report
paragraph is converted to a field suggestion. Old structured results retain their original
hash/contract; fields without an explicit assessment show `not_assessed`, not “no change”.

Open finished run → review facts/evidence, before/after proposals, options/costs and open
questions → select entries → explicitly confirm review/adoption → Prepare next Implement
round → enter round goal → check readiness and approve its new exact frozen plan.

The run drawer separates **Field review**, **Agent report** and **Approved Prompt**. Long
content cannot shrink sibling sections to zero; report and Prompt have focusable scroll
areas, with an outer dialog scroll area and fixed header/actions. Field-specific open
questions join the confirmed continuation summary without inheriting unconfirmed findings.

Any draft input/paste invalidates approval immediately; IME composition remains fenced
until compositionend. A 200 ms prepare debounce and captured draft/sequence checks reject
old responses. Custom body is never replaced on prepare; Restore is explicit. Input changes
are shown as stale with a generated-body comparison and refreshed locked-input preview.

Legacy prose stays readable, but no paragraph/mid-turn inference becomes adoptable evidence.
Use a new Investigate run with the final contract. The human confirms evidence claims;
the software does not independently verify truth, task completion or acceptance.

## Verification and limits

Run backend/Node suites from `AGENTS.md`. Isolated DOM checks:
`.venv/bin/python tests/browser_server.py --port 12347`, then
open `/__tests__/dispatch-checks`. That page uses only fake dispatch/mutation requests;
backend tests use temporary DATA_PATH/BACKUP_DIR and fake Orca runners. No personal result
is written to tracked fixtures/docs, and no real Agent is started by these tests.

No AI console, supervision, Verify phase, automatic next round, workflow/Today/Decide
changes, acceptance/archive, merge/push/deploy or Prompt A/B. Live model/Orca integration
is not proven by fake-runner checks. Instructions are not an operating-system sandbox.
