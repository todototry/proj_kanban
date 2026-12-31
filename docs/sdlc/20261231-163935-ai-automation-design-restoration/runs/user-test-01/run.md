# Stable user test service

Status: running for user testing. Date: 2026-12-31. Purpose: explicitly requested restart for user testing while follow-up development continues.

The user authorized restarting the service and continuing development in parallel. Serve a fixed copy of the currently verified source at http://127.0.0.1:12345, with no reload. Keep the existing DATA_PATH, BACKUP_DIR, private stores and AI/Prompt configuration. Do not copy/reset personal data or alter automation switches. All observed automatic switches were false before restart.

Snapshot: /private/var/folders/zd/dd91w1wj18nfn4tjlgt_4g800000gn/T/opencode/kanban-user-test-20261231/. Source hashes, exact commands/PID and readiness checks are in logs/. No AI/Agent actions are used for smoke checks. This service is intentionally retained for the user's testing, unlike the disposable browser harness. Subsequent development must not modify the snapshot or restart it automatically.

Results: results.md. Source code remains uncommitted; personal board testing by the user may produce normal user-authorized changes.

The original confirmed Uvicorn PID 13231 was stopped gracefully. Fixed-snapshot server PID 5184 completed application startup and is listening only on 127.0.0.1:12345; logs/server.log contains startup evidence. No automatic switches were changed and no AI/Agent action was invoked as a smoke check. Refresh existing browser tabs to load the content-versioned module graph.

Follow-up development was started in an Orca worker in the current worktree, with exclusive implementation-file ownership and the constraints in ../../follow-up-worker-spec.md. Run ID run_9cc69bf63af3, task ID task_cd67a468b436, dispatch ID ctx_2940cc7ab981; the worker must not edit the snapshot, restart the testing service or mutate personal state. Orca reports completion asynchronously.
