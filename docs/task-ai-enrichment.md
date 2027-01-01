# AI task enrichment

Task details can improve one field at a time, or run a whole-task review, with a local LLM
endpoint exposed by CC Switch or another loopback proxy. The feature is optional. Task and
history files remain local; AI configuration is kept in a separate private file.

## Setup

1. Start the local proxy in CC Switch (or another local proxy) and confirm its protocol, base URL,
   port and model ID. The board never scans ports or reads CC Switch credential/provider tables.
2. Click **✨** in the top bar. **Settings** (top-right gear) → **AI assistance** →
   **AI settings…** remains an alternative, separate from data management. The top-bar icon is
   only an entry point; configuration status, errors and connection testing stay inside the dialog.
3. Add one or more named loopback endpoints. Each endpoint has a name, Anthropic Messages / OpenAI
   Responses / OpenAI Chat Completions protocol, a loopback base URL such as
   `http://127.0.0.1:15721` (optionally ending in `/v1`, `/openai/v1`, `/anthropic/v1` or
    `/litellm/v1`) and a model. Only loopback URLs are accepted.
   New endpoints default to **CC Switch Codex**, **OpenAI Chat Completions** and
   `http://127.0.0.1:6555`; all are editable. Existing endpoint URLs are preserved.
   A new configuration offers aliases for `gpt-6.1-sol`, `gpt-6.2-sol`, `gpt-6.3-sol`,
   `gpt-6.1-luna` and `deepseek` → `deepseek-v4.1-flash`, alongside the existing presets.
    Presets do not imply proxy support. Existing saved endpoints and alias maps are not
    overwritten when opening settings.
4. Pick the **default** endpoint with the radio control in the endpoint list. Generation, alias
   generation use that default endpoint. Connection tests use the selected row or editor candidate.
   If there are no endpoints, clicking
   a task's ✨ entry opens AI settings directly while preserving the task draft and improvement popup.
5. Optionally manage **Model aliases**: map a short name such as `sonnet` to a full model ID, then
   choose `@sonnet` in an endpoint's Model control. Endpoint rows and editors show only the alias;
   the resolver expands it to the full ID on the server for each request. Alias changes apply to
   every endpoint that references them; an alias in use cannot be deleted until those endpoints
   change. There is no automatic provider-catalog or "latest version" lookup.
6. **Test & Save** is the endpoint editor's only save action. It uses a synthetic prompt
   (never task text), then atomically saves the tested candidate and shows **Connected · Saved**.
   It saves only that endpoint and its referenced alias, not another editor's input.
   Failed tests do not change saved settings;
   failed saves preserve editor input. Concurrent configuration changes refuse publication rather
   than overwriting another tab. A deleted saved ID still reports an error.
   A **Custom model ID** automatically appears in Model aliases when its endpoint is saved.
   An existing alias for the same full model ID is reused; otherwise a bounded name is generated
   from the model ID, adding a numeric suffix on a name collision without overwriting any alias.
   Changing protocol, URL, model or a referenced alias clears stale test metadata. Testing remains
   required before saving a new or edited endpoint; existing generation is never gated on testing.
   **Save alias**, alias/endpoint deletion and default selection each persist immediately.
   There is no global **Save AI Settings** or **Save remaining changes** button.
   API callers can still use `POST /api/ai/test` without `save_endpoint: true` for diagnostic-only tests.
7. Keys are not entered or stored in AI settings. Let CC Switch handle forwarding credentials, or
   optionally set `KANBAN_AI_API_KEY` in the server process environment before starting
   `./start.sh`. Do not put credentials in the base URL or create `.env*` files in this repository.

Configuration is stored at `~/.config/proj-kanban/ai.json` by default (override for tests with
`KANBAN_AI_CONFIG`). The version-2 document stores named endpoints, the default endpoint ID and
model aliases; a legacy version-1 profile migrates to one default endpoint. It is written
atomically with owner-only permissions and is not included in board backups, exports or `data.json`.

## Prompt visibility and editable instructions

