# Stakeholders and meetings

Each project offers **Board / Gantt / Stakeholders / Meetings**. All views use the original task records. Built-in interface text is English; user-entered names and notes keep their original language.

## Project management

Open the project menu beside its tabs:

- **Manage stakeholders** opens a dedicated project-level list and editor. Add people, edit their name and optional team/role description, or delete them.
- **Manage meetings** opens the same management layout for meeting types. New projects start with four editable defaults: **Project weekly / Technical review / Business alignment / 1:1**. Older projects without a meeting catalog receive the same defaults; existing catalogs (including deliberately empty ones) are kept. Deleted defaults are not automatically recreated.

Saving keeps management open. Selecting an item edits it; **New stakeholder / New meeting type** opens an empty editor. Delete requires inline confirmation showing the affected task count and removes only that catalog item's associations, not tasks. IDs remain stable when names change.

## Task communication

Open a task. **Communication** appears before Description in the properties column:

1. Click the horizontal **Stakeholders** tags to select multiple existing project people.
2. Each selected person gets one row: their name and a text area for what to discuss, request or watch for.
3. An optional collapsed **Role** control offers single-choice tags (Decision, Information, Coordination, Review, Acceptance, Informed, or Unspecified).
4. Click multiple **Meeting types** tags to mark suitable discussion contexts.

The small, muted **＋** at the right edge of the **Stakeholders** heading opens the task's project-level stakeholder manager, even when no people are configured. It saves the draft without closing task details, then overlays management. A failed save keeps the draft and prevents opening management. Catalog changes update the open task's tags and names; deleting a person removes only their association and preserves the remaining draft. Closing management returns to the same task details.

The matching **＋** at the right edge of **Meeting types** opens **Manage meetings** with the same overlay and draft-preserving behavior. Added or renamed meeting types update immediately; deleting one removes only its task association.

No dropdowns and no inline catalog creation live in this section. Deselecting a person removes their row; reselecting during the same open draft restores their note. Only selected associations are saved. Empty catalogs point to their heading's **＋**.

Task edits use existing autosave, retry and Save & close. Collaboration is optional and does not change workflow gates or Work agreement Who. Subtasks have independent associations. A meeting type indicates discussion suitability, not a meeting date, invitation or confirmed agenda.

## Find discussion topics

All views show a compact **Filter** button, closed by default, for shared priority/stress/attention/scope filters and meeting tags. Stakeholders adds a top person-filter row; Meetings adds a top meeting-type row without duplicating it in the collapsed filter panel. Board/Gantt have no permanent person/meeting rows. Options come only from the current project's catalog, plus an unassigned option. Multiple selections use OR within a group and AND across groups. Clear filters resets everything; selections survive switching views, and active removable chips expose retained conditions. There is no global role filter or saved-filter feature.

Stakeholders and Meetings use the same status columns, cards, drag-and-drop, Backlog/Archive controls and mobile column selector as Board. Tasks appear once, even when they match multiple selected people or meeting types. Matching subtasks retain and expand their parent for context, without inheriting associations. In Stakeholders, selected people get separate named card sections showing their role and a two-line communication-note preview. Hover or keyboard-focus reveals the complete note; click the card to edit the original record. Unspecified roles and empty notes have explicit placeholders. No selection means no extra card sections; Board, Meetings and Today cards remain unchanged. Catalog options stay discoverable even with zero matching tasks.

## Data and API

- Project: `stakeholders: [{id, name, description}]`, `scenes: [{id, name, description}]`.
- Task: `stakeholders: [{stakeholder_id, role, reason}]`, `scene_ids: [id]`.
- Role IDs: empty, `decision`, `information`, `coordination`, `review`, `acceptance`, `informed`.
- POST `/api/projects/{id}/collaboration/{kind}` creates a catalog item.
- PATCH/DELETE `/api/projects/{id}/collaboration/{kind}/{item_id}` edits or deletes/unlinks it.
- `kind` is `stakeholders` or `scenes`. Creation/editing requires name, with optional description.
- Task POST/PATCH accepts the two task fields. Invalid roles, duplicates and foreign references are rejected atomically. Omitted fields are preserved; empty arrays clear associations.

Legacy tasks need no inferred associations. Missing catalogs get lazy defaults. Only exact old built-in Chinese meeting labels are updated to English; customized names and other user content are preserved.

## Verify

```sh
.venv/bin/python -m unittest discover -s tests
node --test tests/*.test.mjs
.venv/bin/python tests/browser_server.py --port 12347
```

On the fresh isolated server's `/` page, run in the browser console:

```js
await (await import('/__tests__/collaboration-browser.mjs')).runCollaborationChecks()
```

This exercises project management, inline editing/deletion, multi-select task rows, draft retention, cross-view filters and English UI. It modifies only disposable fixtures. Existing native DOM regressions are at `/__tests__`.
