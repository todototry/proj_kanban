<!-- SDLC-Dir: 20261210-193100-today-plate -->
<!-- Branch: not-a-git-repository -->

# Verification: today plate

- Checked source: working tree, not a Git repository
- Context / checked at: local server `127.0.0.1:12345`, 2026-12-10 20:55 Asia/Shanghai
- Reviewer: implementing agent. No independent review.

| Criterion / check | Command or review source | Observed result | Verdict | Evidence / limits |
|---|---|---|---|---|
| A1 leave Backlog without Pain | `POST /api/tasks/t_2d3820e5/move?new_status=todo` | 400 `Answer this column before leaving it` | pass | Temporary task, then deleted |
| A1 Class must be a listed choice | `PATCH` checks `class=maybe` | 422 `Choose one of the listed answers` | pass | |
| A1 filled Pain, Keep, and Input words | move to `todo` | 200 | pass | |
| A2 skip from Deliver to Backlog while plated | `POST /unplate` `new_status=backlog` | 400 `Move to the next column`; status stayed `done`; entry stayed active | pass | |
| A2 Deliver on the plate onto Archived | `POST /unplate` `new_status=archived` | 200; status `archived`; active entries 0 | pass | API, not a browser drag |
| A3 Fit No | `POST /plate` `fit=no` | 400 `Answer the plate check` | pass | |
| A3 scope shift and close | scope POST, then plate close | one shift; `closed true`; active 0 | pass | Test review was removed from `data.json` afterward |
| A4 status log | task `action_log` | row `status` `done` → `archived`, timestamp `2026-12-10 20:55`, no reason field | pass | |
| Two rows | browser snapshot of `http://127.0.0.1:12345/` | Today Plate headings Backlog, Input, In progress, Blocked, Deliver; 0 plate cards while entries are empty | pass | |
| Due still shown | page text on CPS | `Due 12/17` on two cards | pass | |
| Me task unchanged | `data.json` after cleanup | `t7` title `晚饭后出门走二十分钟`, status `todo`, no `sort_order` | pass | A move through Input had written `sort_order: 1`; it was removed |

## Key findings and unresolved work

The plate filter first drew every task in a column onto the lower row. The orphan loop now skips a task unless that task, or its parent, is on the plate. Rechecked in the browser: the lower row has the five headings and no cards.

Browser drag of a real card was not repeated. The combined leave and archive was checked through the API. `t7` was not given a plate entry.
