# Launch agents from Today

Today cards can start a local Orca agent without leaving the board. Board cards outside
Today still show an existing run's history entry, but starting a new run requires moving the
task into Today Focus first. Launching uses the same safety boundaries as the
`kanban-dispatch` skill: a read-only prepared plan is frozen first, the user approves that
exact plan, and the server creates or reuses an independent repository-local worktree before
launching Orca. Task status, Today entries, priority and progress are never changed by a launch.

## Flow

1. On a Today card choose **Launch agent** (also in the task menu when the task is in Today).
   Outside Today, a card with existing runs shows only its run badge; click it to review history.
2. The server reads saved Project settings, the global template library and installed Orca
   agents. The task snapshot (`Title`, `Project`, `Status`, `Priority`, description, Attention
   note and non-empty check fields) is rendered automatically into one complete Prompt.
   A global **template** may be selected as a starting point using template tabs (not a
   dropdown). Selecting one renders **Request / Task / Output** as ordinary editable text with
   Request first; the task snapshot labels `Task description` explicitly. The template is not
   a mode, is never a gate, and later template edits only affect future launches. The launch
   dialog and Settings template manager share four flow tabs in workflow order:
   **Launch agent → Run detail → Result review → Templates**. Each tab has its own content:
   Launch is the editable Prompt; Run detail contains metadata, runs list, changes, collapsed
   Prompt sent and Agent report/execution log; Result review contains only the structured
   result and adopt/not-adopt decisions; Templates edits the shared library and footer.
   Repository selection follows saved settings: explicit choice,
   task name/alias match, project default, then sole repository.
3. The **Complete prompt** textarea is the single complete text that gets sent, including
   the prompt footer at its end. The footer's global default lives in
   `config/agent-prompts.json` (`footer`) and can be edited in the Templates tab as the
   default for future launches. The full editable Complete prompt is the single source of
   truth for each launch; editing its footer directly changes only that launch, and changing
   the global default syncs into an open generated prompt. The server freezes and sends the
   exact edited text without appending hidden extra footer text.
   Any input change immediately disables approval; delayed prepare responses cannot replace
   the latest draft. **Exact frozen Prompt sent to Orca** shows the exact approved text.
   Task status, agreement completeness and readiness never block launching; incomplete task
   information is only a non-blocking hint. Today, repository/worktree/base-commit and Orca
   checks still apply. If the target repository does not ignore `.worktrees/`, the plan shows
   a warning with the `.gitignore` path to fix; it does not block preparation or launch.
4. **Launch agent** approves the exact frozen plan and creates/reuses:
   - stable task branch: the saved task alias for a top-level task, `task/<alias-slug>-<short-taskid>`
     for a subtask (deterministically distinct for parallel work), or `task/<description>-<taskid>`
     without an alias, mirrored under `<repo>/.worktrees/task/...`; multiple runs reuse the same
     task branch/worktree and existing runs keep their branch even after an alias or parent edit;
   - the prepared base branch/commit pinned locally at preparation time; missing configured
     branches fail without falling back or fetching;
   - `orca agent launch --agent <id> --worktree id:<repoId>::<path> --prompt <prompt>`.
5. The card shows run state. **Run detail** shows task, agent/model, template, status/times,
   worktree, branch, base commit, changed files and commits, the collapsed Prompt sent, and
   the Agent report/execution log. **Result review** is a separate tab containing only the
   parsed result and adopt/not-adopt controls. **Open in Orca** / **Refresh** remain available.
6. **Settings → Agent templates…** and the launch dialog's **Manage templates…** open the same
   shared management dialog. The library is one Git-tracked flat file
   `config/agent-prompts.json` with `id`, `label`, `hint`, `target_field` and `prompt` for
   each template, plus the shared result schema `kanban.result.v1`. Target fields are
   validated server-side against existing task text fields (`description`, `attention_note`
   and the supported check fields). The shared dialog also edits the default Prompt footer
   for future launches. Project settings' Agent preference and the launch dialog both use the
   same installed-agent dropdown from `GET /api/orca/agents`. Initial templates cover Start
   development → description, Investigate task → description,
   Clarify scope → scope, Assess risk → risk, Find next step → next and Verify delivery → verify.
   Saving writes the tracked file and leaves a visible git diff to review and commit.

## Result contract and adoption

Agents are asked to end their final reply with one JSON code block:

