# Delivery and maintenance

G1–G4 are implemented and pass the checks in verify.md. Work remains local and uncommitted in `/Users/I744932/workstreams/categorization/proj_kanban-scope-change` on `feature/scope-change`. The original directory and personal task data were not modified. No commit, push, merge, dependency installation or deployment was performed.

The current behavior and schema are documented in `docs/scope-change.md`; README and the scope section of product requirements now refer to the implemented design. Historical SDLC rounds remain historical rather than being rewritten.

Important invariants: scope confirmation is independent of children; all follow-up work is an ordinary subtask; no scope-child linkage; no new delivery/status gate; one pending net scope change; confirmation requires current scope and both explanatory texts; legacy data is preserved without inventing a first version.

The temporary browser test server and agent-created tabs are cleaned up after verification. To repeat safe browser checks, use the original virtual environment to run this worktree's `tests/browser_server.py`; it uses temporary data. Review and explicitly choose how to integrate this worktree before restarting any personal-data server. Human acceptance and integration remain separate from automated development verification.
