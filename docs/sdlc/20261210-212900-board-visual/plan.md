<!-- SDLC-Dir: 20261210-212900-board-visual -->
<!-- Branch: main -->

# Plan: quieter board

Updated: 2026-12-10 21:29 Asia/Shanghai. Status: draft. Not started.

## Approach

Change presentation in `static/index.html` only. Share one grid for the two rows so edge visibility cannot drift. Do not change `main.py` or `data.json`.

The visual steps below wait until D1 and D2 are confirmed. Showing the stored change log is a separate UI step and is authorized now. It does not change `main.py`.

Results harvest is N/A. Git policy was applied before these records; `project_gitignore.py` reported `effective: true`.

## Files

| File | Change |
| --- | --- |
| `static/index.html` | Surface, type, shared grid, card chrome, plate band, title row, composer visibility, dialog radius |
| `README.md` | One sentence if the edge control or the subtask field moves |

## Steps

1. Replace the two flex boards with one grid: edge tracks plus the five status tracks, board row, plate band, plate row.
2. Restyle columns, cards, and the title row to the spec.
3. Show the subtask composer only on an open Input card.
4. Move Force add out of the title row.
5. Match dialog radius and border to the card.
6. Check A1–A5 in the browser on Me and CPS, without editing task text.

## Checks

| Criterion | Protocol | Expected |
| --- | --- | --- |
| A1 | Desktop screenshot, empty In progress column and Blocked | No full-column fill; Blocked has a warm name rule only |
| A2 | Collapsed CPS card with a due date | Title, left edge, one meta line |
| A3 | Toggle Backlog once | Both rows gain or lose that track; one control |
| A4 | Title row and plate band | No Force add checkbox; Close is on the band |
| A5 | Collapsed Input card | No subtask input until the card is open |

## Risks

A shared grid can make a plate drop hit the board row's track. The drop target must stay the element under the pointer, and an Archived track in the plate row must keep `data-outside`.

Rollback is restoring `static/index.html`.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-10 | Build only the change-log dialog before D1 and D2. The visual steps still wait. | The user asked to show the existing log and to keep business logic unchanged. | none |

## Authorization

Visual restyle: build when D1 and D2 are confirmed. Change-log dialog: authorized 2026-12-10 21:33.
