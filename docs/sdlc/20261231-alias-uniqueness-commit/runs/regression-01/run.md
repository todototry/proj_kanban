# Run: regression-01

## Run overview

- Purpose: Verify existing Alias uniqueness changes before user-authorized commit and main merge; known lifecycle gaps remain
- Kind / stage: check / implementation
- Related criteria: docs/task-ai-enrichment.md Task alias contract
- Parent: N/A; no parent execution supplied.
- Project Git policy: already-current
- Execution status: succeeded
- Started: 2026-12-31T10:32:29.541635+00:00
- Ended: 2026-12-31T10:32:31.800503+00:00
- Code revision: 5f17a5b05458cf31b066158f1044a433b74e7f1c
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
/Users/I744932/.pyenv/versions/3.14.3/bin/python3 /Users/I744932/workstreams/categorization/proj_kanban/.worktrees/feature/ai-inbox-auto-plan/docs/sdlc/20261231-alias-uniqueness-commit/runs/regression-01/scripts/reproduce.py
```

The launcher allocates a new run ID and records the following original command:

```bash
python3 -c 'import concurrent.futures, os, pathlib, subprocess; commands={"backend":["/Users/I744932/workstreams/categorization/proj_kanban/.venv/bin/python","-m","unittest","discover","-s","tests","-p","test_task_alias.py","-v"],"node":["node","--test","tests/task-alias.test.mjs"]}; logs=pathlib.Path(os.environ["AI_NATIVE_RUN_DIR"])/"logs"
def run(pair):
 name, command=pair; result=subprocess.run(command,capture_output=True,text=True); (logs/(name+"-stdout.log")).write_text(result.stdout); (logs/(name+"-stderr.log")).write_text(result.stderr); print(name+" exit="+str(result.returncode)); print(result.stdout); print(result.stderr); return result.returncode
with concurrent.futures.ThreadPoolExecutor() as pool: exits=list(pool.map(run,commands.items()))
assert not any(exits)'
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
