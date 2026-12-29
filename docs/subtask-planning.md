# AI subtask planning

Task details expose an independent **✨ AI plan subtasks** action inside the **Subtasks**
section for top-level tasks in Defining, In progress, Blocked or Delivering. Backlog and
Archived tasks keep the normal rule: subtasks cannot be added there. The action uses the same
optional loopback AI configuration, prompt-config instructions and safety boundaries as task
AI improvement. It never writes board state while checking or planning.

## Two focused screens

1. **Fill the gaps** — when the plan returns `needs_definition`, the dialog shows one headline
   and one numbered tab per unclear definition field (`1 Pain`, `2 Value`, `3 Scope`, `4
   Deliverable`, `5 Criteria`, …), up to all eight definition fields (`Title`, `Description`,
   `Pain`, `Value`, `Scope`, `Deliverable`, `Criteria`, `Who`); the numbered tabs sit in a
   vertical list on the left instead of imposing an arbitrary gap cap. Clicking a tab switches
   the visible page on the right; each page card has a short note, one optional question and a
   textarea already filled with either the current value or a concise AI draft. Each tab row has
   an **OK** checkbox at its right end so acceptance stays next to the tab list. Empty Pain,
   Value or Scope always
   forces this state on the server, even if the model claimed readiness, and any returned
   subtasks are discarded. There is no separate gap list, questions list, field-picker grid or
   side-by-side diff. Accepted tabs get a distinct filled state and a check mark so it is clear
   which answers will be saved; editing an accepted answer cancels that page's OK state. The
   primary button names the accepted count (`Save 2 accepted & plan again` / `Save all N &
   plan again`) and is disabled until at least one page is OK. **Accept all** marks every gap
   page OK. **Save & plan again** applies only the accepted answers to the draft (through the
   guarded draft-apply path) and reruns the check; unaccepted local edits stay in the dialog
   if the field is returned again. When the draft already has values, the user can simply mark
   them OK and rerun.
2. **Review the split** — when the plan returns `ready`, the dialog shows one headline and at
   most six direct subtasks as a compact checklist: checkbox, editable title and a one-line
   outcome. Opening a row's **Details** exposes an editable description, all six key fields
   (Pain, Value, Scope, Deliverable, Criteria, Approach) and the rationale. The user edits,
   selects or removes proposed subtasks and explicitly clicks
   **Create N subtasks**. Nothing is created automatically. The parent draft is saved first, then
   all selected subtasks are created in one transactional API call. Each child inherits the
   parent's saved current stage at creation, stays direct (one level only), and does not change
   the parent's status, progress, dates, Today entries, agreements or milestones. Later moves
   stay independent, as for existing subtasks.

If the task is already atomic, `ready` may contain no subtasks and the dialog says no split is
suggested. Existing direct subtasks are only summarized as a count so titles do not repeat in
the dialog, and duplicates are rejected.

The plan is tied to the task context that produced it. If the task draft changes after
planning, **Create N subtasks** is blocked and the dialog tells the user to regenerate the
plan.

## Hard information budget

The server prompt, response validation and frontend normalization all enforce the same caps:

- `summary`: one short sentence, at most 160 characters.
- `gaps`: one page per unclear definition field (up to all 8), with notes capped at 240 characters and drafts capped at 240 characters.
- `questions`: at most 3 (gap-specific questions live on their gap card).
- `subtasks`: at most 6 rows.
- `rationale`: at most 240 characters, hidden inside **Details** by default.
- AI field suggestions (single-field, whole-task and gap drafts) target 240 characters and are
  hard-capped at 320 (title keeps its 200-character limit); gap drafts are stored in the dialog
  capped at 240 characters to match the gap budget. Prompts require filling every
  `shadow_comment` slot with short concrete clauses and forbid extra explanation, so brevity
  does not drop the required template information.
- Subtasks are requested as title, optional short description and optional rationale only; the
  prompt no longer asks for per-subtask definition checks. Legacy check values are still parsed
  for compatibility and folded under **Details**.
- Warnings stay on one small footer line.

## API and storage boundaries

- `POST /api/ai/subtask-plan` accepts the same trusted/untrusted split as other AI routes:
  schema version, request/task identity, current task text fields and bounded project/related
  summaries. It uses the default AI endpoint, bounded concurrency (up to five concurrent
  user-initiated upstream calls; background alias generation uses its own lane), dedicated
  generation timeout, same-origin loopback checks, and returns metadata only (no board
  snapshot, no files written). Output validation allowlists status, gap fields, subtask checks
  and limits; summary/reasons/questions/rationale are English; suggested content follows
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
