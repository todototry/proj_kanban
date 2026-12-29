# Launch agents from Today

Today cards can start a local Orca agent without leaving the board. Board cards outside Today
still show an existing run's history entry, but starting a new run requires moving the task
into Today Focus first. Launching uses the same safety boundaries as the `kanban-dispatch`
skill: a read-only prepared plan is frozen first, the user approves that exact plan, and the
server creates an independent repository-local worktree from the default base before launching
Orca. Task status, Today entries and priority are never changed by a launch.

## Flow

1. On a Today card choose **Launch agent** (also in the task menu when the task is in Today).
   Outside Today, a card with existing runs shows only its run badge; click it to review history.
2. The server reads saved Project settings, the tracked global Agent workflow, task readiness
   and installed Orca agents. Three phases are defined globally:
   - **Investigate** is read-only and remains available for incomplete work; it accepts an
     optional investigation brief and explicit read sources.
   - **Enrich** is read-only analysis that proposes task definition fields and open questions;
     it never edits files, tasks or history.
   - **Implement** requires decided work plus Who, Scope, Deliverable and Criteria, and is
     disabled for Backlog / Blocked / completed tasks.
   - The global workflow maps each board status to a default phase (Backlog → Investigate,
     Defining → Enrich, In progress → Implement, Blocked → Investigate, Delivering/Archived →
     none). Readiness still decides whether a phase can be selected, and the user can choose
     another available phase.
   - Repository selection follows saved settings: explicit choice, task name/alias match,
     project default, then sole repository. Multiple matches need an explicit choice.
3. The dialog freezes a plan and shows its id, phase, target path, branch, base commit, agent
   and full Chinese Prompt. Optional **Additional instructions for this run** are included in
    that Prompt. Investigation brief and Additional instructions update on input/paste
    and after IME composition, not only on blur. Any input change immediately disables
    approval; delayed prepare responses cannot replace the latest draft.
    Investigate has an editable **Prompt body**, **Restore generated body**, and a generated
    comparison. Manual edits are preserved when inputs change. The server separately adds
    visible, locked safety rules, current inputs, authorized sources, task context and final
    result contract. **Exact frozen Prompt sent to Orca** shows the complete approved text.
    Changing an option prepares a new plan; neither preview nor restore starts an Agent.
    **Task fields to investigate** explicitly selects this run's重点 fields (stage-based
    defaults). The Prompt requires per-field findings/summary, evidence, questions and
    proposed/no_change/needs_input status, instead of demanding fabricated replacements.
   If the target repository does not ignore `.worktrees/`, the plan shows a warning with the
   `.gitignore` path to fix; it does not block preparation or launch.
4. **Approve & launch** creates:
   - stable task branch `task/<description>-<taskid>` (or `task/<taskid>` when the
     description is the generic fallback `task`), with `/` creating a real `task/`
     directory and generated names capped at 120 characters. There is no timestamp or
     mode-prefixed split: multiple runs for one task reuse the same branch/worktree so
     Orca's alphabetical branch list keeps the task together;
   - worktree path mirrors the branch under `.worktrees/`:
     `<repo>/.worktrees/task/<description>-<taskid>`. The first run creates the branch and
     worktree from the default base; later runs for the same task reuse the existing
     worktree, or recreate it on the same branch if it was deleted; branch/upstream safety
     checks and Orca repo recognition;
   - `orca agent launch --agent <id> --worktree id:<repoId>::<path> --prompt <prompt>`.

The prepared plan shows **Base** as the configured Project settings base branch plus the commit
pinned when that plan was prepared (e.g. `cps-case-comparison @ cbd789e47daf`). The commit is
resolved locally at preparation time without fetching; approval validates it is still available.
A later prepare resolves the base branch again, while an existing task worktree is reused as-is.
A missing configured base branch fails without falling back to origin/HEAD or main.
5. The card shows run state. Open the run drawer for worktree, branch, agent handle, prompt
   receipt, latest assistant output and history.
6. When an agent is no longer working, start another conversation from a Today card's small
   **+** button, the task menu's **Launch another agent run…**, or the run drawer's
   **New run** button. Outside Today those launch controls stay unavailable; move the task to
   Today Focus first. A working agent still blocks a duplicate run for the same task/family.
7. A card with multiple runs shows the latest/active state plus a run count. The run drawer
   lists **Runs for this task**, letting you switch between every recorded run; each row has its
    own **Orca** jump button, and the selected run keeps the **Open in Orca** footer button.
    Each history row labels the Agent phase/authorized operation, task stage at launch,
    execution state and human review/adopted fields independently. Review badges are read
    from normal task history, including older reviewed rounds, not a second adoption ledger.
8. Finished Investigate runs can show **Result review**: facts/evidence, classified field
   before/after proposals, options/costs, open questions and next steps. The explicit final
   `KANBAN_RESULT_V1` block must identify its frozen plan; intermediate output, failed/working
   runs and arbitrary paragraphs are never adoptable evidence. Evidence references remain
   Agent claims until the human reviews them, not automated acceptance.
   Field assessments and their matching before/after proposals appear together. No-proposal
   runs explain the gap; older fields without assessments are marked “not assessed”, never
   automatically “no change”. **Field review / Agent report / Approved Prompt** are separate
   views so long output does not squeeze out report/Prompt scrolling or the footer.
