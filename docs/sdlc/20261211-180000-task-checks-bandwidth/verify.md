# Verification

Checked the isolated `feature/task-checks-bandwidth` worktree, using the original workspace's Python environment without copying or modifying personal task data.

- `python -m unittest discover -s tests`: **61 passed**. Coverage includes required finite numeric allocation, configurable/shared capacity, explicit force permission, atomic entry/move/replacement, allocation edits/history, release on removal/finish/archive, compatible check migration, Define/exit/Deliver gates, estimated-effort session logs, unchanged Scope API/autosave, and previous workflow/backup regressions.
- `node --test tests/frontend.test.mjs tests/bandwidth.test.mjs`: **46 passed**. Coverage includes all single-word tags, stable status IDs, global/fractional/legacy bandwidth summaries, exit reviews, legacy history aliases, existing progress/stress/drag/save logic.
- Native browser suite at `/__tests__`, served by `tests/browser_server.py` with temporary data/backups: **34/34 passed**. Real-API iframe checks cover mandatory hours with capacity disabled, settings persistence, child/parent replacement, editable allocation, simultaneous stress/bandwidth summaries, definition reference on Deliver, required exit/delivery questions, cancellation without writes, preserved allocation across status moves, header/arrow toggles, and responsive accessibility. The final server-only strict-number validation was additionally checked by the Python suite; successful numeric browser flows are unchanged.
- `git diff --check`: passed. SDLC Git policy check: effective, no unexpected outputs. The feature branch has no upstream; no commits or pushes performed.

Review provenance: direct author review, not independent review. Compared implementation against a reconstructed snapshot of the original uncommitted baseline; unrelated source changes are inherited, not authored here. Scope-change endpoints, autosave policy and scope follow-up behavior are unchanged in the incremental diff.

Limits: the original live service was not switched to this worktree. Legacy Today entries lack allocation until the user sets hours; the UI warns rather than inventing a value. No new Scope approval/follow-up workflow is implemented because that design is unresolved.