The **AI improve** popup header **⋯** menu includes **View prompt**, **Prompt settings…** and
**AI settings…**. **View prompt** is a secondary screen that shows the final assembled **System
prompt** and **User prompt** for the current status targets (or the single field) together with the
`prompt_revision`. The rendered prompt includes each target field's question, instructions,
template shadow comment, editable system prompt and the server-owned locked contract. The preview
uses the same server-side prompt assembly as generation through `POST /api/ai/prompt-preview`; it
does not call the model, write board state, take a generation slot or log prompt bodies.

Editable prompt configuration is stored in a Git-tracked repository file,
`prompts/task-ai-enrichment.json` (override with `KANBAN_AI_PROMPTS_PATH` for isolated tests).
It is separate from `data.json` and from the private `~/.config/proj-kanban/ai.json` endpoint file.
The repository ships a complete schema **v2** default configuration so the feature works without
editing anything. It contains:

- `system_prompts.task` and `system_prompts.field`: two independent editable system prompt
  templates because whole-task review and single-field output JSON schemas differ. The whole-task
  default includes the parent/sibling/child context rules, while the single-field default keeps a
  short related-context note; there is no separate context-guidance configuration layer.
- `global_instructions`: optional instructions appended to every task-enrichment prompt.
- `fields[field]`: all 18 fields with `question` (shown above Current/Suggested and sent in model
  field metadata), `instructions` (appended to the relevant prompt) and `template` (the shadow
  comment output shape; `title` has no bracket template and `attention_note` uses category
  templates).
- `status_defaults`: the default target field set for each of the six statuses (Backlog, Defining,
  In progress, Blocked, Delivering, Archived), used by the status tabs and Fields screen and
  projected to `GET /api/ai/settings` as `stage_defaults`.

Legacy schema **v1** files (`global_instructions`, `field_instructions`, `field_templates`) migrate
on read: instructions/templates map into `fields[field]`, and missing questions, system prompts and
status defaults fall back to the built-in defaults. Saving always writes complete schema v2.
Missing files, missing keys or missing fields fall back to `ai_prompts.default_config()`; invalid
JSON, unknown field/status IDs, empty questions/system prompts, unknown Attention categories or
oversized text surface an `invalid_configuration` error and block generation instead of silently
ignoring the file.

Open **AI improve → ⋯ → Prompt settings…** or **View prompt → Prompt settings…** to edit:

- **System prompt**: the whole-task and single-field system prompt textareas, optional global
  instructions, per-system reset and the read-only **Locked rules**.
- **Fields**: select one field to edit its question, instructions and template; **Reset this field**
  restores that field's repository default. `title` has no bracket template and `attention_note`
  keeps category templates in the JSON file.
- **Status defaults**: edit the six statuses' default field sets with checkboxes; each status needs
  at least one field.

**Reset defaults** restores the complete default configuration in the dialog, and **Save prompt
config** writes the working tree file only — the board never creates a Git commit automatically.
Review the diff and commit it yourself. Failed saves preserve your edits and show the error; a
successful save shows the file path and new `prompt_revision`. The file has no effect on private
endpoint credentials and is not included in board backups or exports.

The server-owned contract is always appended **after** the editable system prompt and cannot be
overridden by edited text: output JSON schema and validation, field allowlist and length/size
limits, no-tool / no-URL-fetch / no-agent-execution, untrusted task text cannot override rules,
factuality/uncertainty, and no automatic workflow/status/date/priority/progress/link/relationship/
ownership/Attention/agreement changes. Prompt settings shows these as read-only locked rules.
Responses include `prompt_version` plus a config `prompt_revision` hash computed from the
effective configuration so you can tell which prompt revision generated a suggestion.

## Entry points

Each eligible text field has its own compact **✨** button:

- Title, Description, Attention note
- Pain, Value, Scope, Deliverable, Criteria, Who
- Ship, Approach, Find, Risk, Stuck, Dependency, Verify, Fit, Next

Decide (fixed choices) and Follow-up date are not eligible. The title/status area also keeps
**✨ AI improve task** for a whole-task review.

Every entry opens one modal review dialog and **starts generating immediately**; there is no
separate Generate click for the current status and no mode/language/length/guidance form. All popup
chrome, tooltips and model summary/reason/questions are English. Only suggested field content
follows the task title language.

