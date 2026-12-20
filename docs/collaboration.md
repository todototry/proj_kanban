# Stakeholders and meetings

Each project offers **Board / Gantt / Stakeholders / Meetings**. All views use the original task records. Built-in interface text is English; user-entered names and notes keep their original language.

## Project management

Open the project menu beside its tabs:

- **Manage stakeholders** opens a dedicated project-level list and editor. Add people, edit their name and optional team/role description, or delete them.
- **Manage meetings** opens the same management layout for meeting types. New projects start empty: configure the categories you actually use here. Existing categories are kept.

Saving keeps management open. Selecting an item edits it; **New stakeholder / New meeting type** opens an empty editor. Delete requires inline confirmation showing the affected task count and removes only that catalog item's associations, not tasks. IDs remain stable when names change. The Stakeholders/Meetings views also offer shortcuts to these same project management pages.

## Task communication

Open a task. **Communication** appears before Notes in the properties column:

1. Click the horizontal **Stakeholders** tags to select multiple existing project people.
2. Each selected person gets one row: their name and a text area for what to discuss, request or watch for.
3. An optional collapsed **Role** control offers single-choice tags (Decision, Information, Coordination, Review, Acceptance, Informed, or Unspecified).
4. Click multiple **Meeting types** tags to mark suitable discussion contexts.

No dropdowns and no catalog creation live in this section. Deselecting a person removes their row; reselecting during the same open draft restores their note. Only selected associations are saved. Missing catalogs point to the project menu.

Task edits use existing autosave, retry and Save & close. Collaboration is optional and does not change workflow gates or Work agreement Who. Subtasks have independent associations. A meeting type indicates discussion suitability, not a meeting date, invitation or confirmed agenda.

## Find discussion topics

Board/Gantt show a compact **Filter** button, closed by default. Open it for multi-select meeting tags and existing priority/stress/attention/scope filters. Meeting options come only from the current project's configured catalog. Collapsing it keeps selected conditions visible as removable chips. There are no permanent Stakeholders/Meetings/Roles filter rows and no global role filter. Stakeholders uses its left person list; Meetings uses its left meeting-type list. Multiple selections use OR within a group and AND across groups. Clear filters resets everything; selections survive switching views, and active chips expose any retained conditions. There is no saved-filter feature.

Stakeholders groups exact matches by person and shows their role/note. Meetings groups exact matches by meeting type and shows related people, notes, next actions and dates. Click a task to edit its original record. Zero-result entries and unassigned groups stay discoverable; archived tasks are hidden unless Show archived is checked. Board/Gantt/Today may retain a matching child's parent as context, but communication views never infer parent membership.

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
