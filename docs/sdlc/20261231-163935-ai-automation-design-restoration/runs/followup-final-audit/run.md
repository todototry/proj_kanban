# Run: followup-final-audit

## Run overview

- Purpose: Final run validation, selected-source freshness, ignore policy and diff integrity
- Kind / stage: check / implementation
- Related criteria: follow-up-worker-spec.md evidence delivery and repository protection
- Parent: N/A; no parent execution supplied.
- Project Git policy: already-current
- Execution status: succeeded
- Started: 2026-12-31T09:49:42.941900+00:00
- Ended: 2026-12-31T09:49:43.528802+00:00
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
/Users/I744932/.pyenv/versions/3.14.3/bin/python3 /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan/docs/sdlc/20261231-163935-ai-automation-design-restoration/runs/followup-final-audit/scripts/reproduce.py
```

The launcher allocates a new run ID and records the following original command:

```bash
python3 docs/sdlc/20261231-163935-ai-automation-design-restoration/runs/followup-final-audit/scripts/audit.py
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