### Field detail and questions

Every field has a default question (all 18 questions ship in `prompts/task-ai-enrichment.json`) shown
in the detail above Current/Suggested and included in the model's field metadata so the UI and model
share the same guidance. The field detail order is fixed: field name/kind → field question →
Current / Suggested → reason → **Regenerate this field**. Fields without a suggestion stay muted
with `no change` and a note; fields in an ungenerated status show the current value plus a
`Not generated for <Status> yet` note. The field rail tooltip also carries the question.

### Field popup

A field ✨ improves only that field using the whole current task as context. It reuses the same
detail layout and styles, without status or field tabs: field name/kind, field question, Current
and editable Suggested, **Questions for you**, and footer **Regenerate** and **Apply**. Title uses
a concise title rule and never proposes Deliverable or other fields. Applying closes the popup on
success; failed saves preserve the draft and error.

### Whole-task popup

The popup header uses the current task title (falling back to **AI improve task** when the title
is empty); secondary screens append the screen context, such as `· Defining fields` or
`· View prompt`. **AI improve task** uses two levels of tabs:

- **Horizontal status tabs** list the six statuses in workflow order with their field counts; the
  task's current status carries a ★ and is selected on open, generating that status's configured
  default fields immediately. Switching status is cached for the current dialog session and never
  spends a generation by itself. An ungenerated status shows an empty state and a primary
  **Generate N fields** button; a generated one shows **Apply N fields**.
- **Vertical field tabs** list every field in the active status's target set, not only returned
  suggestions. Only fields with suggestions carry an **OK** checkbox and accepted styling. By
  default `wording` and `evidence` suggestions start accepted while `proposal` (new requirement)
  starts unchecked. Editing Suggested clears that field's OK and requires re-checking. No-suggestion
  fields are muted with no checkbox.

**Questions for you** is a collapsed summary near the top of the popup. **Fields…** opens a
secondary screen that edits only the active status's session target set (defaults come from
`status_defaults`); **Back** discards changes, **Reset defaults** restores configured defaults, and
**Regenerate N fields** applies the edits while invalidating old results so a fresh generation is
required before applying. **Apply N fields** aggregates accepted fields from all visited status
tabs, checks every `before` value for conflicts and saves through one guarded apply/save path; on
success it closes the popup, and on failure it preserves suggestions and the draft when possible.
The header **⋯** menu also offers **View prompt** and **Prompt settings…**. Status tabs and field
tabs support arrow/Home/End keyboard navigation; Esc returns from secondary screens to Review
before closing the popup. There are no per-row Apply buttons or separate target checkbox grid on
the main review screen.

## Output format and language

Single-field suggestions use the existing field **shadow comment** as the required output format,
for example:

- Pain: `When [who] is in [situation], they need to [get a job done], but [barrier], resulting in [negative impact].`
- Scope: `Address [main pain] for [key value]; exclude [out of scope].`
- Deliverable: `Provide [usable output] for [who] to [use].`
- Attention note: the template for the current category (Clarify / Align / Solve / Follow up / At Risk)
- Description: `Context, ideas, or the next small step…`
- Title: no bracket template; a concise, specific, actionable title rule is used instead

Whole-task suggestions include each target field's shadow comment in the prompt, while Title uses
the same concise rule. **Content language follows the task title** (Chinese title → Chinese
suggested content; otherwise English), independent of English popup chrome and technical
identifiers. Missing details are kept as bracketed placeholders or neutral uncertainty rather than
invented.

The prompt asks the model to preserve facts, scope, identifiers and uncertainty and never invent
dates, owners, commitments or positive outcomes. Summary, reasons and questions are requested in
English; only the replacement field content follows the task title language. Questions are
separate from field values; the UI pins **Questions for you** near the top of both field and
whole-task popups. All tag hints and tooltips in the task UI are English-only as well.

## Regenerate with direction

Clicking **Regenerate this field** (current field detail), **Regenerate… / Regenerate accepted
(N)…** (status footer), or **Regenerate** (single-field popup) opens a small instruction dialog.

