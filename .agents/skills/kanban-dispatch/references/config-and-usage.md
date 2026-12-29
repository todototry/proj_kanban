# Local configuration and commands

Run from the board root:

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py init
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py analyze --source file
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py discover --query Component-Prediction
```

This project-scoped skill can be loaded by clients supporting `.agents/skills`; another
client can read its `SKILL.md` explicitly. Newly installed skills may require a new session.
For use outside this checkout, supply the absolute script and `--config` paths. No global
skill installation or client configuration is modified by this feature.

## Project settings (preferred)

Configure repositories through **Project menu → Project settings**. Names/aliases are editable,
internal identities are generated, and one default is optional. Per-repo run/verification
instructions enter the Prompt. Saving associates the repositories but never launches an Agent
or executes instructions. Manual import only adds old candidates to a draft for review/save.

The Skill uses saved `project.execution` instead of that project's local bindings, including
an explicitly empty list. Old Task overrides are not applied to configured projects. Explicit
repo selection may use the internal identity, name or alias; otherwise exact task name/alias
mentions take precedence over the default. Multiple matches require explicit selection.

The local file still supplies board source settings and the location for plans/ledger. Its
project bindings remain a legacy fallback only for projects not configured in the board.
Legacy `bind`/`confirm-target` refuse configured projects; use the page instead.
For standard board sources, analysis/preparation use defaults if this legacy file is absent.
Page-configured projects do not require running `init`; a missing custom config still refuses.

## Config v1 (legacy bindings)

`init` refuses to overwrite an existing config. It reads the board file without importing
`main.py`, then creates an entry for each stable project ID. Rename does not lose bindings.
All new projects start without confirmed repositories. Credentials are never needed here.

```json
{
  "version": 1,
  "board_file": "/absolute/board/data.json",
  "api_url": "http://127.0.0.1:12345",
  "projects": {
    "project-id": {
      "label": "Example project",
      "targets": [{
        "key": "service",
        "path": "/absolute/repo",
        "environment": "local",
        "confirmed": false,
        "verification": ["Run the repository's documented test suite"],
        "productive_branches": ["main", "master", "release/*"]
      }],
      "default_target": "service",
      "agent": null,
      "task_overrides": {
        "task-id": {"repo": "service"}
      }
    }
  }
}
```

When `agent` is null, the Orca installed-agent default is resolved during preparation and
frozen into the approved plan. Optional project `model` and `effort` are passed on launch;
effort requires model. Agent IDs must be listed by the selected local Orca host.
Verification entries are instructions, not shell commands executed by this CLI. Missing
runtime/credential files must be reported, never reconstructed. Productive patterns can
add repository-specific restrictions; built-in main/master/release restrictions always apply.

## Confirm a binding

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py bind --project project-id --key service --repo-path /absolute/repo --confirmed --default
```

Bind validates the exact existing Git root. It changes only local config. Without
`--confirmed`, it records a candidate; assigning a default is not confirmation. The CLI
never registers or clones repositories automatically. `discover` redacts remote URLs,
credentials and repository setup scripts from Orca output.

To confirm a candidate that already exists (without overwriting its address):

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py confirm-target --project project-id --key service --default
```

Only run this after the user explicitly confirms that repository. `discover` defaults to
ten rows; narrow with `--query`, or page with the returned `next_offset` and `--offset`.

## Prepare, then dispatch

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py prepare --project project-id --task task-id --repo service --source file --name cps-case-routing-analysis --template-id investigate --prompt-file /path/to/prompt.txt
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py dispatch --approve plan-printed-by-prepare
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py ledger
```

Preparation is not approval. The shared template library is one Git-tracked flat file
`config/agent-prompts.json` with `id`, `label`, `hint`, `target_field`, `prompt` and result
schema `kanban.result.v1`, plus the editable global footer. Templates prefill Request / Task /
Output text only (Request first, explicit `Task description`) and are not modes or gates.
Editing templates or footer affects future launches, not frozen plans or historical runs.
Without `--prompt-file`, the rendered Complete Prompt includes the configured footer. With
`--prompt-file`, the file is the complete Prompt sent verbatim; the server adds no hidden
footer text. Dispatch does not retry accepted requests. An unknown result keeps
the reservation and must be reconciled manually. No automatic cleanup or deletion of
worktrees is performed.

### Readable plan and workspace names

Prefer `--name` with a concise task-specific English kebab-case label (1..48 characters;
lowercase ASCII letters/digits and single separating hyphens). Without `--name`, a bounded
kebab-case name is derived from the original title; non-ASCII titles require an explicit
English name. The original task title remains unchanged. New plan IDs are
`plan-<name>-<8-hex-suffix>`; task branches/worktrees remain stable per task
(`task/<name>-<taskid>` or a saved task alias) and are stored in the frozen plan.

### Repository-local worktree creation

New plans include `worktree_backend: git`, the exact `worktree_path` under the approved repo's
`.worktrees/`, and a frozen `base_ref` / `base_commit`. The default base resolves from Project
settings' configured `base_branch` (locally, no fetch) or origin/HEAD, main or master. Missing
ignore rules are reported as warnings, not automatically edited. Preparation checks the
destination is absent and symlinks do not redirect the path.

## Independent result record

Provide a JSON file outside tracked source, containing only the selected task's result:

```json
{
  "outcome": "success",
  "summary": "Implemented the agreed change; awaiting user review.",
  "tests": ["Document the actual command and observed result"],
  "blockers": [],
  "evidence": "Agent ID / transcript reference / verification notes"
}
```

Allowed outcomes: `success`, `blocked`, `failed`. All are reported outcomes, not board
statuses. Run:

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py record-result --run run-id --result-file /absolute/result.json --confirm-ended
```

`--confirm-ended` attests that a person/coordinator checked the worker ended, or reconciled
an unknown launch and verified that no worker remains. There is no built-in continuous
monitoring. A recorded success never moves the task to Delivering/Archived, accepts work,
merges, pushes, or sends communications.

## Storage and API safety

Config, draft plans and ledger are owner-only files in ignored `.kanban-dispatch/` (or next
to an explicit custom config). Protect them like personal task data; prompts may include
sensitive task context. Only selected-task and bounded family context goes into a prompt,
not the complete board. Config/ledger writes use a process lock and atomic replacement.

API mode permits only loopback HTTP(S), refuses redirects/credentials/query parameters,
and requests GET state/workflow. The service can create a daily backup or migrate data
inside those GETs. `--source file` performs no board writes; legacy status/attention aliases
are normalized in memory only. Auto falls back on connection refusal/timeout, never on
an HTTP error, malformed JSON, or invalid board/workflow. Automated tests must use temporary
fixtures, fake network responses and fake Orca, not the personal running board.

## Current scope boundary

Round two adds only Project settings, saved execution configuration, manual candidate preview,
and Skill integration. Task schema/workflow gates are unchanged. Task overrides UI, remote
execution, task-state writeback, dispatch/result panels, supervision and automatic approval
remain future work. Local dispatch is tested with fakes; a real launch is a user-approved
operational check, not part of automated verification.
