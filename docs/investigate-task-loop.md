# Agent launch, results and adoption

This replaces the former Investigate/Enrich/Implement loop. The current behavior is described
in detail in [Launch agents from Today](today-agent-launch.md) and
[Agent runs, results and task history](agent-run-state-machine.md).

## Contracts

- `agent_workflow.py`: single Git-tracked template library at `config/agent-prompts.json`
  (`id`, `label`, `hint`, `target_field`, `prompt`), task snapshot and Task/Request/Output
  prompt rendering, configured editable `footer`, launch prompt validation and atomic config saves.
- `orca_dispatch.prepare_plan` / `dispatch_plan`: shared UI/CLI preparation with Today,
  configured-base, worktree and Orca validation; the exact edited Complete Prompt (footer
  included) is frozen verbatim with no hidden extra append. No phase, status mapping or
  readiness gate exists. The run records
  template id/label and the Prompt snapshot.
- `agent_results.parse_result`: only a trailing `kanban.result.v1` JSON code block from a
  done run is adoptable. It validates the schema, whitelisted target field, summary, content,
  evidence list and open questions. Missing/invalid blocks stay ordinary reports.
- `POST /api/dispatch/runs/{id}/adopt`: optional result hash; compares the target field with
  its launch-time snapshot, rejects conflicts atomically, writes only `content` through the
  normal task transaction/agreement/history path and records before/after, run ID, template
  and time. `POST /api/dispatch/runs/{id}/dismiss` only marks the run record and never writes
  the task.

## User path

Today → Launch agent → inspect auto-rendered task snapshot → optionally select a template
(Request / Task / Output is inserted as editable text, Request first; the task snapshot labels
`Task description`) → edit the complete Prompt and editable footer → review frozen plan →
Launch agent. The flow shows four ordered tabs: Launch agent → Run detail → Result review →
Templates, with Run detail for metadata/changes/collapsed Prompt/Agent report and Result
review only for structured result adoption.
Status or incomplete task information only shows a hint.

Open a finished run → review status, template, target field, summary, before/after, evidence
and open questions → **Adopt to `<field>`** or **Not adopt**. History shows the change with a
clickable run ID that opens the run detail. Legacy and unparseable runs remain readable with
no adoption action.

## Verification and limits

Tests use temporary DATA_PATH/BACKUP_DIR and fake Orca runners; browser checks use
`tests/browser_server.py` and `/__tests__/dispatch-checks` with fake dispatch requests.
No personal data or real Agent is touched. No automatic acceptance/archive, merge/push/deploy,
next-round launch or Prompt A/B is included.
