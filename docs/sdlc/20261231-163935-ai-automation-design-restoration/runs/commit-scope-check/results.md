# Results: commit-scope-check

## Execution outcome

- Purpose: Verify exact staged Inbox tree with unrelated Alias edits excluded before authorized commit and main merge
- Status: succeeded
- Started / ended: 2026-12-31T10:19:12.971029+00:00 / 2026-12-31T10:19:41.018790+00:00

## Key findings and evidence

The recorded command completed with exit code 0; primary output is preserved in the logs.
- Primary evidence: [stdout](logs/stdout.log), [stderr](logs/stderr.log),
  and [execution metadata](execution.json).

## Conclusions

The exact staged Inbox-only tree passed 680 backend tests (`logs/backend-stderr.log`, lines 712–714) and 222 native-module tests (`logs/node-stdout.log`, lines 223–226). `logs/staged-tree.json` records the Git tree and actual commands. Counts differ from the dirty-worktree 684/223 because independent uncommitted Alias tests/code were deliberately excluded. The snapshot was exported from the index to an owned temporary directory and removed afterward; no personal data or service was touched. This establishes scoped regression readiness for the authorized commit/merge, not complete visual acceptance or deployment.

The local execution completed successfully. Task-specific correctness and goal attainment require assessment of its primary evidence.

## Limitations and unresolved questions

This recorder reports execution facts. It does not infer acceptance, human approval, or deployment.
Reproduction requires the recorded environment and selected input versions; unrecorded dependencies remain outside this evidence.

## Next step

Assess the actual task outputs against the versioned criteria and update this narrative with sourced findings.
