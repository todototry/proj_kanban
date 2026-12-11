<!-- SDLC-Dir: 20261210-212900-board-visual -->
<!-- Branch: main -->
<!-- Relates-To: 20261210-193100-today-plate -->

# Intent: quieter board

Updated: 2026-12-10 21:29 Asia/Shanghai. Status: draft.
Source: review of the live page at `127.0.0.1:12345` on 2026-12-10.

## Problem

The board works, and it looks like an unstyled admin form. Columns are flat color slabs. Cards are sharp rectangles with a stripe, a priority chip, and a kind chip all saying the same thing. Backlog and Archived are tall vertical labels, drawn twice because the plate is a second copy of the board. The project title sits next to a checkbox and the words Settings and Close. Empty "Subtask" fields hang under every Input card.

## Users

One person using the local board.

## Goals

| ID | Goal | Acceptance |
| --- | --- | --- |
| G1 | The page has one quiet surface | Columns are not full-bleed color blocks. Blocked stays recognizable with a small warm mark. Empty space is the page color, not a tinted panel. |
| G2 | A collapsed card has one job: the title | Priority is a single mark. Kind, due, and Today share one quiet line. The card radius and border match the dialogs. |
| G3 | The two rows share one set of columns | Backlog and Archived are opened from one control each. The plate row uses the same tracks as the board. |
| G4 | Controls sit where the action is | The title row is the project name. Force add lives in Settings. Close sits on the plate band. |
| G5 | The column is not a form | An empty subtask field is not drawn under every card. Opening a card shows the editor inside the card, with room between the fields. |

## Task type

Local UI redesign. Results gate: no. Success is how the page looks and how the existing gestures feel. No measured benchmark.

## Scope

In: color, type, spacing, card chrome, column chrome, the plate band, dialog fit with that chrome, and the placement of Force add, Close, and the edge controls.
Out: new statuses, new words, a different plate rule, a capacity limit, moving the project tabs, a dark theme, illustrations.

## Constraints

Keep the two aligned rows, drag-to-change-status, drag-to-enter-or-leave the plate, inline edit, and the bottom project tabs. Data stays in `data.json`. The server stays on localhost.

Presentation and interaction only. Status rules, plate membership, stage checks, scope shift, plate close, and the way a change is stored stay as they are. A control may show data that is already stored. It may not change what gets stored or when a move is allowed.

## Assumptions

The warm Blocked column stays, at a much lower strength. Vertical rails are replaced by a shared edge, not removed as a way to open Backlog and Archived.

## Open decisions

| ID | Choice | Status |
| --- | --- | --- |
| D1 | Empty subtask fields appear only while that card is open, or on hover | Proposed in spec. Not confirmed. |
| D2 | Force add leaves the title row and stays in Settings | Proposed. Not confirmed. |

## Authorization

The user asked on 2026-12-10 21:29 for a design review and a new design plan. The visual restyle is not authorized to build until D1 and D2 are confirmed.

On 2026-12-10 21:33 the user authorized one UI addition: show the existing per-task change log. That display does not wait on D1 or D2.

Git policy: `project_gitignore.py apply` reported `effective: true` for this repository.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-10 | This effort may change appearance and interaction only. Business rules stay. The stored change log is shown from each card. | The user said the visual proposal must not change business logic, and the recorded log was not visible. | spec.md, plan.md |
