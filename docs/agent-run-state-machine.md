# Agent rounds, review and task history

This documents the **current implemented model**, not an automatic scheduler. Before this
document the code already had independent states/gates, but no complete user-facing state
chart. Do not describe the first round as a single Investigate → Implement task state machine.

## 1. Three independent state axes

### Task stage: the board owns the transition graph

```text
Backlog → Defining → In progress → Delivering → Archived
          ↑ / return paths and Blocked detours are explicit user actions
```

`GET /api/workflow` is authoritative. `main.TRANSITIONS` also allows defined return paths
and Blocked entry/resumption; the line above is only the normal forward flow. An Agent round
ending, result review, or field adoption does not invoke any of these stage transitions.
Today membership, Decide, progress and agreement confirmation remain independent.

### Agent round: frozen approval + execution receipt

```mermaid
flowchart LR
  Draft[Current draft] --> Prepare[Prepare: freeze exact plan]
  Prepare -->|Inputs / task / policy changed: prepare again| Draft
  Prepare --> Approval[Human exact-plan approval]
  Approval --> Reserved[reserved]
  Reserved --> Worktree[worktree_created: create / reuse task worktree]
  Worktree --> Launched[launched: prompt delivery proven]
  Reserved --> Unknown[unknown: retained reservation / manual reconciliation]
  Worktree --> Unknown
  Launched --> Live[Orca live state: working / done / failed / unavailable]
```

`run.state` remains `launched` when `live_state` becomes `done`; these are different axes.
Unknown outcomes are not silently retried. The phase and task stage at launch are recorded
independently. Old annotations can be read from their frozen plan without rewriting a run.

### Result and human review: not task acceptance

```mermaid
flowchart LR
  Working[Working / no final result] --> Final[Done final report]
  Final --> ReadOnly[Unstructured or invalid: read report only]
  Final --> Ready[Valid explicit Investigate result: ready for review]
  Ready --> Select[Human selects facts / fields / rejected options]
  Select --> ReviewOnly[Confirm review only: no task fields changed]
  Select --> Guard[Confirm review + selected field writes]
  Guard --> Conflict[Original / result conflict: retain draft, no writes]
  Guard --> Adopted[Atomic task fields + review + source history]
  ReviewOnly --> Reviewed[Reviewed result]
  Adopted --> Reviewed
  Reviewed --> Next[Optional: prepare another approved round]
```

Reviewed-with-zero-adopted-fields is a valid outcome. It means only review was recorded,
either because the Agent proposed no field changes or the human selected none. It is not
“accepted delivery”, “Task done”, or an invisible successful field write. Re-review may add
adoption but never implicitly undo or overwrite an earlier adopted value.

## 2. Global phase policy is a recommendation, not a required phase chain

Default tracked configuration (`config/agent-workflow.json`):

| Task stage | Recommended phase | Authorized operation |
| --- | --- | --- |
| Backlog | Investigate | Read-only discovery |
| Defining | Enrich | Read-only task-definition proposals |
| In progress | Implement | Agreed code/product implementation |
| Blocked | Investigate | Read-only dependency/uncertainty investigation |
| Delivering / Archived | None | Review delivery; no new execution launch |

Settings can change recommendations. `/api/tasks/{id}/dispatch/options` and server readiness
decide actual availability. The user can choose another available phase; Today and exact-plan
approval remain required. Structured field adoption currently covers **Investigate**, not
every phase. Enrich/Implement reports do not automatically produce adopted or accepted tasks.

## 3. What “Prepare next Implement plan” actually does

1. Require the latest explicitly reviewed result, Today, and Implement readiness: not
   Backlog/Blocked/completed, with Decide = decided plus Who/Scope/Deliverable/Criteria.
2. Inherit confirmed facts, adopted changes, rejected options and open/field questions.
   Do not inherit unconfirmed findings as accepted facts or copy the whole conversation.
3. Ask the user for **this round's goal** and execution choices.
4. Prepare freezes the current task/config/workflow/context, base, target and full Prompt.
   It does not launch, change task fields or change task stage.
5. Only **Approve & launch** creates a new run/conversation and starts an Agent, usually
   reusing the same task worktree. The run records `source_run_id` and its new `round_goal`.
6. Review that run's result separately. No automatic acceptance/archive/merge/push/deploy.

If Implement readiness is missing, the UI explains why the next button is unavailable.
The human can revise the task agreement/stage explicitly or choose another Investigate run;
confirming review alone does not remove a readiness gate.

## 4. Adoption destination and history navigation

```text
Agent run result → selected before/after proposals
       ↓ explicit confirmation + original-value guard
Current Task → same fields in Task details
       ↓ same atomic transaction
Task Change history / field history
  • field_changed: before/after + evidence + kind + agent_run_id
  • Agent result review: confirmed facts, adopted fields, rejected options, open questions
       ↔ source link ↔ Agent run details / Runs for this task
```

Root text fields write to `title`, `description`, `attention_note`; definition/execution text
fields write to `checks.<field>`. Only selected new fields change. History retains the normal
four-column table and places the Agent source link in the field cell. No fabricated execution
events are added to task history merely because an Agent launched or ended.
The source label distinguishes **human review/adoption** from the Agent's authorized operation:
an Investigate Agent stays read-only; the human adoption command is what writes task fields.

The run list derives human review/adoption badges from the **same board/history records**,
not a duplicate review ledger. The bounded latest `task.agent_review` is the current handover;
older per-run reviews remain queryable in history. Legacy history metadata survives the UI
adapter, so both legacy and split stores can navigate to the source run.

After split cutover, values and history publish as the existing recoverable pair. Plans,
Agent receipts and conversation snapshots remain ignored `.kanban-dispatch/` operational
records. Complete board/history export does **not** yet export that dispatch directory; a
missing run after relocation is reported without deleting history or starting another Agent.