```json
{
  "schema": "kanban.result.v1",
  "target_field": "description",
  "summary": "One-line conclusion",
  "content": "Complete text suggested for the target field",
  "evidence": ["path:line", "commit"],
  "open_questions": ["Question to confirm"]
}
```

The final returned `target_field` wins if the Prompt was edited, but it must pass the same
field whitelist. Parse failure or a missing block keeps the final reply as an ordinary
report, marks it not adoptable, never guesses content and offers no adoption button.
Legacy runs (including old `KANBAN_RESULT_V1` or phase-based records) stay readable without
automatic conversion.

A parsed result shows status, template, proposed field, compact Run/Task/Template/Contract
binding, summary, before/after content, evidence and open questions. The user explicitly chooses **Adopt to `<field>`** or
**Not adopt**:

- **Not adopt** marks the run record only; the task is unchanged.
- **Adopt** writes only `content` to `target_field` atomically through the normal board
  transaction, agreement/scope tracking and history path. For `description`, it prepends a
  dated record with the Agent run ID to the top of the existing description (newest first);
  description has no fixed input length cap. If the target field changed since launch, the
  request returns a conflict without overwriting anything.
- Adopted field changes record before/after, run ID, template and time in task history.
  History has a dedicated **Agent run** column; its clickable run ID opens that run detail.
- Runs that are not adopted, fail to parse or predate this design remain viewable.

## AI Inbox prepared plans

The separate [AI Inbox](ai-inbox.md) may prepare a frozen plan for a task already in Today (manually or through explicit opt-in auto-prepare). It uses the same `prepare_plan`/`dispatch_plan` path and ledger; launching still requires explicit approval of the exact plan hashes. Preparing never creates a worktree, launches an Agent or changes task state.

## Server API

All dispatch endpoints are local-only. Browser requests with a different `Origin` are
rejected; dispatch reads and writes task field changes only through explicit adoption.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/tasks/{task_id}/dispatch/options` | Task snapshot, templates, configured footer, repository candidates, agents, preferences, active runs and hints |
| POST | `/api/tasks/{task_id}/dispatch/prepare` | Freeze a plan with the exact edited Complete Prompt (footer included) in `.kanban-dispatch/plans/`; no worktree or launch |
| GET | `/api/orca/agents` | Installed local Orca agents for the shared project-settings/launch dropdown; read-only |
| POST | `/api/dispatch/plans/{plan_id}/approve` | Approve exact plan with preview hashes: create/reuse worktree, launch agent, write ledger |
| GET | `/api/dispatch/runs?project_id=&task_id=` | Ledger runs merged with Orca live state and adoption status |
| GET | `/api/dispatch/runs/{run_id}` | Run detail, metadata, changes/commits, conversation log, parsed result and decision |
| POST | `/api/dispatch/runs/{run_id}/adopt` | Explicit result adoption with result hash and launch-original conflict guard |
| POST | `/api/dispatch/runs/{run_id}/dismiss` | Keep the run record as not adopted without changing the task (alias: `/not-adopt`) |
| POST | `/api/dispatch/runs/{run_id}/activate` | Reveal the run in Orca |
| GET | `/api/agent-templates` | Read the shared template library and field whitelist (alias: `/api/agent-prompts`) |
| PUT | `/api/agent-templates` | Replace/validate the whole flat template library atomically |
| POST / PUT / DELETE | `/api/agent-templates[/{id}]` | Create, update or delete one template |

`.kanban-dispatch/` stays ignored and separate from `data.json` / `history.json`:

- `plans/<plan_id>.json`: frozen plan hash, task context, template id/label and edited Prompt
- `ledger.sqlite3` + `ledger.lock`: runs, receipts, agent handle/kind, worktree/branch, adoption decisions, snapshots
- `results/<run_id>.json`: collected agent conversation/output snapshot

Limits: no AI console, supervision, automatic acceptance/archive, merge/push/deploy, prompt
A/B platform or automatic next-round launch. The software validates instructions and frozen
contracts but is not an operating-system sandbox. Live Orca/model execution requires separate
environment validation; tests use fake runners and temporary boards.

A run records the Orca session handle, worktree id/path, branch and base commit independently.
The board queries `orca agent list` / `orca agent read --json` by session handle, and snapshots
the latest output when the run is opened or when a finished run is listed. If the worktree was
removed, **Open in Orca** resolves the current worktree from `agent show` first, then tries
the stored terminal/worktree, and finally reports saved output instead of losing history.
Unknown launch outcomes stay reserved, block duplicate family dispatches and are never retried
automatically.
