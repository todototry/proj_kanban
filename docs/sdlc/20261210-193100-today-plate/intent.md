<!-- SDLC-Dir: 20261210-193100-today-plate -->
<!-- Branch: not-a-git-repository -->

# Intent: today plate and stage checks

Updated: 2026-12-10 19:31 Asia/Shanghai. Status: current.
Source: `docs/today-plate.md`, confirmed in chat on 2026-12-10.

## Problem

The board's stage words and the daily selection of work are mixed together. A person needs to keep every task in its status column, choose a few for today without a capacity cap, and still change status while that task is on today's plate.

## Users

One person using the local board at `127.0.0.1`.

## Goals

| ID | Goal | Acceptance |
| --- | --- | --- |
| G1 | Stage words match the confirmed table, including answer types | Leaving Backlog requires Pain and Keep. Entering a column requires that column's words. Back does not ask again. Class, Trade, and Check are fixed choices. When is a date. |
| G2 | Plate membership and status are separate drop results | The lower row repeats the five columns. Landing inside or outside the plate decides membership. Landing on a column decides status. One drop may do both. Deliver can be plated. Archived cannot. A drop onto outside Archived from Deliver leaves the plate and archives. A rejected status change leaves both status and plate membership unchanged. |
| G3 | Plate gate, scope shift, and plate close stay off the status path | Entering the plate asks Fit, Conflict, and Start once per entry. Fit No, Conflict Yes, or empty Start refuses unless force-add is allowed. Scope shift appends Change, Trade, and Confirm only when Scope changes or the button is used. Close stores Agree, Open, and Watch, then clears and closes the plate. |
| G4 | Task field changes are logged without a reason | Each changed field appends field_name, origin_state, new_state, and a local timestamp `YYYY-MM-DD HH:MM`. Plate answers and the daily close are not task log rows. |

## Task type

Local application feature. Results gate: no. Success is observed behavior of this app, not a measured benchmark.

## Scope

In: the words, the two aligned rows, the four operations, scope shift, plate close, settings, action log.
Out: a capacity limit, plating a subtask, plating an Archived task, a reason column, Gantt.

## Constraints

Data stays in `data.json`. The server binds to localhost. Existing tasks are kept. A child follows its parent's status and does not get its own plate entry.

## Assumptions

Hover text stays English. `gate_mode: hover` shows the words but does not block a move. The default remains a required answer.

## Authorization

The user asked to plan and implement on 2026-12-10 19:31. Approval of each document is not required.
