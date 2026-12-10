<!-- SDLC-Dir: 20261210-193100-today-plate -->
<!-- Branch: not-a-git-repository -->

# Plan: today plate and stage checks

Updated: 2026-12-10 19:31 Asia/Shanghai. Status: current.

## Approach

Keep one task record and one status. The plate is a list of entries on the project. The lower row renders the active entries in the same columns. Drop position chooses membership and status together, and the server applies both only when the status move is legal.

Git policy does not apply: this folder is not a Git repository, so `project_gitignore.py` was not run.

Results harvest is N/A. This is a local UI feature with no measured benchmark.

## Files

| File | Change |
| --- | --- |
| `main.py` | New check keys, plate and scope endpoints, settings, action log |
| `static/index.html` | Two rows, dialogs, settings, log |
| `README.md` | Replace the old word list with the current one |
| `docs/today-plate.md` | Already the source. Not rewritten |

## Steps

1. Server checks, log, plate enter/leave/close, scope shift, settings.
2. Client words, two boards, drop routing, dialogs.
3. Exercise A1–A4 with a temporary task on project `p2`, then delete it.

## Checks

| Criterion | Protocol | Expected |
| --- | --- | --- |
| A1 | Create a backlog task, move to Input with empty Pain | 400 before leaving |
| A1 | Fill Pain and Keep, move to Input with empty Class | 400 before entering |
| A1 | PATCH Class to `maybe` | 422 |
| A2 | Enter plate on Deliver words filled, leave onto archived | status archived, entry inactive |
| A2 | Leave onto a skipped column | 400, entry still active, status unchanged |
| A3 | Enter with Fit no | 400, no active entry |
| A3 | Scope POST then close | one scope row; plate closed and empty |
| A4 | Status move | one `status` log row, no reason key |

## Risks

A drop index taken from the shorter plate row would reorder the full column. Status-changing drops append. Same-column drops keep the current index.

Rollback is restoring `main.py` and `static/index.html`. `data.json` gains lists only when the new endpoints are used.

## Authorization

User requested planning and implementation on 2026-12-10 19:31. No separate plan approval.
