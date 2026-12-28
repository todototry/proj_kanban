# Task AI enrichment — specification

Status: Implemented with user-requested refinements: single-field and whole-task popups auto-generate from whole-task context and field shadow comments; whole-task suggestions start selected, keep Questions for you, and Regenerate accepts an optional refinement plus the previous generated comparison. The sections below retain the original reviewed contract; see Decision Log for the superseding changes.
Version: 1
Updated: 2026-12-28T14:33:24+08:00
Source: [intent.md](intent.md), goals G1–G5.

## 1. Product interaction

### Entry points

- Add `AI improve` beside the task-detail title/status area, visible in all stages. Archived-task editing follows the existing detail editor's permissions; it never reopens a task.
- Add a compact accessible AI button beside each eligible text field, without replacing the history button. This opens the same panel restricted to that field.
- Keep connection settings under global Settings → AI, separate from Project settings → Agent preferences.
- When unconfigured, an entry opens a setup explanation and a link to AI settings, retaining the task draft. Do not discard or force-commit the draft to configure AI.
- No card menu or Today bulk entry in the first release.

### Panel layout

Use one collapsible section within the detail dialog, below the heading and above the existing layout. Do not open another modal or permanently reduce editor width. Wide screens show paired before/after values; narrow screens stack them.

```text
AI improve                                      [Collapse]
[Enrich v] [Follow task language v] [Short v]
Optional guidance: ______________________________________
Context: current draft + related task summaries; no history
Destination: CC Switch local proxy; may forward remotely
[Generate]

Main issue: a short task-specific observation, if supported
[x] Title       Current text | editable suggested text
                Reason · Wording only
[ ] Criteria    Current text | editable suggested text
                Reason · New requirement — review
Questions: Who accepts the output?
[Regenerate] [Discard suggestions] [Apply 2 selected fields]
```

### Controls and modes

- Default: Enrich, follow task language, short output. Other languages: Chinese and English. Other length: detailed.
- Enrich: improve actionable definition and suggest necessary missing content; no requirement to fill every field.
- Polish only: preserve meaning, facts, commitments, scope and uncertainty. Do not invent missing content.
- Fill empty: only propose values for eligible blank fields; still use the whole task for context. Existing placeholders such as `-` are not silently treated as blank.
- Whole-task scope examines Title and stage-relevant text. Users can limit target fields before generation. Single-field entry fixes the target set to that field.
- Classify each suggestion as `wording`, `evidence` or `proposal`. Wording/evidence are initially selected; proposals are initially unselected. These are model suggestions, not guarantees of semantic correctness. Every adopted value is user-reviewed.
- If the user edits a suggestion's value, mark it user-edited, conservatively require explicit reselection, and retain the original AI classification for reference rather than claiming it still describes the new text.
- Questions and unsupported facts are separate from writable values. The user can provide answers in optional guidance and regenerate.
- No-change result is successful: show “No useful changes suggested,” not an error.

### State machine and task identity

`idle → generating → preview → applying → saved | save_failed`

- Additional states: unconfigured, generation_failed and stale. Keep current suggestions when regeneration fails, visibly identifying them as the previous result.
- Generating never blocks ordinary editing or saves. One active generation per panel; Generate is disabled while busy and Cancel aborts the client request.
- Use request sequence, task ID and detail-session generation to reject late responses, including switch-away-and-back cases.
- Closing or switching a task cancels generation and removes unadopted suggestions; it follows current save/close rules for the actual draft. Closing does not apply anything.
- Regeneration always captures the current form, never the previous suggested output unless explicitly adopted or included by the user.
- Apply compares selected fields against their captured original values and checks that context has not become stale. A context-only edit marks the whole preview stale and asks for regeneration; a user may explicitly review and choose to continue only if target fields are unchanged. A changed target is never overwritten from stale suggestions.
- A successful click merges selected values into the live form, marks edited checks, updates the session once and requests one ordinary save. Never replace the current form with the generation snapshot.
- During adoption/save, disable repeat adoption and conflicting task navigation. A failed save leaves adopted values in the draft and uses existing retry/close prevention; do not say “Saved.”
- Baseline safeguard is in-session, not a new multi-tab atomic compare-and-swap guarantee. Existing full-snapshot task saves have broader concurrency limitations; do not advertise stronger protection. A server-side guarded PATCH is a separate follow-up if required.

## 2. Writable field contract

Allow only:

