# Agent runs, results and task history

This documents the **current implemented model**. There are no Agent phases or
status→phase mappings. A launch is one editable Prompt template starter plus an editable
configured footer.

## 1. Independent axes

### Task stage

```text
Backlog → Defining → In progress → Delivering → Archived
          ↑ / return paths and Blocked detours are explicit user actions
```

`GET /api/workflow` is authoritative. Agent launch, run completion, adoption or dismissal
never invokes a task-stage transition. Today membership, Decide, progress and agreement
confirmation remain independent. Task status and agreement completeness may show as
non-blocking hints in the launch dialog; they never block a launch.

### Agent run

```mermaid
flowchart LR
  Draft[Current editable Prompt] --> Prepare[Prepare: freeze exact prompt + footer]
  Prepare -->|Inputs / task changed: prepare again| Draft
  Prepare --> Approval[Human exact-plan approval]
  Approval --> Reserved[reserved]
  Reserved --> Worktree[worktree_created: create / reuse task worktree]
  Worktree --> Launched[launched: prompt delivery proven]
  Reserved --> Unknown[unknown: retained reservation / manual reconciliation]
  Worktree --> Unknown
  Launched --> Live[Orca live state: working / done / failed / unavailable]
```

`run.state` remains `launched` when `live_state` becomes `done`. Unknown outcomes are not
silently retried. The run records the template id/label snapshot, edited Prompt snapshot,
worktree path, branch, base commit and agent/model information. Later template edits do not
rewrite prepared plans or historical runs.

### Result adoption

```mermaid
flowchart LR
  Working[Working / no final result] --> Final[Done final reply]
  Final --> Ordinary[Missing/invalid kanban.result.v1: ordinary report, not adoptable]
  Final --> Parsed[Valid kanban.result.v1: ready for decision]
  Parsed --> Dismiss[Not adopt: keep run, task unchanged]
  Parsed --> Guard[Adopt: compare target field with launch snapshot]
  Guard --> Conflict[Field changed since launch: conflict, no overwrite]
  Guard --> Adopted[Atomic field write + history with run ID/template]
```

Adoption does not equal Task done, acceptance or agreement confirmation. Only the parsed
`content` is written, to the final returned `target_field` after whitelist validation. For
`description`, adoption prepends a dated record (`### Agent result · <time> · <run id>` +
content) above the existing description so newer records appear first; description input has
no fixed length cap. Other target fields replace their value as before. History records field
before/after, run ID, template and time; the history table has an explicit clickable **Agent
run** column that opens that run detail. Legacy runs remain readable without automatic
conversion.

## 2. Global template library

`config/agent-prompts.json` is one Git-tracked flat file. Each template contains `id`,
`label`, `hint`, `target_field` and `prompt`; the library declares `kanban.result.v1`.
Templates are optional Prompt starters only, selected with tabs. Selecting one renders
Request / Task / Output as plain editable text with Request first and an explicit
`Task description` in the task snapshot; it is not a mode and participates in no gate.
Target fields are restricted to existing task text fields. **Settings → Agent templates…**
and the launch dialog's **Manage templates…** edit the same library through
`/api/agent-templates`, including the global footer default.

Every launch Complete Prompt contains the configured footer at its end (default: work only
inside the assigned worktree; do not push, merge or deploy; do not modify board data or task
status; report verified and unverified items honestly). The footer is editable globally in
the Templates tab as the default for future launches; each launch's editable Complete Prompt
is the single source of truth (its footer included at the end) and the exact frozen Complete
Prompt text is sent to Orca. The
launch/run/template UI exposes four flow tabs in workflow order:
Launch agent → Run detail → Result review → Templates. Contents do not cross tabs: Run detail
holds metadata/changes/Prompt sent (collapsed)/Agent report, while Result review holds only
the structured result and adoption decisions. Project settings and launch use the
same installed-agent dropdown.

## 3. History navigation

```text
Agent run kanban.result.v1 → parsed content + before snapshot
       ↓ explicit Adopt with result-hash and conflict guard
Current Task → target_field
       ↓ normal atomic task transaction
Task Change history / field history
  • field_changed: before/after + run ID + template + evidence + time
       ↔ clickable run ID ↔ Agent run details
```

Run lists and details derive decision status from the run record and normal history. A
dismissed or unparseable run keeps its Prompt, report and conversation readable. After split
cutover, values and history publish as the recoverable pair; plans, receipts and conversation
snapshots remain ignored `.kanban-dispatch/` operational records.


## 5. Run / result / task binding and provenance

The three field-like concepts are intentionally different:

- **Template field** (`run.template_target_field`): the target field suggested by the selected
  template at launch time. It is only a default seed for the Prompt; it is not a gate.
- **Proposed field** (`structured_result.target_field` / the returned `kanban.result.v1`
  `target_field`): the field the Agent actually returned in its final contract block. It wins
  over the template suggestion after server whitelist validation.
- **Adopted field** (`run.decision.target_field` and the task history row's `field_name`):
  the field the human actually adopted. The legacy alias `decision.field` is kept in sync.

Where each piece is stored:

| Data | Location | Binding |
| --- | --- | --- |
| Run identity, task binding | `.kanban-dispatch/ledger.json` run record: `id`, `project_id`, `task_id`, `task_title` | Run ID belongs to one task/project |
| Prompt / template / footer snapshots | Run record + frozen plan: `prompt`, `prompt_footer`, `template_id`, `template_label`, `template_target_field`, `result_schema` | Immutable launch provenance; later template edits do not rewrite it |
| Parsed result | Derived live from the run's saved `final_message` and frozen plan context (`before`), never trusted from Agent-supplied before text; `result_hash` identifies it | Bound by run ID; no separate authoritative result file |
| Decision | Run record `decision`: `status`, `field`/`target_field`, `template_id`, `template_label`, `result_schema`, `result_hash`, `at`; dismissed runs keep `status: dismissed` | Distinguishes adopted vs not adopted; adopted fields are also recoverable from task history |
| Task field change | Normal task field value plus Change history row metadata: `agent_run_id`, `agent_result_hash`, `agent_template_id`, `agent_template_label`, `human_action`, `source`, `change_kind`, `result_summary`, `evidence` | `field_name` is the adopted field; clicking the Agent run ID opens the run detail |
| Description entry | For `description` only, field text starts with `### Agent result · <time> · <run_id>` above the previous description | Newest record first; old text preserved below |

Result review displays a compact binding line (`Run`, `Task`, `Template`, `Contract`) plus the
proposed field so the source chain is explicit. Task history remains the board-visible
provenance source; the ignored `.kanban-dispatch/` ledger keeps run execution and decision
state. If the ledger is missing after relocation, task history still shows the adopted field
change and run ID, but run detail requires the original dispatch directory.
