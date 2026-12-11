<!-- SDLC-Dir: 20261210-213800-task-editor -->
<!-- Branch: main -->

# Maintain: enlarged task editor

Updated: 2026-12-10 21:45 Asia/Shanghai.

## Coverage

G1 and G2 are implemented in `main.py` and `static/index.html`. Checks are in `verify.md`. This is development completion of the local board. It is not a measured research result, a review approval, or a deployment.

The quiet-board restyle in `20261210-212900-board-visual` is still a separate proposal.

## Limits

- Prose answers, including Scope and notes, accept up to 4000 characters. Class, Check, and When stay at 200.
- A ticket link must be http or https, at most 500 characters. An empty value is allowed.
- Plate membership, column gates, and the action log rules are unchanged. A ticket edit is one `ticket_url` row.

## Next

Use the board. A later visual restyle should start from `20261210-212900-board-visual` and leave this editor path in place.
