# Project execution settings

Open **Project menu → Project settings**. Each project may associate multiple local Git
repositories, or none for non-code work. Editing and importing are draft-only; **Save project
settings** records the associations, while **Cancel** keeps the saved version. Dirty drafts
ask before discard. Failed saves retain all fields for retry; an overlapping configuration
change asks you to reopen settings before saving.

## Repository fields

- **Repository name** identifies the repository. **Short names / aliases** help the Skill
  interpret names used in task titles/notes; separate aliases with commas or newlines.
- **Local repository path** is an absolute Git root. Saving verifies the local directory
  with a read-only Git command; it never fetches, installs, runs hooks or launches an Agent.
- **Default repository** is one optional radio selection; removing it clears the default.
- **Base branch** is the starting branch for new feature branches and worktrees, e.g. `main`
  or `origin/main` (full `refs/heads/...` and `refs/remotes/...` names also work). It is not
  the new branch's upstream. Blank/older configurations retain the default lookup:
  `origin/HEAD`, then local `main`, then `master`. Preparation resolves the configured branch
  locally and pins its commit; a missing branch fails without fallback or automatic fetch.
  Saving validates the name only, not its existence. Creation retains `--no-track` and
  immediate upstream safety checks. For ambiguous local/remote names, use a full ref.
- **Run instructions** and **Tests / verification** belong to each repository. Include
  applicable startup/test commands, expected outputs and service/benchmark/pipeline constraints.
  Instructions enter the prepared Prompt, not the execution of a settings save. Never put
  passwords, tokens, or environment-file contents in these fields.
- Repository identities are generated internally. Changing a name/alias retains the identity
  and default selection. A path or alias cannot be associated twice in the same project.
- Agent/model/effort are optional project preferences. Blank Agent uses the local Orca default
  at preparation; effort requires an explicit model. Availability is checked during preparation,
  not by launching an Agent from the settings page. Only local targets are supported here.

## Source of truth and old mappings

Saved `project.execution` is authoritative. The Skill reads it through the board's state API
or a filesystem snapshot. Even an explicitly empty list overrides the old project's local
mapping; a removed repository must never reappear through fallback. An unconfigured project
may continue to use first-round local mappings until the user saves its Project settings.

**Import local candidates** reads only that project's known repo fields from
`.kanban-dispatch/config.json` next to the board data file. It never returns the full file,
copies Agent/default preferences, overwrites draft bindings, or saves anything. Review the
draft and save to associate the imported repositories. This save is the association confirmation;
no separate candidate/confirmed checkbox is required. Source/ledger location configuration stays
local, but its old project mappings/Task overrides cannot override a configured project.

## Dispatch remains a separate approval

Explicit repository selection wins over task name/alias matches; unambiguous matches win
over the default, then a sole repository may be used. Multiple repository mentions require
clarification, not an arbitrary default. Aliases identify candidates, never authorize work.
The Skill prepares the selected Task's scope, repo, Agent, verification and full Prompt.
Only approval of that exact plan allows worktree/Agent creation. Read-only investigation
does not become implementation merely because run instructions exist.

This slice does not add Task override UI, dispatch/result panels, remote execution, automatic
supervision, or task-state writeback. It does not modify status gates, ownership, Today hours,
personal data through automated tests, repository files, or the independent execution ledger.

## API contract

`PATCH /api/projects/{project_id}/execution` accepts:

```json
{
  "execution": {
    "targets": [{
      "key": "generated-internal-identity",
      "name": "Service",
      "aliases": ["CPS"],
      "path": "/absolute/repository/root",
      "environment": "local",
      "base_branch": "origin/main",
      "run_instructions": "Use the existing documented runtime files",
      "verification": ["Run the repository's tests and report actual results"],
      "productive_branches": []
    }],
    "default_target": "generated-internal-identity",
    "agent": null,
    "model": null,
    "effort": null
  },
  "expected_execution": null
}
```

`expected_execution` is required: null for a project with no saved configuration, otherwise
the complete configuration captured when the page opened. Stale saves return 409 before
repository checks/writes. The response replaces the complete board snapshot, so the frontend
uses `store.mutate()`. Writes remain within the existing locked atomic transaction.

`GET /api/projects/{project_id}/execution/candidates` returns `{targets, source, draft_only}`,
not a board snapshot. The frontend reads this through `api()`, never publishes it as state.
Unknown projects fail; malformed local candidates fail without partial import. Opening normal
state/candidate APIs can trigger the board's existing daily backup behavior. No lazy migration
adds execution configuration to projects on read.
