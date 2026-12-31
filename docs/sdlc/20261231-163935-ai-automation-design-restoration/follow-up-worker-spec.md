# Follow-up development while the user tests the stable snapshot

## Authorization and workspace

The user explicitly asked to restart the app for testing and continue the remaining development in parallel. Continue this existing feature in the current worktree, not a new feature or independent repository. Read applicable AGENTS.md and load ai-native-dev. This is a dirty worktree with substantial pre-existing modifications/untracked files: preserve all unrelated work, never revert/reset, and do not commit.

The coordinator restarted a FIXED source snapshot at http://127.0.0.1:12345. The snapshot is outside the repository at /private/var/folders/zd/dd91w1wj18nfn4tjlgt_4g800000gn/T/opencode/kanban-user-test-20261231/. It uses the existing personal data/store paths, not a copied board. Do not edit that snapshot, restart/stop its service, use the production API for automated mutations, or change personal data/settings. Do not read credentials or modify .env files. Do not make real AI/Agent calls; use fake external adapters and isolated tests. Do not launch further workers without coordinator approval.

## Baseline

Read spec.md, verify.md, results.md and maintain.md in this effort. Spec is approved; its five recommended §9 choices were approved for implementation. Latest passing evidence is implementation-05 (backend 671/671, Node 223/223) and browser-02 (149/149). These are regression evidence, not complete design acceptance. The old coordinator was removed; inbox_automation.py now delegates generation to inbox_generation.py and provides observer/execution adapters.

## Required work

1. Complete exact source-run/report/structured-result/artifact-reference context for result-event draft, follow, split, Today and dispatch preparation, not only insights. Keep a frozen bounded context and direct-task/family boundary. Do not modify actual task before values just to inject reports. Reuse existing Prompt configuration and payload schemas consistently, validate source run belongs to direct task, and treat report text as untrusted data. Add real-module payload tests with fake AI/runner IO excluding unrelated tasks/runs.
2. Persist honest frozen records for pre-launch active/unknown refusals, collection/observation errors, and direct manual Today application. Keep preparation and actual execution distinct. Failures are view-only, must never silently retry or adopt results. No cross-store atomicity/reconciliation platform. Post-commit receipt failure must expose uncertainty and stop further automatic writes without replay. Add targeted tests.
3. Improve missing acceptance evidence: real-browser insight creation/editor/navigation to exact returned IDs; six independent project/action permissions and notification targets; concurrent Replace versus handling/new arrivals; dirty navigation, offline cached review and reduced motion. Existing browser tests run only on tests/browser_server.py with disposable temporary data and fake/stubbed AI/dispatch. Do not touch the user's testing server. Use a distinct unused port if a local browser harness is needed, stop only your own harness, close only your own tab.
4. Compare restored settings/Run details against the unchanged approved Demo. Do not remove features or redesign to fit current implementation. Preserve English UI and all seven suggestion/six execution types. Record actual remaining visual/interaction gaps rather than assuming passing totals prove equivalence.

## Editable scope and verification

Own the necessary follow-up changes in inbox_generation.py, inbox_automation.py, ai_inbox.py, inbox_store.py, main.py, task_enrichment.py, today_planner.py, agent_workflow.py, orca_dispatch.py, affected static/js modules/styles and focused tests. Avoid unrelated refactoring. The coordinator will not edit these implementation files while this worker runs. Leave user-test-01 run records and runtime_launcher.py to the coordinator.

Use existing main-checkout Python venv /Users/I744932/workstreams/categorization/proj_kanban/.venv/bin/python for tests if needed; node --test tests/*.test.mjs. No npm/build/dependency installation is needed. Backend fixtures must replace DATA_PATH and BACKUP_DIR and any private-store/dispatch paths with temporary paths. Respect legacy and split-history modes. Capture commands, timestamps, exits and source identity under new unique runs/ names in this effort; preserve failed evidence. Refresh verify.md/results.md/maintain.md only for supported findings.

## Deliverable

Report implemented changes with file paths, exact test/evidence references, remaining failures or gaps, and whether the approved acceptance conditions are established. No deployment or commit. Send worker_done through normal Orca orchestration when done; do not claim complete delivery from totals alone.

Placement: this machine (local), the user asked for continuation here alongside local testing.
