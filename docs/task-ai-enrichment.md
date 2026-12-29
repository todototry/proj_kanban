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

The **AI improve** popup includes a collapsed **View prompt** section. Expanding it shows the exact
rendered **System prompt** and **User prompt** that the current request sends. Technical metadata
(version/revision, endpoint/model/URL and config path) stays out of this panel. The preview uses the same server-side
prompt assembly as generation through `POST /api/ai/prompt-preview`; it does not call the model,
write board state, take a generation slot or log prompt bodies. Keeping the preview collapsed avoids
loading it until you ask to inspect it.

Editable prompt guidance is stored in a Git-tracked repository file,
`prompts/task-ai-enrichment.json` (override with `KANBAN_AI_PROMPTS_PATH` for isolated tests).
It is separate from `data.json` and from the private `~/.config/proj-kanban/ai.json` endpoint file.
Open **Settings → AI settings… → Prompt settings…** (or **Prompt settings…** inside View prompt) to
edit:

- `global_instructions`: appended to every task-enrichment system prompt.
- `field_instructions`: per-field instructions keyed by field ID, such as `description`.
- `field_templates`: optional shadow-comment template overrides keyed by field ID. `title` has no
  bracket template; `attention_note` may use a string or a category map in the file.

Saving updates the working tree file only; the board never creates a Git commit automatically.
Review the diff and commit it yourself. The file has no effect on private endpoint credentials and
is not included in board backups or exports.

The base JSON schema, field allowlist, length limits, factuality rules, no-tool rule and
no-workflow-change rules remain code-owned and are shown as locked rules in Prompt settings.
Editable instructions are appended as trusted project guidance that cannot override those locked
rules. Missing prompt config falls back to empty defaults; invalid JSON, unknown field IDs or
oversized text surface an `invalid_configuration` error and block generation instead of silently
ignoring the file. Responses include `prompt_version` plus a config `prompt_revision` hash so you
can tell which prompt revision generated a suggestion.

## Entry points

Each eligible text field has its own compact **✨** button:

- Title, Description, Attention note
- Pain, Value, Scope, Deliverable, Criteria, Who
- Ship, Approach, Find, Risk, Stuck, Dependency, Verify, Fit, Next

Decide (fixed choices) and Follow-up date are not eligible. The title/status area also keeps
**✨ AI improve task** for a whole-task review.

Every entry opens one small modal review dialog and **starts generating immediately**; there is no
separate Generate click and no mode/language/length/guidance form. All popup chrome, tooltips and
model summary/reason/questions are English. Only suggested field content follows the task title
language.

### Field popup

A field ✨ improves only that field using the whole current task as context. It shows one
**Current** value and one editable **Suggested** value, **Apply**, **Regenerate**, **Close**, and
optional **Questions for you**. Title uses a concise title rule and never proposes Deliverable or
other fields.

### Whole-task popup

**AI improve task** shows **Fields to improve** checkboxes for every eligible field. The most
important fields for the current stage plus **Verify** are checked by default and are generated
automatically on open; users can toggle fields and use **Regenerate selected** to use a different
set. **Questions for you** appears at the top of the popup. The popup is wide with compact
spacing and no verbose header explanation; suggestions use equal-height side-by-side Current /
Suggested columns (they stack only on narrow screens). There are no selection checkboxes on result
rows: each suggestion has its own **Apply** and **Regenerate** buttons next to Suggested. Apply writes that field into the draft immediately and keeps the popup open so other
fields can be applied too. Regenerate opens a small prompt dialog for an optional optimization
instruction and updates only that field.

Applying a suggestion writes only that field into the live draft, preserves unrelated edits, updates
the session once and requests an ordinary save. Status, dates, priority, progress, links,
parent/child relations, Attention category, agreement confirmation and history are never changed
automatically. A 100% progress value still does not imply delivery.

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

Clicking a field's **Regenerate** (or **Regenerate selected** for the checked field set) opens a
small instruction dialog. Enter one or two sentences such as `shorter, focus on acceptance evidence,
keep the owner`, then submit **Regenerate**.

Regenerate is directional rather than a random retry:

- A field-row Regenerate targets only that field, sends its current suggested value as the previous
  comparison and applies the instruction to that field only.
- The single-field popup footer Regenerate targets its field with `previous_value` and the
  instruction.
- **Regenerate selected** sends the checked `targets` list and the current generated comparison
  (`previous_changes`: field, before, after, reason, kind — including user edits, filtered to the
  currently checked fields) plus the instruction.
- The prompt tells the model to start from those previous suggestions, apply the requested
  direction, and preserve what still fits. Questions are refreshed too.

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
- project title and bounded parent/direct-child title/status summaries

It does not receive history, unrelated tasks, stakeholder directories, repository content or AI
credentials. Related summaries are capped at 20 with a visible warning when omitted; oversized
requests and fields are rejected rather than truncated. The task popup does not repeat proxy or
privacy boilerplate; setup and credential handling remain in Settings → AI and this document.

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


## Global Focus note and Today Planner

The existing loopback endpoint, aliases, same-origin guard, concurrency slots, timeout/error classification and tolerant JSON parsing also power **✨ Plan today** across all projects. This is a separate on-demand, read-only prompt (`POST /api/ai/today-plan`, prompt preview kind `today_plan`); it never writes board state. It receives a bounded deterministic scan of non-archived tasks/subtasks plus the top-level global `focus` note, never unbounded history, credentials or private endpoint config. `View prompt` shows the exact server-rendered system/user prompt without calling the model. Applying suggestions is a separate explicit locked Today transaction; no workflow, status, priority, Attention or dates are changed. Focus text is stored only in `data.json`, is never shown on the board/Today/task history, and is stale after 7 days without auto-clearing. See [Global Focus note and Today Planner](today-planner.md) for all rules, signals, conflict handling and non-goals.

## Task alias

For Agent-based editable Prompt launches, `kanban.result.v1` result review and explicit target-field adoption, use
the Today launch/run drawer described in `docs/today-agent-launch.md`, not the field-improve
popup. Its explicit final-result review has a server-side launch-original conflict guard and
records run/evidence provenance through normal history. It does not change the local LLM
field-popup behavior or automatically confirm an agreement, stage or next launch.

Task details include an **Alias** field used for branch/worktree naming (`task/<short-slug>`).
When a task has no alias and the detail dialog opens, the browser starts one background
`POST /api/ai/task-alias` request using the current title and description. The response fills
the alias field only if it is still empty and the task/dialog is still active; the normal
autosave/commit path persists it. Existing aliases are never overwritten, and manual edits
or closing the dialog cancel/ignore the background result. The endpoint returns metadata
only and never writes board state. It uses the same default loopback endpoint and model alias resolution and
same-origin rules as the other AI routes.
