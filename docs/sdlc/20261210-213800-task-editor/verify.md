<!-- SDLC-Dir: 20261210-213800-task-editor -->
<!-- Branch: main -->

# Verification: enlarged task editor

- Checked source: working tree on `main`
- Context / checked at: local server `127.0.0.1:12345`, 2026-12-10 21:43 Asia/Shanghai
- Reviewer: implementing agent. No independent review.

| Criterion / check | Command or review source | Observed result | Verdict | Evidence / limits |
|---|---|---|---|---|
| A1 two-line Scope | `PATCH` checks `scope` = `line one\nline two`, then open the card | API stored both lines. Dialog Scope control was a `textarea`, value `line one\nline two`, height 95px. After Close, the stored value was still both lines. | pass | Temporary task `t_7f66cfc3`, then deleted |
| A2 https ticket | `PATCH` `ticket_url` `https://jira.example/browse/ABC-1` | 200. `action_log` row `ticket_url`, origin empty, new state that URL, timestamp `2026-12-10 21:43` | pass | |
| A2 script URL | `PATCH` `ticket_url` `javascript:alert(1)` | 422 `Ticket must be an http or https link` | pass | |
| A3 card link | browser on Me, after the dialog was closed | Collapsed card showed a Ticket link, `target=_blank`, `rel=noopener`. Click opened a new tab and the editor dialog stayed closed (`open: false`). | pass | The click used `#stay` so the new tab stayed on this app. The stored href before that change was the https URL. |
| Dialog width | `getBoundingClientRect` at a 1280px viewport | Dialog width 840 | pass | At the narrow embedded viewport it was 368, which is `100vw - 32px` |
| Me task unchanged | `data.json` after cleanup | `t7` title `晚饭后出门走二十分钟`, status `todo`, challenge, stress 2, no `sort_order`, no `ticket_url` | pass | The move into Input had written `sort_order: 0`; it was removed |

## Key findings and unresolved work

The board stays the overview. Opening a card mounts the editor in `#detail`. Close, and the dialog `close` event, save through the same path. Escape and a backdrop click use that native close event; the button was the path exercised in the browser.

The temporary task and its log are gone. CPS still has 18 tasks. Device emulation was cleared and the browser was unlocked.