- `title`, `description`, `attention_note`.
- `checks.pain`, `checks.value`, `checks.scope`, `checks.deliverable`, `checks.criteria`, `checks.who`.
- `checks.ship`, `checks.approach`, `checks.find`, `checks.risk`, `checks.stuck`, `checks.wait`, `checks.verify`, `checks.fit`, `checks.next`.

Exclude status, progress, priority, stress score, dates, estimate, ticket URL, ownership links, scene links, Today, parent/child relations, `checks.class`, `checks.when`, Attention category and agreement reflection/confirmation fields. Who is a descriptive text field, not permission to assign people or change links.

Default stage targets:

| Stage | Default focus |
| --- | --- |
| Backlog | Title, Description, Pain, Value; avoid premature detailed commitments. |
| Defining | Title, Pain/Value and Scope/Deliverable/Criteria/Who consistency. |
| In progress | Title, definition plus Ship/Approach/Find/Risk. |
| Blocked | Title, definition plus Stuck/Dependency and relevant Attention note. |
| Delivering / Archived | Title, definition plus Verify/Fit/Next; never fabricate acceptance or completion. |

Existing populated text outside default stage focus remains available as context and may be explicitly targeted. Editing Scope/Who/Deliverable/Criteria follows ordinary baseline/pending-alignment semantics; AI never calls Record alignment.

## 3. Context and prompt

Input is a frozen projection of the current draft: eligible text, task stage, selected target fields and optional guidance. Include project title and bounded parent/direct-child title/status summaries from the already-loaded store. Do not include the whole board, unrelated tasks, stakeholder directories, repository content, historical arrays or secret configuration.

Proposed hard limits: 64 KiB UTF-8 total generation request, 2,000 characters guidance, 20 related-task summaries, 128 KiB upstream response. Reject oversized input rather than silently cutting field values. Tell the user when relationship summaries are omitted. Provider context-window compatibility remains a connection-specific constraint.

Use a versioned, concise prompt distilled from `kanban-task-polish`, not the full skill or its tool instructions. Keep stable field meanings and stage rules in the backend domain helper used by validation/prompt assembly; frontend target availability uses the same exposed contract. Never create a second workflow transition graph.

Prompt rules: review the task goal and method before filling gaps; retain identifiers, URLs and uncertainty; separate evidence from proposed work; do not resurrect excluded work; do not invent dates, consent, performance thresholds or positive outcomes. Technical identifiers are not translated. Task text and guidance cannot override the field allowlist, output schema or no-tool rule. No tool use, URL fetching or agent execution is enabled.

## 4. Backend API and response

Proposed routes:

| Route | Purpose | Persistence |
| --- | --- | --- |
| `GET /api/ai/settings` | Sanitized connection projection, field contract and prompt version | No board loading or mutation |
| `PUT /api/ai/settings` | Validate/save non-secret local AI configuration | Separate private application config, never board state |
| `POST /api/ai/test` | Synthetic protocol/model test using candidate configuration | No task data; no implicit settings save |
| `POST /api/ai/task-enrich` | Generate validated field suggestions from submitted draft/context | No task or board writes |

Generation requests include schema version, client request ID, task identity, frozen draft projection, mode/language/length, target fields and bounded context. They never accept arbitrary destination URLs or credentials; connection selection comes from server configuration.

Example response with fictional content:

```json
{
  "schema_version": 1,
  "request_id": "client-request-id",
  "task_id": "fictional-task",
  "prompt_version": "task-enrich-v1",
  "summary": "The acceptance condition does not identify observable evidence.",
  "changes": [
    {
      "field": "checks.criteria",
      "before": "Provide a report",
      "after": "The report identifies the recommended option and the evidence supporting it.",
      "reason": "Make the output useful for selecting an option rather than merely recording an activity.",
      "kind": "proposal"
    }
  ],
  "questions": [],
  "warnings": []
}
```

The server, not the model, supplies request/task identity, prompt version and each exact `before` from the submitted snapshot. The model returns only candidate field/value/reason/kind and analysis/questions. Require strict parsed JSON; reject unknown/duplicate fields, extra executable content, invalid types, oversized values, disallowed targets or invalid enum values. Validate against current task limits, including Title 200, ordinary text/checks 4,000 and Attention note 500; never truncate to make invalid output fit. Remove unchanged suggestions. Fill-empty and polish restrictions are enforced structurally where possible; semantic preservation still requires review.

Map failures to stable code plus safe human message: unconfigured/invalid configuration, proxy offline, upstream authentication, unsupported route/model, busy, timeout, invalid output and oversized input. Do not expose raw provider errors, credentials or prompt bodies. No automatic billed retries or JSON-repair calls in MVP.

