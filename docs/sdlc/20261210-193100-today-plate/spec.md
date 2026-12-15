<!-- SDLC-Dir: 20261210-193100-today-plate -->
<!-- Branch: not-a-git-repository -->

# Spec: today plate and stage checks

Updated: 2026-12-10 19:31 Asia/Shanghai. Status: current.
Intent: `intent.md`. Source revision: `docs/today-plate.md` as of 2026-12-10 19:27.

## Behavior

The page has two aligned rows. The upper row lists every task. The lower row, Today Plate, lists references to tasks chosen for today. Both rows use Backlog, Input, In progress, Blocked, and Deliver. Archived is only a rail on the upper row.

A drop inside the plate keeps or adds the reference. A drop outside the plate removes it. A drop on a column sets that status when the move is legal. Deliver on the plate, dropped on the upper Archived rail, leaves the plate and archives in one step. If the status move is rejected, the task stays in its column and stays on the plate.

Only a level-1 task can enter the plate. Children follow the parent and are drawn under it. Deleting a plated task removes its reference.

### Stage words

| Column | Words | Answer |
| --- | --- | --- |
| Backlog | Pain, Keep | text; required before leaving Backlog |
| Input | Class, Scope, Done, Time, Who | Class is idea, suggestion, or decided work; others text |
| In progress | Ship, Find, Risk | text |
| Blocked | Stuck, Wait, When | When is `YYYY-MM-DD`; others text |
| Deliver | Check, Sent, Fit, Next | Check is yes or no; others text |

Forward into a column requires that column's answers. Backward does not. Archived has no words. The same task already on the plate does not get the plate questions again.

### Plate gate

Asked once when a task enters the plate. Fit and Conflict are yes or no. Start is one line. Refusal: Fit is no, Conflict is yes, or Start is empty. Cancel does not enter. Force-add is a setting, also toggled at the top of the page. There is no capacity limit. Answers are stored on that plate entry, not on the task. Leaving and entering again creates a new entry and asks again. A closed plate must be opened before a new entry.

### Scope shift

Editing Scope when automatic mode is on, or pressing Scope changed, asks Change (text), Trade (delay, cut scope, or add resource), and Confirm (text). The answers append to the task. They do not block a column change. A plated task highlights that it has a shift.

### Plate close

Close Today Plate stores Agree, Open, and Watch on the plate timeline, deactivates today's entries, and closes the plate. Cards are not locked. The plate can be opened again the same day, empty.

### Action log

A real change to a task field inserts one row at the front: `field_name`, `origin_state`, `new_state`, `timestamp`. Equal values are not logged. Create uses an empty origin. Scope-shift answers are task rows. Plate answers and the daily close are not.

### Settings

`plate_check`, `plate_force`, `scope_auto`, `gate_mode` (`required` or `hover`). Hover mode still enforces adjacent moves and the archive rule, and does not require the words.

## Errors

Illegal column jump: 400 `Move to the next column`. Empty required word: 400 `Answer this column before entering it` or `Answer this column before leaving it`. Archive from a non-Deliver task: 400 `Only a Deliver task can be archived`. Child onto the plate: 400 `Only a top-level task can enter the plate`. Enter while closed: 400 `Open the plate first`. Failed plate gate: 400 `Answer the plate check`.

## Data

Task `checks` uses the new keys and may still hold older keys. Task `action_log` and `scope_shifts` are lists. Project `plate` holds `closed`, `entries`, and `reviews`. Document `settings` holds the four switches.

## Acceptance

| ID | Revision | Criterion |
| --- | --- | --- |
| A1 | 1 | G1 gates and answer types reject a bad move and accept a filled one |
| A2 | 1 | G2 combined leave and archive from Deliver succeeds; a rejected move changes neither status nor plate |
| A3 | 1 | G3 plate refusal, force-add, scope append, and close clear the plate |
| A4 | 1 | G4 a status change writes one action-log row and does not write a reason |
