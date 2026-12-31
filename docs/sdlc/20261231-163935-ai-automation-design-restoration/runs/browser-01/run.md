# Isolated DOM and settings checks

Status: finished, DOM checks passed; test server stopped before browser-02. Date: 2026-12-31, Asia/Shanghai. Stage: verification.
Subject: dirty current restoration worktree. Criteria: spec §2 and audit UI-01–20.

Use repository `tests/browser_server.py --port 12358` with its temporary board, history, backups and private store. This is the local-only DOM test harness, not the personal board/service; no real AI/Agent actions are requested. Browser: an owned background Orca tab. Test URL: `http://127.0.0.1:12358/__tests__`.

Service log/PID: `logs/server.log`, `logs/server.pid`; browser outputs/screenshots retained under this run. Stop only this test process and close only the owned tab after verification. Exact browser commands and observations are captured in this record as execution proceeds. Source identity: subsequent final regression run plus run-local browser test source hashes. Results: `results.md`.