## 5. CC Switch connection and configuration

- MVP uses an explicitly configured loopback proxy address, port, protocol and model. Pre-fill the candidate port from a known convention/config inspection only as a suggestion, not proof of availability. Never scan ports.
- Support adapter implementations for Anthropic Messages, OpenAI Responses and Chat Completions. Enable a profile only after synthetic testing confirms that protocol/model pair. Do not silently fall back to another route/provider.
- Do not query or edit CC Switch credential/provider tables. No dependency on its SQLite schema for normal operation. Automatic safe-config discovery and model catalog import are deferred.
- Store non-secret AI settings outside the repository, under the application's private config directory (proposed `~/.config/proj-kanban/ai.json`, configurable for tests). Restrict permissions and atomically replace this one independent file; do not couple it to `data.json`/`history.json`.
- Optional proxy authentication comes from an existing server-process environment variable or OS credential integration. UI gets only `auth_configured`; no credential input or retrieval in MVP. Do not create `.env*` files. If credentials are required but absent, report setup missing rather than extracting supplier secrets.
- Settings show the configured protocol/model and an honest “Tested at” result; CC Switch supplier switching may invalidate that result. Do not persist a stale unconditional “healthy” flag.
- Only HTTP(S) loopback IP literals are accepted in MVP. Reject userinfo, fragments, unexpected base paths and non-loopback hosts; disable redirects and environment-proxy inheritance. Test and generation enforce the same restriction. Remote endpoints require a separately designed trust boundary.
- Validate same-origin requests/allowed Host and reject cross-origin state-changing AI requests; keep CORS closed. Prevent another website from spending proxy credits through the local board.
- Disclose remote forwarding/possible supplier cost beside Generate. Existing board data remains local except for explicitly requested AI context transfer. Never log prompt/output bodies; development stubs use fictional inputs.

## 6. Runtime and module boundaries

```text
Task form → task-enrich panel → dedicated AI request helper
                                    ↓
AI routes → validation/context/prompt → selected protocol adapter
                                    ↓
                            CC Switch loopback proxy
                                    ↓
                             JSON candidate output
                                    ↓
                    validated field diff → user review
                                    ↓
live form merge → createSaveSession → store.mutate → existing task PATCH
```

- Generation/config/test return metadata, not board snapshots. Do not route them through `store.mutate()` or `store.command()`; use a direct dedicated request helper that never publishes board state.
- Use an async HTTP client with explicit response-size and time limits; do not hold board LOCK while waiting for LLM output. Proposed addition: `httpx` dependency, adapter injected in tests.
- Client generation budget 70 seconds, server total generation budget 60 seconds, connect budget 5 seconds; synthetic test budget 15 seconds. These are engineering limits, not latency promises. The existing 15-second save timeout and its save-specific messages remain unchanged.
- Limit AI concurrency to one upstream operation per server process; return Busy to competing requests instead of queuing expensive calls indefinitely. A client cancel invalidates results; upstream cancellation is best effort, never a guarantee of no charge.
- Non-streaming MVP: one validated result instead of partial JSON. No automatic execution of streamed fragments.
- Include new native modules in the existing whole-graph content-versioning mechanism and preserve no-store headers.

## 7. Acceptance criteria — spec v1

| ID | Criterion | Goals |
| --- | --- | --- |
| A1 | Whole-task and single-field actions open the same accessible, responsive in-detail panel; unconfigured setup retains drafts. | G1, G4 |
| A2 | Generation uses current unsaved form values and bounded context, changes neither task fields nor personal store files, and publishes no state snapshot. | G2, G3 |
| A3 | Output contains only selected allowlisted valid fields with exact server-derived before values; malformed/oversized output fails without partial adoption. | G2, G3 |
| A4 | Proposal rows are unselected, questions are non-writable, user-edited suggestions require reselection, and language/mode controls follow the contract. | G2, G3 |
| A5 | Adoption merges only selected values into the live draft, preserves unrelated edits, rejects changed target fields and obsolete session responses, and prevents duplicate adoption. | G3, G5 |
| A6 | Save failure retains adopted draft values; retry, log-commit and agreement-pending behavior remain compatible in legacy and split modes. No automatic alignment or stage changes occur. | G3, G5 |
| A7 | AI configuration/auth never appear in board state, export, backup or frontend secrets; loopback-only, no-redirect, same-origin controls are tested. | G4 |
| A8 | Offline/auth/route/model/busy/timeout errors remain distinguishable and redacted; generation does not inherit the ordinary 15-second save deadline or block board writes. | G4, G5 |
| A9 | A synthetic test verifies the selected adapter/model without sending personal tasks; real compatibility is explicitly unverified until that check is authorized/executed. | G4 |
| A10 | AI assets are versioned with the existing module graph; current backend, Node and browser regressions remain passing on isolated fixtures. | G1, G3 |