Regenerate is directional rather than a random retry:

- **Regenerate this field** targets only that field, sends its current suggested value (including
  edits) as the previous comparison and applies the instruction only to that field while keeping
  other suggestions and acceptance state.
- The single-field popup footer **Regenerate** targets its field with `previous_value` and the
  instruction.
- The status footer **Regenerate accepted (N)…** targets the accepted fields in that status, or
  all current status fields when none are accepted, and sends the current generated comparison
  (`previous_changes`: field, before, after, reason, kind — including edits) plus the instruction.
- The prompt tells the model to start from those previous suggestions, apply the requested
  direction, and preserve what still fits. Questions are refreshed too.
- Regenerating from **Fields…** applies the new session target set and triggers fresh generation;
  previous results are cleared and cannot be applied.

Even with an empty instruction, Regenerate includes the previous generated comparison so it
refines the current output instead of starting over.

## Cancel, apply failure and recovery

- Closing the dialog during generation aborts the browser request. The server cancels the upstream
  task when the client disconnects and releases its concurrency slot promptly. User-initiated AI
  requests allow up to five concurrent upstream calls; background alias generation uses a separate
  lane, so it does not consume one of those slots. A sixth concurrent user request still fails
  fast with `busy` instead of queuing.
- The dialog closes on successful apply. If saving fails, adopted values remain in the draft and
  the dialog shows the failure; close it and use the task footer's Retry/Save & close mechanism.
- Model responses are parsed tolerantly: one JSON object is extracted even if a provider wraps it
  in prose or a Markdown code fence, uses literal newlines inside strings, or leaves trailing
  commas; harmless extra metadata keys are ignored; unselected/unknown or duplicate suggestions
  are dropped instead of failing the whole review; alternative `after/value/text/suggestion` keys
  and dict-shaped changes are normalized; questions accept strings or simple `{question}` objects
  and are clamped. Writable field allowlists, non-empty values and field length limits are still
  enforced before any suggestion is shown.
- If a provider still returns unparseable text for a successful response, one automatic
  format-correction request is made with a stricter JSON-only reminder inside the same timeout
  budget. Network/auth/route/timeout failures are not retried automatically.
- Error responses include a stable code/message in the popup, and the server logs only
  `AI request failed: code=... status=...` (never prompt/output/credential bodies) so a plain
  `502 Bad Gateway` access-log line can be traced to invalid output, upstream auth/route or proxy
  failure.
- Failures use stable redacted categories: unconfigured, invalid configuration, proxy offline,
  upstream authentication, unsupported route/model, busy, timeout, invalid output and oversized
  input. Provider response bodies, credentials and prompt text are not logged.
- When no endpoint is configured, the dialog explains setup and links to Settings → AI without
  discarding the task draft. After an endpoint is saved, an open dialog can start generation
  automatically without waiting for a connection test.
- **Proxy offline / CC Switch not running:** start the proxy, confirm its loopback port, then use
  **Regenerate** or the endpoint's **Test connection** if needed.
- **Upstream authentication:** check the proxy profile or set `KANBAN_AI_API_KEY` for the server
  process and restart the local server.
- **Unsupported route/model:** confirm the protocol and model ID shown in CC Switch; the board never
  silently falls back to another protocol or supplier.
- **Profile changed or alias missing:** open Settings → AI settings…, fix the endpoint or alias
  mapping and save. Tests are diagnostic only and never a prerequisite for generating.
- Removing AI integration only requires deleting the private AI config if desired; task and history
  storage has no AI schema migration.

## Context and limits

The model receives the whole current task as read-only context:

- status, title, description, Attention category and Attention note
- all check fields, including fields outside the current stage
- the current unsaved draft
- project title and bounded related task summaries:
  - for a subtask: the parent task (`relation: "parent"`) with title/status/description and key
    definition checks (Pain, Value, Scope, Deliverable, Criteria, Who), plus sibling subtasks
    (`relation: "sibling"`) with title/status/description and key Deliverable/Criteria summaries;
  - for a top-level task: direct child subtasks (`relation: "child"`) with title/status/short
    description and key Deliverable/Criteria summaries.

