# Run: followup-node-02

## Run overview

- Purpose: Final native-module regression after exact-ID insight reveal fix
- Kind / stage: check / implementation
- Related criteria: spec.md §8 frontend compatibility
- Parent: N/A; no parent execution supplied.
- Project Git policy: already-current
- Execution status: succeeded
- Started: 2026-12-31T09:44:19.390767+00:00
- Ended: 2026-12-31T09:44:19.890484+00:00
- Code revision: 4b3c27b0578453cf8ccf40dad228bf56b1691087
- Branch: feature/ai-inbox-auto-plan
- Inputs / configuration: [manifest](inputs/manifest.json); selected sources and reproduction launcher are retained.

## Environment

- Working directory: /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan
- Recorder Python: 3.14.3 (main, Jun 13 2026, 18:35:03) [Clang 21.0.0 (clang-2100.1.1.101)]
- Platform: macOS-26.7.5-arm64-arm-64bit-Mach-O
- Reproduction requirements: Use the recorded local runtime and project dependencies.
- Child output directory: AI_NATIVE_RUN_DIR is set to this run directory.

## Reproduce

Run with the recorded input versions and dependencies:

```bash
cd /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan
/Users/I744932/.pyenv/versions/3.14.3/bin/python3 /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan/docs/sdlc/20261231-163935-ai-automation-design-restoration/runs/followup-node-02/scripts/reproduce.py
```

The launcher allocates a new run ID and records the following original command:

```bash
node --test tests/agent-history.test.mjs tests/agent-run.test.mjs tests/agent-templates.test.mjs tests/ai-api.test.mjs tests/ask-ai.test.mjs tests/attention.test.mjs tests/bandwidth.test.mjs tests/collaboration.test.mjs tests/dependencies.test.mjs tests/dispatch.test.mjs tests/frontend.test.mjs tests/history-query.test.mjs tests/history-state.test.mjs tests/inbox.test.mjs tests/markdown.test.mjs tests/parent-history.test.mjs tests/project-settings.test.mjs tests/project-tabs.test.mjs tests/schedule.test.mjs tests/scope.test.mjs tests/statuses.test.mjs tests/subtask-plan.test.mjs tests/subtasks.test.mjs tests/task-alias.test.mjs tests/task-delete.test.mjs tests/task-enrich.test.mjs tests/today-planner.test.mjs tests/today-resize.test.mjs tests/transfer.test.mjs
```

The saved [reproduction launcher](scripts/reproduce.py) checks selected input identities before replay.

## Outputs and recovery

- Findings and conclusions: [results.md](results.md)
- Stdout: [logs/stdout.log](logs/stdout.log)
- Stderr: [logs/stderr.log](logs/stderr.log)
- Execution metadata and output identities: [execution.json](execution.json)
- Local files: scripts/ for launchers; inputs/ for snapshots; logs/ for raw output;
  results/ for analysis tables/reports; artifacts/ for models/data/build objects.
- Metrics: metrics.json when actually produced; otherwise N/A.
- Command exit: 0
- Recovery: Inspect the retained logs and create a new linked run for a new launch.
- Verification: Criterion judgments belong in the effort verify.md.
