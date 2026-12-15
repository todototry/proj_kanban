<!-- SDLC-Dir: 20261210-213800-task-editor -->
<!-- Branch: main -->

# Spec: enlarged task editor

Updated: 2026-12-10 21:38 Asia/Shanghai. Status: current.
Intent: `intent.md`.

## Behavior

Clicking a card opens a wide dialog. The column card stays a summary underneath. The dialog contains the same editor as before: title, priority, kind, stress, start, due, the column's questions, notes, scope change, delete, and Show Log.

Prose questions and notes are text areas. Class and Check stay choices. When stays a date. A prose answer may be up to 4000 characters. Choice and date answers stay short.

Closing the dialog, pressing Escape, or clicking the backdrop saves and closes. Typing still saves after a short pause. An empty title is refused.

A failed column move still opens this dialog on the first empty question.

### Ticket

Each task has `ticket_url`. Empty is allowed. A value must be an `http` or `https` URL of at most 500 characters. The collapsed card shows it as a link that opens in a new tab. Changing it appends one action-log row through the existing field log. Opening the link does not open the editor.

## Errors

A bad ticket link returns 422 `Ticket must be an http or https link`. A prose answer over 4000 characters returns 422. Status and plate errors are unchanged.

## Data

`ticket_url` is a string on the task. Absent on older tasks means empty. Check objects may hold newlines.

## Acceptance

| ID | Revision | Criterion |
| --- | --- | --- |
| A1 | 1 | G1: a two-line Scope answer saved from the dialog is still two lines when the dialog opens again |
| A2 | 1 | G2: `https://` is stored and logged; `javascript:` is rejected |
| A3 | 1 | The collapsed card shows the ticket link, and clicking it does not open the editor |
