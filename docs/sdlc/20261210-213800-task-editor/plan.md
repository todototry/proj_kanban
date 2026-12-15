<!-- SDLC-Dir: 20261210-213800-task-editor -->
<!-- Branch: main -->

# Plan: enlarged task editor

Updated: 2026-12-10 21:38 Asia/Shanghai. Status: current.

## Approach

Add `ticket_url` on the task models and raise the prose check limit. Move the open editor into one dialog in `static/index.html`. Do not change move, plate, or gate rules.

The quiet-board restyle in `20261210-212900-board-visual` is not implemented here.

Results harvest is N/A. Git policy is already effective in this repository.

## Files

| File | Change |
| --- | --- |
| `main.py` | Ticket URL validation; prose checks up to 4000 characters |
| `static/index.html` | Detail dialog, text areas, ticket link |
| `README.md` | One sentence on the open panel and the ticket link |

## Steps

1. Server field and limit.
2. Dialog editor and card link.
3. Check A1–A3 with a temporary task, then delete it.

## Checks

| Criterion | Protocol | Expected |
| --- | --- | --- |
| A1 | Save a two-line Scope, reopen the dialog | Both lines present |
| A2 | PATCH a https URL, then `javascript:` | 200 with a `ticket_url` log row; 422 for the script URL |
| A3 | Browser: link on the card, click does not open the dialog | New-tab link; editor stays closed |

## Risks

Saving on dialog close must not PATCH a task that was just deleted. The form is removed before that close.

Rollback is restoring `main.py` and `static/index.html`.

## Authorization

User requested implementation and testing on 2026-12-10 21:38.
