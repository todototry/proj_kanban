<!-- SDLC-Dir: 20261211-133334-calm-workspace -->
<!-- Branch: main -->
<!-- Relates-To: 20261210-212900-board-visual, 20261210-213800-task-editor -->

# Intent: a calmer, clearer workspace

Date: 2026-12-11, Asia/Shanghai. Authorization: the user accepted the UI/interaction review and asked to implement its recommendations. This is a new effort; the older visual draft remains historical. The new request explicitly permits the workflow corrections described below.

- G1: Reduce the industrial feel with neutral surfaces, consistent card/dialog styling, clearer typography, and a lighter Today focus collection rather than a duplicate board.
- G2: Make routine actions discoverable: visible task/project creation, project menus, task actions, search/filtering, and a review-history entry point.
- G3: Allow normal work to finish without passing through Blocked. Treat Blocked as a branch. Require explicit confirmation of a status change; editing or autosaving must never resume a pending drag.
- G4: Make saving trustworthy: visible dirty/saving/saved/error feedback, retry, and no silent loss on closing an editor after a failed save.
- G5: Preserve local task data, stage checks, parent/child behavior, ticket links, and change logs while separating frontend concerns into small native modules.

Scope: presentation and the authorized interaction corrections, regression tests, and documentation. No framework migration, remote service, database, authentication, dependency installation, production deployment, commit, or push. Results gate: ordinary development verification; no benchmark or run records.
