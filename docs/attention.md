# Attention categories and history

## Intent and design

Attention has six mutually exclusive categories and one note explaining the concern, next action, owner and risk. None, Clarify, Align, Solve and Follow up describe the needed action; At Risk signals a threat to delivery timing or acceptance. This change does not introduce a workflow gate, status change, schedule adjustment, stress calculation or parent/child synchronization.

| Action | Meaning | English template |
| --- | --- | --- |
| None | No special action needed | No special action needed. |
| Clarify | Understand the question before choosing a next step | Clarify [question] to determine [next step]. |
| Align | Reach agreement with other people | Align with [who] on [scope, approach or responsibility]. |
| Solve | Overcome a technical or execution problem | Solve [technical or execution problem] to move forward. |
| Follow up | Obtain external input | Follow up with [who] for [needed input]. |
| At Risk | Delivery timing or acceptance is threatened | [risk] may affect [due date or acceptance goal]; respond with [next action]. |

Every template has a concise Chinese counterpart. Solve is a pending action, not a resolved state. Follow up need not mean Blocked. If several categories apply, choose the current main concern and describe other work in the note. At Risk is a regular selectable category, not a second flag or an unspecified action.

There is no Delivery risk checkbox, independent risk field or risk filter. Changing the category never clears note content. Existing schedule indicators remain independent of Attention. The In progress Risk check remains execution-review evidence rather than another attention category.

## Detail and navigation

- The Attention group contains six native choices and one Attention note textarea. All input/textarea placeholders are English-only; empty Attention notes show the category's English template, including risk and response for At Risk. Tag hover/focus explanations retain both English and Chinese. Guidance is never inserted as saved text and existing Chinese answers are never modified.
- Attention categories stay on one compact row (horizontally scrollable on narrow screens). Attention and Attention note share one history icon at the far right of the Attention note heading. It opens the existing task-history dialog showing only category and note changes, including the old `stress_type` / `block_reason` aliases. Stress scores, retired risk flags and other fields are excluded from this view but remain in full task history. Opening history first commits this editing session's net changes. A failed save keeps the draft and prevents history navigation.
- Card tags and note previews are keyboard-accessible buttons that open task details and focus the Attention note. Hover/focus retains complete explanations and values. At Risk is visible as a muted red tag in all statuses, including task thumbnails in Board, Today and Gantt. None does not add a card tag; a note still provides a shortcut.
- The single Attention filter includes At Risk across Board, Today, Gantt and communication views, combines with other filters and preserves matching children's parent context.

## Canonical data and compatibility

The application, request models and new Action log rows use:

- `attention_action`: `none | clarify | align | solve | follow_up | at_risk`.
- `attention_note`: plain text, at most 500 characters; empty text intentionally clears it.

`static/js/attention.mjs` owns the frontend vocabulary, legacy snapshot interpretation and note guidance. `main.py` validates requests and migrates persisted state inside the existing locked, atomic-save flow. The whole module graph retains content-versioned imports.

Old request names are accepted only at the compatibility seam: `stress_type` maps to the canonical category and `block_reason` maps to the note. Canonical values win when both are supplied. Old At risk directly remains At Risk; old Normal, Unclear, Align, Challenge and Wait map to None, Clarify, Align, Solve and Follow up. Unknown/incompatible stored categories or old request labels map to At Risk rather than disappearing. Missing category fields on ordinary old tasks default to None; explicit null from the intermediate design becomes At Risk. Note text is retained, not reinterpreted as a category.

Because existing clients and repository conventions require the old fields, state retains synchronized compatibility mirrors named `stress_type` and `block_reason`. Task behavior never uses them when canonical fields exist. At Risk mirrors the old `at-risk` value. These mirrors are not separate editable values and never create duplicate history rows. Old snapshots remain readable in the frontend during an upgrade.

The retired `delivery_risk` field is removed on load. True merges into At Risk, even when an intermediate task had another selected action; false leaves a valid category unchanged. Intermediate requests are accepted at the compatibility seam with the same folding rule, but never store or log a new risk field. Existing Action log rows keep their original field names, values and timestamps, including retired risk records, which remain accessible through full task history rather than the shared two-field Attention view. Historical unspecified actions remain labeled as legacy unknowns, not fabricated user choices. Migration uses the existing daily pre-migration backup and is idempotent; no personal board data is used for automated verification.

## Verification and delivery

Verification covers migration/backup bytes, alias precedence, incompatible legacy values, retired risk folding/removal, partial updates, invalid inputs, failed atomic writes and retries, net-session logs, untouched detail sessions, English-only placeholders with bilingual tag hints, all six statuses, At Risk thumbnails, note/history shortcuts, quiet None cards and the single Attention filter.

- Current six-category revision: 207 backend tests, 118 frontend tests and 114/114 isolated browser regressions passed, including the real application/API At Risk filter, thumbnail shortcut and grouped-history scenario. Migration tests also cover unknown old categories, merging/removing the intermediate risk flag, idempotency and preserved pre-migration backup bytes.
- During verification, the new ASGI tests reused the existing isolated client rather than adding an HTTP dependency. Byte-atomicity fixtures were upgraded to the canonical schema so migrations are tested separately from rejected edits. Browser regressions caught an untouched-session write caused by payload property order; matching the opening snapshot order fixed it without changing log semantics.
- The earlier five-action/independent-risk design was verified at 207 backend, 118 frontend and 114 browser passes. The user then chose the simpler six-category model; those measurements are historical, not evidence for this revision. Self-review checks the migration, alias seam, full-state mutation queue, single category, shortcuts, history filters and existing user-staged changes. No independent reviewer is used.

The six-category revision is implemented and verified locally. No personal-data reset, production server restart, deployment, commit or push was performed. Restart the running board and refresh open tabs to use the upgraded module graph; old state is read under the existing daily backup policy.
