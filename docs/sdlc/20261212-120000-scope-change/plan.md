# Implementation and acceptance

1. Extend scope tracking and endpoint with backward-compatible operations; test baseline, autosave coalescing, draft persistence, stale confirmation and legacy behavior (G1/G3).
2. Add a shared scope summary and inline editor; reorganize the right column without duplicate check fields (G1/G2/G3).
3. Add direct-child list, inline creation and parent return; reuse existing task semantics (G4).
4. Add nonblocking delivery reminders. Run Python and Node regressions plus real-browser DOM checks against temporary data; review incremental changes directly, not independently.

Existing local changes were copied to `/Users/I744932/workstreams/categorization/proj_kanban-scope-change`; original worktree and personal data remain untouched. Branch has no upstream. SDLC ignore policy checked effective. Use the original virtual environment for tests; no environment file is required for this local app. No dependency installation or reproducible-data results gate.
