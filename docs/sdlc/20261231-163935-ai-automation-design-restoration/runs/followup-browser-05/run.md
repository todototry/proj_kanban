# Run: followup-browser-05

## Run overview

- Purpose: Exact insight returned-ID navigation and unchanged Demo settings/Run details comparison
- Kind / stage: check / implementation
- Related criteria: spec.md §§2.1,2.2,2.3,8
- Parent: N/A; no parent execution supplied.
- Project Git policy: already-current
- Execution status: succeeded
- Started: 2026-12-31T09:42:16.820381+00:00
- Ended: 2026-12-31T09:42:32.968904+00:00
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
/Users/I744932/.pyenv/versions/3.14.3/bin/python3 /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan/docs/sdlc/20261231-163935-ai-automation-design-restoration/runs/followup-browser-05/scripts/reproduce.py
```

The launcher allocates a new run ID and records the following original command:

```bash
/Users/I744932/workstreams/categorization/proj_kanban/.venv/bin/python docs/sdlc/20261231-163935-ai-automation-design-restoration/runs/followup-browser-05/scripts/browser.py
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
