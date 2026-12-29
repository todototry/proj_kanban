# AI subtask planning

Task details expose an independent **✨ AI plan subtasks** action inside the **Subtasks**
section for top-level tasks in Defining, In progress, Blocked or Delivering. Backlog and
Archived tasks keep the normal rule: subtasks cannot be added there. The action uses the same
optional loopback AI configuration, prompt-config instructions and safety boundaries as task
AI improvement. It never writes board state while checking or planning.

## Two stages

1. **Definition check and subtask plan** — the dialog opens and generates immediately from the
   whole current task draft, project title and bounded related-task summaries (including
   existing direct subtasks). The model returns either `needs_definition` or `ready`:
   - `needs_definition` lists unclear definition fields (`Title`, `Notes`, `Pain`, `Value`,
     `Scope`, `Deliverable`, `Criteria`, `Who`) with short notes, optional questions and no
     subtasks. Empty Pain, Value or Scope always forces this state on the server, even if the
     model claimed readiness, and any returned subtasks are discarded.
   - `ready` proposes at most 8 direct subtasks with a title, optional notes, an English
     rationale, and optional checks from Pain, Value, Scope, Deliverable, Criteria and Approach.
     Existing child titles are rejected to avoid duplicates. If the task is already atomic,
     `ready` may contain no subtasks and the dialog explains that no split is suggested.
2. **User review and creation** — the user edits, selects or removes proposed subtasks and
   explicitly clicks **Create selected subtasks**. Nothing is created automatically. The parent
   task draft is saved first, then all selected subtasks are created in one transactional API
   call. Each child inherits the parent's saved current stage at creation, stays direct (one
   level only), and does not change the parent's status, progress, dates, Today entries,
   agreements or milestones. Later moves stay independent, as for existing subtasks.

## Completing an unclear definition

When the plan returns `needs_definition`, the dialog shows definition gaps and **Fields to
complete** checkboxes for the definition fields, pre-selecting the fields the model flagged.
**Improve selected fields** reuses the existing whole-task AI improvement contract and
`/api/ai/task-improve` endpoint for those fields only. Suggestions appear with Current /
Suggested values, per-field checkboxes and editable suggested text; **Apply selected to draft**
writes the checked values through the same guarded draft-apply path as task AI improvement
(including stale-field checks and ordinary autosave). The user then clicks **Check definition
& plan** to run the definition check and subtask plan again with the updated draft.

The plan is tied to the task context that produced it. If the task draft changes after
planning, **Create selected subtasks** is blocked until the plan is regenerated.

## API and storage boundaries

- `POST /api/ai/subtask-plan` accepts the same trusted/untrusted split as other AI routes:
  schema version, request/task identity, current task text fields and bounded project/related
  summaries. It uses the default AI endpoint, one in-flight upstream operation, dedicated
  generation timeout, same-origin loopback checks, and returns metadata only (no board
  snapshot, no files written). Output validation allowlists status, gap fields, subtask
  checks and limits; summary/reasons/questions/rationale are English; suggested content follows
  the task title language. Prompt output is strict JSON only, with no tools and no nested
  subtasks.
- `POST /api/tasks/{parent_id}/subtasks` accepts a non-empty list of subtask drafts (title,
  description, allowlisted stage checks; no status override). It runs under the existing
  `LOCK` transaction, `save_unlocked()` atomic replacement and history/log collection. It
  rejects non-top-level parents, disallowed parent stages and invalid checks before any write,
  and logs ordinary creation events for each child. The parent is never mutated beyond the
  normal "Subtask moved in" relationship log.
- Prompt configuration: the plan uses the private AI endpoint configuration and optional
  global/field instructions from `prompts/task-ai-enrichment.json` for definition fields.
  Locked output contracts, allowlists and safety instructions remain in
  `task_enrichment.py` and cannot be overridden by editable prompt text.

## Out of scope

No automatic creation, no nested subtasks, no status/date/owner/progress suggestions, no
Today or milestone changes, no dependency auto-wiring, no background generation and no agent
execution. As with other AI features, real output quality depends on the configured model.
