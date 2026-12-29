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
        "task-id": {"repo": "service", "mode": "investigate"}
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
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py prepare --project project-id --task task-id --repo service --source file --name cps-case-routing-analysis
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py dispatch --approve plan-printed-by-prepare
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py ledger
```

Preparation is not approval. Approval applies to the exact prompt, task family context,
source mode and configuration hash. Shared phase metadata and markdown prompt templates are
tracked in `config/agent-workflow.json` and `config/prompts/agent/*.md` (not `data.json`);
changing them changes the workflow hash and requires a new plan. Dispatch
does not retry accepted requests. An unknown result keeps the reservation, with receipts
and errors retained in the ledger, and must be reconciled manually. No automatic cleanup
or deletion of worktrees is performed. Each run gets a unique `feature/kanban-...` branch.

### Readable plan and workspace names

Prefer `--name` with a concise task-specific English kebab-case label (1..48 characters;
lowercase ASCII letters/digits and single separating hyphens). For example:

| Task purpose | Suggested name |
|---|---|
| Investigate CPS complaint routing | `cps-case-routing-analysis` |
| Verify case exclusion identifiers | `cps-skip-case-semantics` |
| Review V5 refit/evaluation automation | `cps-v5-refit-eval` |
| Review ai-native-dev document structure | `ai-native-dev-format-review` |

A preparation yields, for example:

```text
name:          cps-case-routing-analysis
id:            plan-cps-case-routing-analysis-0123456789abcdef
branch:        feature/kanban-cps-case-routing-analysis-0123456789abcdef
worktree_name: kanban-cps-case-routing-analysis-0123456789abcdef
worktree_path: /path/to/repo/.worktrees/kanban-cps-case-routing-analysis-0123456789abcdef
language:      zh-CN
```

The random suffix prevents collisions when preparing the same task again. Approval still
uses the **complete** printed plan ID, not the name alone. The original task title remains
unchanged in `title` and task context. Branch and worktree names are separate stored fields.
The ledger includes `plan_name` and `task_title` for new launches.

Without `--name`, a bounded kebab-case name is derived from the original title. The CLI does
not translate non-ASCII titles: if no ASCII name can be derived, supply an English name.
Explicit invalid names are refused rather than silently rewritten. Names are labels, not
commands, repository selectors, permission to change the Git base, or extra scope.

Legacy `plan-<16-hex>` IDs and their original envelopes, branches and ledger entries remain
supported. Existing approved plans and running worktrees are not migrated or renamed.

### Chinese prompts and reports

New Prompt instructions are in Chinese and explicitly require Chinese Agent conversations,
progress updates, final replies and user-facing statistical reports (headings, tables,
metric explanations and conclusions). Original task titles, technical identifiers, commands,
raw logs, quotations, numerical measurements and task/config JSON are preserved verbatim.
An English formal-document policy in a target repository does not change the user's Chinese
reading report; disclose actual conflicts rather than silently switching to English.
Already-approved prompts are immutable and are not translated retroactively.

### Repository-local worktree creation

New plans include `worktree_backend: git`, the exact `worktree_path` under the approved repo's
`.worktrees/`, and a frozen `base_ref` / `base_commit`. The default base is resolved from
existing local origin/HEAD, main or master; no fetch and no implicit current-feature base.
Preparation checks that `.worktrees/` is ignored, the destination is absent, and symlinks do
not redirect the path. Missing ignore rules are reported, not automatically added to target repos.
New preparation does not use Project settings' `base_branch` to override this default, and
does not edit that setting. Already-approved plans keep their frozen base commits.

### Plan-level read-only materials

For an explicitly requested cross-source investigation:

```bash
python3 .agents/skills/kanban-dispatch/scripts/kanban_dispatch.py prepare --project project-id --task task-id --repo service --source file --mode investigate --name review-evidence --read-source '/absolute/related-repo' --read-source '/absolute/Documents/Project materials' --investigation-brief-file '/absolute/private/review-brief.txt'
```

`--read-source` is repeatable (at most 20 scoped existing absolute local paths, duplicates
removed); root/home, credential/Git-internal paths and symlink redirects are refused. The
brief is UTF-8, at most 16 KiB, read once and frozen in `plan.investigation` and the Prompt;
changing its file later does not change the prepared envelope. Do not put secrets in it.
The entire envelope hash covers these instructions; changed scope requires fresh preparation
and approval. No task/Project bindings are changed and source ownership is not inferred.

Dispatch validates source paths and consistency of the new investigation Prompt before any
reservation or checkout creation. It does not hash every document: this freezes access bounds,
not a corpus snapshot. The Agent must cite inspected versions/dates and disclose inaccessible
or changing evidence. Old approved plans without `investigation` remain unchanged.
The CLI guards are not an Agent sandbox: sources are read-only instructions, never authority
to execute their scripts, read credentials, publish files or launch another Agent. Findings
are returned in Chinese; saving a report needs separate approval.

Because Orca's current `worktree create` has no destination flag, dispatch uses:

```text
git -C <repo-root> -c core.hooksPath=/dev/null worktree add --no-track -b <approved-branch> <approved-path> <approved-commit>
```

It immediately validates the feature branch and absence of upstream, asks Orca `worktree show`
to resolve the exact `<repo-id>::<approved-path>`, verifies repository identity and path, and
launches the Agent through Orca. Setup hooks are not invoked. It does not change Orca's global
workspace directory or silently fall back to it. If recognition or launch is unproven, the
ledger retains the checkout and unknown reservation; inspect rather than retrying or moving it.
Older envelopes without this backend retain their original Orca-create behavior and location.

`analyze` prints JSON for the conversational skill to interpret. Reasons and action kinds
are deterministic inputs, not a claim that the script semantically understands task prose.
Candidates are Today, High/Very high pending work, Blocked pending work, At Risk pending
work, and pending work due within three days. Ordering favors Today, then follow-up dates,
due dates and priority. Allocations are global, including Delivering references; estimates
do not silently consume the remaining bandwidth. Analysis neither reads the ledger nor
creates it. Use `ledger` separately when considering what is already dispatched.

These numeric totals and mechanical readiness fields are reference diagnostics, not a daily
time budget or a business-priority decision. Today expresses current importance or concern;
independent Agent work may run in parallel after explicit approval. Do not recommend deferral
because summed hours exceed capacity or a card lacks a complete agreement. Instead propose
bounded discovery, concrete evidence/output and the minimal needed confirmation. Preserve
implementation gates, repository confirmation and exact-plan approval; incomplete definitions
are not external blockers. See `SKILL.md` for the analysis and presentation policy.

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
