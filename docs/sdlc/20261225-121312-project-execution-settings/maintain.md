<!-- SDLC-Dir: 20261225-121312-project-execution-settings -->
<!-- Branch: main -->

# Project settings delivery

The approved first slice of round two is implemented and verified: multi-repo Project settings,
editable names/aliases with generated internal identity, one optional default, optional Agent
preferences, per-repo run/test guidance, manual candidate import, and authoritative Skill reads.
Saved empty config does not revive old mappings. Exact-plan launch approval remains separate.

## Use

Restart the running board service and refresh open tabs so the full versioned module graph
and the new API are available. Open **Project menu → Project settings**, add repositories or
import local candidate rows, review names/aliases/paths/instructions, then save. Saving only
associates repositories; it does not execute a task. No personal Project configuration has
been saved by development tests. The user's board data bytes remain unchanged.

## Status and remaining scope

Implementation and automated/desktop checks are complete; see `verify.md`. No independent
review, deployment, real worker launch, user acceptance, source commit or push was performed.
The user's unrelated changes were preserved. Existing task workflows and Today behavior are
unchanged; no new Python package, environment file, frontend build or external service is needed.

Task repo override UI, execution/result panels, remote work and controlled task-state writeback
remain separate next steps. Keep the independent execution ledger as-is. A Project config
edit invalidates an affected prepared plan; prepare and approve again rather than retrying
an old launch. Internal IDs, not editable names, preserve repository/default identity.

Re-run backend, Node and isolated native browser tests when changing the settings contract
or UI. Verify the source-of-truth/explicit-clear cases whenever changing the Skill. Do not
automatically import, confirm, clear, migrate or discard personal configurations/ledgers.