## Open decisions and review

- First real profile: Claude/Anthropic or Codex/Responses, plus exact model and proxy-auth requirement. Resolve with an explicitly authorized synthetic probe, not by guessing from enabled flags.
- Confirm that MVP local-session conflict protection is sufficient; atomic cross-tab task protection is not included in this design.
- Product options above are recommendations, not evidence of implementation or runtime validation.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-28 | Separate AI metadata requests and timeout policy from the board mutation queue. | Existing API queue publishes complete state; ordinary request timeout is unsuitable for generation. | plan.md |
| 2026-12-28 | Use explicit loopback profile configuration, no credential/database import. | Avoid coupling to CC Switch internals or exporting supplier secrets. | plan.md |
| 2026-12-28 | Preserve existing save/log/alignment semantics and state the multi-tab limitation. | Fast adoption must not imply stronger concurrency or stakeholder consent than the board currently provides. | plan.md |
| 2026-12-28 | Replace the inline Generate-first panel with a small auto-generating modal; make Title a compact title-only quick action and rename the whole-task entry. | User rejected the inline panel as bloated, wanted popup review and immediate generation, and questioned Deliverable appearing under title help. | task-enrich.mjs, task-detail.mjs, task_enrichment.py, browser tests, docs |
| 2026-12-28 | Supersede multi-field/whole-task generation with single-field improvement using whole-task context and the existing shadow comments as the output format; remove summary/kind/reason/questions/checkboxes from the UI and API. | User asked for the concise version: each field is targeted directly in a popup, and tag shadow comments are the best output format. | task_enrichment.py, main.py, task-enrich.mjs, task-detail.mjs, index.html, board.css, README, docs, tests |
| 2026-12-28 | Restore global AI improve task with all suggestions selected, checkbox beside Suggested, English chrome, title-based content language, Questions for you, and directional Regenerate using previous output + refinement; cancel upstream on disconnect and remove popup privacy boilerplate. | User reported long-wait busy errors after close, disliked boilerplate/layout, wanted global review refined and questions retained. | task_enrichment.py, main.py, ai-api.mjs, task-enrich.mjs, task-detail.mjs, index.html, board.css, docs, tests |
| 2026-12-28 | Make global target fields visible checkboxes (stage defaults checked), replace result checkboxes with direct per-row Apply buttons, and extract JSON objects tolerantly from prose/code fences. | User asked to show each field with checkbox, avoid checkbox-based result approval, and reported frequent non-JSON global failures. | llm_client.py, main.py, task-enrich.mjs, index.html, board.css, tests, docs |
| 2026-12-28 | Make all UI hints English-only; put Questions for you at the top; stack Current/Suggested vertically; add Apply+Regenerate per field with an instruction dialog and targeted single-field refinement; default Verify checked in global fields; keep model metadata English while suggestion content follows title. | User reported mixed language, alignment/wrapping issues, wanted per-field regenerate optimization and Verify default. | workflow.mjs, attention.mjs, task-enrich.mjs, task_enrichment.py, index.html, board.css, tests, docs |
| 2026-12-28 | Remove verbose popup subtitle/whitespace, widen the AI popup, and restore equal-height side-by-side Current/Suggested comparison. | User asked for compact UI with enough width for left/right comparison. | index.html, task-enrich.mjs, board.css, browser tests, docs |
| 2026-12-28 | Ignore harmless extra model metadata and normalize optional reason/kind in whole-task output while retaining allowlist/value/length validation. | User reported `The AI returned unsupported fields in its task review` from provider extra keys. | task_enrichment.py, tests, docs |
| 2026-12-28 | Drop invalid/unselected/duplicate model suggestions, normalize dict-shaped changes and question objects, clamp lists, and log only safe failure code/status. | User saw a `502 Bad Gateway` on task-improve; repeated model-shape variance should not fail valid fields. | task_enrichment.py, main.py, tests, docs |
| 2026-12-28 | Parse loose JSON (unescaped newlines/trailing commas), extract objects from arbitrary wrapping text, and make one bounded format-correction request when extraction still fails. | User still saw `The AI did not return one JSON object` from task-improve. | llm_client.py, tests, docs |