9. Select confirmed facts, rejected options and fields to adopt; check the review confirmation
   and choose **Confirm review & adopt selected fields**. The server checks each newly selected
   field against its launch-time original and applies the whole selection atomically through
   the normal board transaction/history path. Conflicts leave all values and browser selections
   intact; deselect conflicting fields or prepare a fresh investigation. Previously adopted
   fields retain their provenance and are not undone/re-applied by another review.
   The preview names the destination task and its exact Task details field. With no selected
   new changes the action explicitly says **confirm review only (no task fields changed)**.
   Saved review/field changes link to this run's normal Change history; history source links
   open the existing Agent run. Zero adopted fields is a valid review-only outcome, not task
   acceptance or a hidden successful field write.
10. **Prepare next Implement round** explicitly inherits only the reviewed summary (confirmed
    facts, adopted changes, rejected options and open questions). Enter this round's goal,
    review the new frozen Prompt and approve separately. Today, readiness and decided work
    agreement gates remain required. No task stage, Today, Decide, progress or agreement
    confirmation is automatically changed. Agent done and result reviewed do not mean Task done.
    The drawer explains readiness failures and disables the Implement preparation button
    when unavailable. Preparing a continuation freezes a new goal/plan; a separate approval
    starts a new conversation on the task worktree and records the previous reviewed run.

Legacy/unstructured runs remain readable with an explicit suggestion to request a new
Investigate run using the final-result contract. No automatic conversion of old prose or
hidden attempt to use an intermediate message as a final result is performed.

## Server API

All dispatch endpoints are local-only. Browser requests with a different `Origin` are
rejected; task data is never returned or modified by these endpoints.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/tasks/{task_id}/dispatch/options` | Readiness, repository candidates, agents, preferences, existing active runs |
| POST | `/api/tasks/{task_id}/dispatch/prepare` | Freeze a plan in `.kanban-dispatch/plans/`; no worktree or launch |
| POST | `/api/dispatch/plans/{plan_id}/approve` | Approve exact plan with preview prompt/input hashes: create/reuse worktree, launch agent, write ledger |
| GET | `/api/dispatch/runs?project_id=&task_id=` | Ledger runs merged with Orca live state |
| GET | `/api/dispatch/runs/{run_id}` | Run detail, agent conversation entries and locally snapshotted final output |
| POST | `/api/dispatch/runs/{run_id}/review` | Explicit human selection/confirmation; field-original conflict guard, atomic adoption and source history |
| POST | `/api/dispatch/runs/{run_id}/activate` | Reveal the run in Orca; tries session-resolved worktree first, then the stored worktree/terminal handle |
| GET | `/api/agent-workflow` | Read tracked status mapping, phase metadata and markdown prompt templates |
| PUT | `/api/agent-workflow` | Validate and write tracked workflow config and markdown templates |

The run drawer's **Open in Orca** button calls `activate`. Terminal runs use
`orca terminal switch --terminal <handle>` first; chat runs use
`orca worktree activate --worktree id:<repoId>::<path>`. Modern Orca CLI has no separate
command to select one chat tab by session id, so a chat run opens its worktree workspace.

## Agent workflow prompts and phases

Global Agent workflow configuration is git-tracked, not stored in personal `data.json`:

- `config/agent-workflow.json`: status → default phase mapping and phase metadata.
- `config/prompts/agent/policy.md`: role, language and reporting guidance.
- `config/prompts/agent/investigate.md`, `enrich.md`, `implement.md`: phase prompts.

**Settings → Agent workflow…** edits these files through the board API; saving writes the
files and leaves a visible git diff to review and commit. The fixed safety boundary (worktree
scope, no push/merge/deploy, no credentials or board mutation, bounded read sources) is
server-enforced and appended separately, so editing templates cannot remove it. Prepared plans
record a workflow hash and the frozen Prompt; changing the tracked workflow invalidates old
plans and requires a fresh prepare/approve. The board and skill CLI share the same prompt
module and config. New UI and skill CLI plans also share `orca_dispatch.prepare_plan` /
`dispatch_plan`: task-stable branch/worktree, configured base, status default phase and Today
gates. Historical frozen CLI plans retain their original dispatch path; no existing run,
branch or worktree is renamed or moved.

`.kanban-dispatch/` stays ignored and separate from `data.json` / `history.json`:

- `plans/<plan_id>.json`: frozen plan hash, task context and Prompt
- `ledger.json` + `ledger.lock`: runs, receipts, agent handle/kind, worktree/branch, snapshots
- `results/<run_id>.json`: collected agent conversation/output snapshot

Frozen plans/run receipts record custom body, full Prompt and input/prompt hashes. A task's
bounded latest `agent_review` is the authoritative current handover summary, saved atomically
with adopted values; all review/source and field evidence history follows the portable history
store. These personal results are never written to tracked docs or test fixtures. Review data
is not duplicated into the dispatch ledger as a second, non-atomic board write.

Limits: no AI console, supervision, automatic acceptance/archive, merge/push/deploy, prompt
A/B platform or automatic next-round launch. The software checks read-only instructions and
contracts but is not an operating-system sandbox. Live Orca/model execution requires separate
environment validation; tests use fake runners and temporary boards.

See `docs/agent-run-state-machine.md` for the full implemented Task / Agent / human-review
state axes, default phase policy, continuation gates and history navigation relationships.

A run records the Orca session handle (`orca_session_id:...` / structured session ID for
chat; terminal handle for CLI agents), worktree id/path and branch independently. The board
queries `orca agent list` / `orca agent read --json` by session handle, and snapshots the
latest output when the run is opened or when a finished run is listed. If the worktree was
removed, **Open in Orca** resolves the current worktree from `agent show` first, then tries
the stored terminal/worktree, and finally reports the saved output/session handle instead of
losing history. Unknown launch outcomes stay reserved, block duplicate family dispatches and
are never retried automatically.
