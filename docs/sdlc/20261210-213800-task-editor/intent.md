<!-- SDLC-Dir: 20261210-213800-task-editor -->
<!-- Branch: main -->
<!-- Relates-To: 20261210-212900-board-visual -->

# Intent: enlarged task editor

Updated: 2026-12-10 21:38 Asia/Shanghai. Status: current.

## Problem

Stage answers and notes are often more than one line. The open card edits them in a narrow column, in single-line fields capped at 200 characters. A task also has no place to keep its Jira link.

## Users

One person using the local board.

## Goals

| ID | Goal | Acceptance |
| --- | --- | --- |
| G1 | Opening a task shows the whole text and allows editing | Prose answers and notes are multi-line fields in a wide panel. Closing the panel keeps what was typed. |
| G2 | Each task can store one ticket link | The link is optional, must be http or https, is shown on the card, and is written to the existing change log when it changes. |

## Task type

Local application feature. Results gate: no.

## Scope

In: the open-task panel, multi-line prose answers, the ticket link field.
Out: a restyle of the board, new statuses, changes to plate membership, stage order, or how a move is allowed.

## Constraints

The board remains the overview. Status rules, plate rules, and stage gates stay. A non-empty prose answer still satisfies a gate. The ticket link is display and storage only.

## Authorization

The user asked on 2026-12-10 21:38 to choose this editor and then implement and test it. The earlier quiet-board restyle stays unconfirmed and is not part of this work.
