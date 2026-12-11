<!-- SDLC-Dir: 20261210-212900-board-visual -->
<!-- Branch: main -->

# Spec: quieter board

Updated: 2026-12-10 21:29 Asia/Shanghai. Status: draft.
Intent: `intent.md`. This is a visual and interaction proposal. It does not change task data or the plate rules from `20261210-193100-today-plate`.

## What is wrong now

Reviewed on the live page, desktop width, projects Me and CPS.

The page background is white. Each column is a painted rectangle (`#f7f7f5`, `#eef1f4`, `#e7f0fb`, `#ffd0c2`, `#e5f6ee`) at least 280px tall, so an empty column is a large tinted block. Blocked is a saturated salmon field.

A card is a 4px-radius box with a 1px gray border and a 3px gold inset bar. The collapsed card then adds a Mid/High/Low chip, the title, sometimes a note, a due date, a Challenge/Align/Wait chip, and the word Today. Priority is drawn twice.

Backlog and Archived are 32px vertical strips with rotated text. The plate row draws them again. "Today Plate" and "Close" are a heading and a text button in the gap between the two boards.

Every Input parent shows a permanent "Subtask" input. The title row pairs a 26px name with "Force add" and "Settings".

The drag and close dialogs are stacked and readable. They still use a different radius and padding from the cards, so the page has two unfinished styles.

## Direction

One warm paper surface. Color marks status; it does not fill the column. Cards are the only objects with a surface. Controls are short and sit next to the thing they change.

### Surface and type

Page background `#f6f5f3`. Text `#1f1e1b`. Muted `#6f6d67`. Hairline `#e6e4df`.

Project name: 22px, weight 600, not an oversized bold input. Column names: 12px, weight 600, next to the count. Card title: 14px, weight 600. Meta: 12px muted.

### Columns

A column has no fill. The name and count sit together at the top. Blocked keeps a warm identity as a 2px top rule and the name color `#9a3412`, not a full salmon panel. Dropping onto a column draws a 1px outline, not a gray replacement fill.

Minimum height follows the cards. An empty column does not reserve a 280px painted well.

### Edges

Backlog and Archived are the first and last tracks of one grid shared by both rows. Each edge has one horizontal label, "Backlog" or "Archived", with its count. Opening it reveals that track in both rows. The label is not rotated, and it is not repeated on the plate row.

The Archived track on the plate row stays outside the plate: a drop there still leaves the plate and archives when the task is in Deliver.

### Cards

Radius 10px. Border `#e7e5e0`. White fill. No shadow at rest. A slight shadow while dragging or hovered.

The left edge is the only priority mark: warm for High, gold for Mid, blue for Low. The Mid/High/Low chip is not on the collapsed card. Kind, due, and Today share one meta line. Today is the word "Today" in `#24548a`, on that line.

Nesting still highlights the target card with the existing blue outline.

### Plate band

The lower row sits in a band of `#f3f1ec`, inset from the page edge, with 16px padding. "Today" is a 13px label at the band's top left. "Close" is a quiet button at the top right of the same band. The columns inside the band use the shared grid tracks, so they line up with the row above without a second pair of rails.

### Title row

The project name is the only control in the title row. Force add is edited in Settings. Settings is a small text button at the far right, not beside a checkbox.

### Composers and the open card

A new parent is still typed in Backlog. A subtask field is shown on the open Input card, not under every collapsed card.

The open editor keeps the current fields and the same save behavior. Fields have 8px between them. Start and Due stay side by side. The stress control stays a 0–10 control, with the number visible, and without a long unlabeled native track as the main visual.

### Dialogs

Keep the current stacked fields, titles, and placeholders. Use the same 10px radius, hairline, and padding as a card so the dialog belongs to the page.

## Change log display

Each card has a Show Log control at the bottom. It opens one dialog. The dialog title is the task title. The body is a table of `action_log`, newest time first. Columns are Time, Field, Original, and New, taken from `timestamp`, `field_name`, `origin_state`, and `new_state`. An empty origin stays blank. A task with no rows shows an empty table message. Nothing is written when the dialog opens.

## Behavior that stays

Status keys, stage words, plate gate, scope shift, plate close, action log, parent/child drag rule, and bottom project tabs stay as they are.

## Errors

No new API errors. A failed drag still leaves status and plate membership unchanged.

## Acceptance

| ID | Revision | Criterion |
| --- | --- | --- |
| A1 | 1 | G1: at desktop width, an empty column has no full-column fill; Blocked is identifiable without a salmon field |
| A2 | 1 | G2: a collapsed card shows the title, one priority edge, and at most one meta line |
| A3 | 1 | G3: Backlog hidden or open changes both rows together, and there is one Backlog control and one Archived control |
| A4 | 1 | G4: the title row has no Force add checkbox; Close is on the plate band |
| A5 | 1 | G5: a collapsed Input card does not show an empty subtask field |

## Unresolved

D1 and D2 in `intent.md` are part of this proposal and are not confirmed. The visual restyle waits for that confirmation. The change-log dialog does not.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-10 | Show the stored `action_log` in a table dialog. Do not change how rows are written. | The log existed on the task and was not shown. The visual restyle must not change business rules. | plan.md |
