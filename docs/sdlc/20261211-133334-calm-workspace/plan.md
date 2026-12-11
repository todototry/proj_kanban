<!-- SDLC-Dir: 20261211-133334-calm-workspace -->
<!-- Branch: main -->

# Plan and acceptance

The user authorized implementation in the current checkout. Existing `data.json`, backups, and the user's running server will not be used for write tests. Preview and regression tests use isolated temporary data.

## Decisions / acceptance (revision 1)

- AC1 (G1): Use warm neutral surfaces, small status/priority marks, readable type, and a compact Today focus list. Do not duplicate all historical checks on collapsed cards.
- AC2 (G2): Expose New task/New project, project rename/delete menus, task movement and Today actions, search/priority filtering, and stored review history. Keep English stage keywords and show their full questions in forms.
- AC3 (G3): Normal path is Backlog → Input → In progress → Deliver → Archived. Blocked branches from Input/In progress, resumes into Input/In progress, and may deliver with delivery checks. Other stage skipping remains invalid. Forward moves keep stage checks; returning from Blocked does not require new checks. Dragged changes require a dedicated Confirm move action.
- AC4 (G4): Serialize mutations, snapshot save payloads, keep an editor open if save fails, provide retry, and protect dirty drafts on navigation/unload. Autosave remains 3 seconds and on blur; logs capture the session's net change on explicit commit.
- AC5 (G5): Preserve existing IDs/schema, one-level parent/child constraints, parent-following status changes, entry checks, and task logs. Remove active Today references when a task is archived or nested. A task dragged from the main board between states keeps its Today membership; dragging from Today back to the board removes it.
- AC6 (G1/G2): Desktop columns have a readable minimum width with horizontal scrolling; narrow screens support a single-status view and all primary actions without drag. Cards can be opened by keyboard; dialogs label controls and return focus.

## Implementation order

1. Add explicit transition rules and the static-file mount; test transition/Today-reference invariants against temporary JSON.
2. Replace the inline frontend with native modules: API/store, workflow definitions, board rendering, task editor, and application coordination, plus one stylesheet.
3. Add focused JS regression tests for pure workflow/filter logic and save behavior. Run Python tests, JS tests, syntax checks, and diff checks.
4. Exercise the actual interface on an isolated preview server: edit/save/failure retry, cancel/confirm movement, Today planning, menus, search, review history, and desktop/narrow layout. Record observed evidence and limits in verify/maintain.

Git policy: existing SDLC whitelist checked effective before implementation. `.env*` was missing from `.gitignore`; add the exclusion without creating or reading environment files. No new runtime dependency is required. Rollback is a reviewable source diff; no user data migration is planned.