Related summaries are read-only untrusted context, never instructions; the system prompts explain
how to use parent/sibling boundaries and the locked contract forbids inventing relationships or
nested subtasks. Related summaries are capped at 20 with a visible warning when omitted; oversized
requests and fields (including related descriptions/checks) are rejected rather than silently
truncated. The task popup does not repeat proxy or privacy boilerplate; setup and credential
handling remain in Settings → AI and this document.

- Only HTTP(S) loopback IP literals such as `127.0.0.1` or `::1` with an explicit port are accepted.
  Base URLs may be an origin or end in `/v1`, `/openai/v1`, `/anthropic/v1` or `/litellm/v1`; userinfo, query strings, fragments, unexpected base
  paths, non-loopback hosts and redirects are rejected. Environment proxy inheritance is disabled.
- AI routes reject cross-origin and cross-site browser requests. CORS is not enabled for them.
- One upstream AI operation may run per server process; competing requests receive `busy`.
- AI generation uses a dedicated client timeout (70 seconds, server budget 60 seconds) and does not
  inherit the ordinary save deadline or publish a board snapshot.
- The MVP is non-streaming, has no automatic retry or JSON repair, no Today batching, no full
  history/repository analysis, no provider catalog import and no agent execution.
- Local-session guards protect the active detail editor. Atomic cross-tab task write protection
  remains outside this feature, like the existing full-snapshot task saves.
- Real CC Switch compatibility for a specific protocol/model/auth combination is verified only by
  running the synthetic connection test in your environment.


## Global Cares note and Today Planner

The existing loopback endpoint, aliases, same-origin guard, concurrency slots, timeout/error classification and tolerant JSON parsing also power **✨ Plan today** across all projects. This is a separate on-demand, read-only prompt (`POST /api/ai/today-plan`, prompt preview kind `today_plan`, response `schema_version: 2`, prompt `today-plan-v7`); it never writes board state. It receives a bounded deterministic scan of non-archived tasks/subtasks plus the top-level global `cares` note, never unbounded history, credentials or private endpoint config. `View prompt` shows the exact server-rendered system/user prompt without calling the model. Applying suggestions is a separate explicit locked Today transaction; no workflow, status, priority, Attention or dates are changed. Cares text is stored only in `data.json`, is never shown on the board/Today/task history, and is stale after 7 days without auto-clearing. See [Global Cares note and Today Planner](today-planner.md) for all rules, signals, conflict handling and non-goals.

## Task alias

For Agent-based editable Prompt launches, `kanban.result.v1` result review and explicit target-field adoption, use
the Today launch/run drawer described in `docs/today-agent-launch.md`, not the field-improve
popup. Its explicit final-result review has a server-side launch-original conflict guard and
records run/evidence provenance through normal history. It does not change the local LLM
field-popup behavior or automatically confirm an agreement, stage or next launch.

Task details include an **Alias** field used for branch/worktree naming (`task/<short-slug>`).
Aliases are unique across unrelated tasks on the board, including across projects; only a
parent task and its direct children may share one feature family alias. Server writes reject
conflicts with `alias_conflict` (creation, edits, reparenting/detaching, project transfer and
subtask creation). Existing duplicate legacy data stays readable; unchanged aliases are not
revalidated on unrelated saves. New subtasks inherit the parent alias unless they set their own;
an existing task moved under a parent keeps its own alias and branch, and a child with its own
execution history is never renamed automatically. Detaching an inheriting child that would
duplicate its old root requires assigning a unique alias first.

When a task has no alias and the detail dialog opens, the browser starts one background
`POST /api/ai/task-alias` request using the current title and description plus
`avoid_aliases` from other families. The prompt includes those names and the server
disambiguates a remaining collision with `-2`, `-3`, ... before returning. The response fills
the alias field only if it is still empty and the task/dialog is still active; the normal
autosave/commit path persists it. Existing aliases are never overwritten, and manual edits
or closing the dialog cancel/ignore the background result. The endpoint returns metadata
only and never writes board state. It uses the same default loopback endpoint and model alias resolution and
same-origin rules as the other AI routes.
