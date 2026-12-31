# Isolated browser results 02

Execution: DOM checks succeeded, 149/149. Exact completed export: logs/dom-completed.json; command/time/exit: logs/dom-completed-command.json. The earlier logs/dom-results.json is an incomplete observation before the suite finished, not a test failure.

Visual samples: artifacts/desktop-{triggers,types,execution}.png, narrow equivalents, desktop/narrow-execution-lower.png and run-details.png. Actual screenshot/navigation/viewport commands: logs/visual-commands.json and run-details-commands.json; per-action outputs remain in logs/. Focus probes are in logs/{desktop,narrow}-focus-position.json. A History click while Inbox was collapsed after viewport resizing was refused as invisible; opening Inbox then clicking History succeeded without mutation.

Author assessment: restored section names, trigger/suggestion cards, six-column execution matrix, Current draft, right-workspace Run details and fixed save/discard footer are present. At 390px bodyWidth=390; matrix scroll is contained. Sampled destination-control bottom is above footer top at both tested sizes. Narrow settings uses its own scroll container; initial screenshot does not show all offscreen content. No claim of exhaustive keyboard or pixel-equivalent Demo acceptance.

Server: isolated tests/browser_server.py, 127.0.0.1:12358, PID in logs/server.pid; no remote pod or production restart. Temporary board only, no real AI/Agent calls. Cleanup: logs/cleanup.json. Complete design acceptance remains partial as assessed in ../../verify.md.
