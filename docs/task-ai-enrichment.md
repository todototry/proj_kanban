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
   Verification means the saved profile passed its last test, not that the proxy is continuously online.
3. Choose Anthropic Messages, OpenAI Responses or OpenAI Chat Completions, enter a loopback base
   URL such as `http://127.0.0.1:15721` (optionally ending in `/v1`) and the model ID.
4. **Save AI settings**, then **Test connection**. The test uses a synthetic prompt only and does
   not send task text. Generation stays disabled until the saved profile matches a successful test.
   Changing the protocol, base URL or model clears the verified state until you test again.
   Clicking a task's ✨ entry with an unconfigured or unverified profile opens AI settings
   directly, preserving the task draft and improvement popup underneath. A successful saved-profile
   test resumes improvement in that popup.
5. If your proxy requires a key, set `KANBAN_AI_API_KEY` in the server process environment before
   starting `./start.sh`. The key is never entered, stored or returned by the browser. Do not put
   credentials in the base URL or create `.env*` files in this repository.

Configuration is stored at `~/.config/proj-kanban/ai.json` by default (override for tests with
`KANBAN_AI_CONFIG`). It is written atomically with owner-only permissions and is not included in
board backups, exports or `data.json`.

## Entry points

Each eligible text field has its own compact **✨** button:

- Title, Notes/description, Attention note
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
- Notes: `Context, ideas, or the next small step…`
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
  task when the client disconnects and releases its single-request busy slot promptly, so closing
  and retrying no longer leaves `Another AI request is still running`.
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
- Failures use stable redacted categories: unconfigured/unverified, invalid configuration, proxy
  offline, upstream authentication, unsupported route/model, busy, timeout, invalid output and
  oversized input. Provider response bodies, credentials and prompt text are not logged.
- When unconfigured or unverified, the dialog explains setup and links to Settings → AI without
  discarding the task draft. After the profile is saved and verified, an open dialog can start
  generation automatically.
- **Proxy offline / CC Switch not running:** start the proxy, confirm its loopback port, then use
  **Regenerate** and retry **Test connection** if needed.
- **Upstream authentication:** check the proxy profile or set `KANBAN_AI_API_KEY` for the server
  process and restart the local server.
- **Unsupported route/model:** confirm the protocol and model ID shown in CC Switch; the board never
  silently falls back to another protocol or supplier.
- **Profile changed / stale verification:** open Settings → AI settings…, save the intended profile
  and run **Test connection** again.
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
  Base URLs may be an origin or end in `/v1`; userinfo, query strings, fragments, unexpected base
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


## Task alias

Task details include an **Alias** field used for branch/worktree naming (`task/<short-slug>`).
When a task has no alias and the detail dialog opens, the browser starts one background
`POST /api/ai/task-alias` request using the current title and description. The response fills
the alias field only if it is still empty and the task/dialog is still active; the normal
autosave/commit path persists it. Existing aliases are never overwritten, and manual edits
or closing the dialog cancel/ignore the background result. The endpoint returns metadata
only and never writes board state. It uses the same verified loopback AI profile and
same-origin rules as the other AI routes.
