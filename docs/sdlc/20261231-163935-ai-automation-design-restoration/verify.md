<!-- SDLC-Dir: docs/sdlc/20261231-163935-ai-automation-design-restoration -->
<!-- Branch: feature/ai-inbox-auto-plan -->
# Restoration assessment

Status: current core implementation/regression assessment; complete acceptance is partial. Updated: 2026-12-31, Asia/Shanghai.
Sources: `intent.md`, `spec.md`, `plan.md`, audit and inspected source files.

## Historical design-only review

| Goal | Assessment |
| --- | --- |
| G1 | Seven preparation types and six independent permissions specified; manual proposal/result adoption and view-only notifications preserved. |
| G2 | All 20 UI requirements mapped; Demo card/section/control/summary/footer and right-workspace records retained. Visual equivalence not tested in this round. |
| G3 | Explicit scoped preparation versus latest complete-state execution, existing API/transaction/dispatch seams, observation and publication contracts. |
| G4 | Partial drafts/Today proposals, stale checks, provenance, frozen records and cross-store uncertainty documented. No automatic replay/reconciliation proposed. |
| G5 | All 18 audit gaps mapped to concrete design and planned evidence; five proposed product details await review. |

Static review additionally confirmed Demo follow uses field-result review, insights include Scope/Deliverable/Criteria, and partial-success replacement uses at least one ready result. Existing private-store normalization rejects an empty suggestion list; allowing it is explicitly a proposed change, not assumed behavior.

## Executed checks and boundaries

- Read-only SDLC Git-policy check: effective=true. No policy mutation required/performed.
- `git status --short`: substantial pre-existing modified/untracked work present; preserved.
- Source/prototype inspection only; no new backend, Node or browser tests, no AI/Agent calls, no personal-data/configuration mutation and no service restart.
- `git diff --check`: passed for tracked changes; it does not validate newly untracked files.
- Separate document checks: all four new Markdown files passed English-authored-content and trailing-whitespace checks; all seven suggestion type identifiers and expected artifacts are present. These are document checks, not production acceptance or proof of semantic completeness.

## Residual uncertainty

Unsaved older conversation may contain additional decisions. The available Demo/Overview and retained decisions remain the evidence baseline. Timing, partial replacement, same-trigger stale ordering, simultaneous launch columns and empty type selection await review in `spec.md` §9. Post-board-commit Inbox-store failure cannot be made atomically reversible with the existing separate stores; this design deliberately exposes uncertainty rather than introducing automatic reconciliation.

## Current assessment — 2026-12-31, author review

Criteria revision: approved spec.md §§1–9 plus audit UI/ACT/GAP IDs. Runtime subject: implementation-05/logs/sources.json; browser-02/logs/sources.json. Documentation-only status updates do not invalidate runtime sources. Assessor: implementation author, not an independent reviewer. Expected conditions come from spec §8, not from test counts.

| Assessment / gap | Expected and observed finding | Exact evidence | Verdict / applicability | Remaining action |
| --- | --- | --- | --- | --- |
| A01 / GAP-01, UI-05–13 | Approved sections, cards, scope ordering, matrix, preview and footer restored; desktop/narrow samples inspected. Full visual/keyboard parity not established. | browser-02/artifacts/{desktop,narrow}-{triggers,types,execution}.png; logs/*-layout.json; tests/inbox-browser.mjs settings test in logs/dom-completed.json | inconclusive / current | Complete Demo comparison and dirty-navigation/focus acceptance. |
| A02 / GAP-02, UI-16 | History opens right workspace with seven frozen columns, not Agent dialog. | browser-02/logs/dom-completed.json, named Run details test; artifacts/run-details.png | pass / current | N/A for this specific structural criterion. |
| A03 / GAP-03, ACT-06 | Ready Today plans prepare independently without permission or launch; active/unknown launch refused. | implementation-05/logs/backend.log: test_ready_today_prepares_without_permission_and_without_launch; test_auto_launch_never_repeats_unknown_or_active_run | pass / current | Broader permission/notification combinations tracked in A18. |
| A04 / GAP-04 | Task/family event scope excludes unrelated content; exact run evidence supplied for insights. Full result context through every generator absent/unverified. | backend.log: test_follow_prepares_distinct_field_artifact_and_never_executes, test_scoped_today_uses_global_occupancy_without_other_task_text, test_run_insight_evidence_is_grounded_in_exact_report; author review inbox_generation.py and payload builders | inconclusive / current | Wire and capture exact report/artifact context for all result-event generators. |
| A05 / GAP-05, ACT-08 | Live collection triggers once with exact run ID while UI closed; result_hash now reflects parsed result. | backend.log: test_live_result_collection_delivers_exact_source_run_with_ui_closed; author review orca_dispatch.py:list_runs and inbox_automation.py:Scheduler | inconclusive / current | Real-module collector-to-Inbox test and durable observation-error handling. |
| A06 / GAP-06 | New-config GET preserves appended batches and does not call legacy notification merging. Legacy suite passes. | backend.log: test_get_does_not_merge_legacy_insights_or_replace_batches; full ai_inbox tests | pass / current | N/A for tested GET boundary. |
| A07 / GAP-07–08, UI-17–19 | Retained preparation/automatic outcomes freeze labels, changes and actual IDs; rename/delete does not reconstruct facts. Manual Today record remains missing. | backend.log: test_run_facts_survive_rename_and_item_removal; test_inbox_notifications tests; author review ai_inbox.py:freeze_operation and main.py:apply_today_plan | inconclusive / current | Record manual Today outcome and pre-launch refusal. |
| A08 / GAP-09–10, ACT-07 | Insight creation persists complete checks, source block and actual destination/created ID. Browser editor integration and deleted/renamed destination cases not fully assessed. | backend.log: test_insight_checks_source_destination_and_real_created_id; author review static/js/app.mjs:424–437 | inconclusive / current | Real-browser editor/navigation and destination-change scenarios. |
| A09 / GAP-11, ACT-03 | Stale/foreign candidate requests reject under board lock without writes; partial application retains unselected proposals; later frozen project plan stales after first write. | backend.log: test_today_stale_and_invalid_selection_reject_without_board_write, test_today_partial_application_preserves_unselected_and_other_project, test_today_earlier_project_write_stales_later_frozen_plan; node.log: frozen Inbox Today suggestions remain readable when stale | pass / current | N/A for these specified stale/partial conditions. |
| A10 / GAP-12 | Global occupied hours reduce scoped capacity without unrelated text or IDs in model input. | backend.log: test_scoped_today_uses_global_occupancy_without_other_task_text | pass / current | N/A for numerical occupancy boundary. |
| A11 / GAP-13 | Independent generator failure leaves successful draft and partial status; insights use their own bounded evidence input. | backend.log: test_partial_generation_failure_does_not_block_draft_or_replace_on_all_failure; test_run_insight_evidence_is_grounded_in_exact_report | pass / current | Additional empty-signal insight cases remain useful, not inferred from this result. |
| A12 / GAP-14, ACT-04 | Follow has separate restricted checks.next artifact and remains manual; preloaded review does not generate again. | backend.log: test_follow_prepares_distinct_field_artifact_and_never_executes; browser DOM named offline draft test | pass / current | N/A for tested distinct-artifact/offline behavior. |
| A13 / GAP-15 | Cancellation/all-failed replacement retain old content; post-commit receipt failure stops and never replays. Concurrent handling/replacement coverage remains incomplete. | backend.log: test_cancelled_staged_generation_keeps_visible_queue, test_failed_replace_retains_previous_queue_and_handled_records, test_failed_receipt_after_board_commit_never_replays_or_continues | inconclusive / current | Add concurrent handling/new-arrival and manual receipt failure tests. |
| A14 / GAP-16 | User edit during scan survives next observation; automatic writes suppress recursive task triggers. | backend.log: test_user_edit_during_scan_is_observed_on_next_tick, test_automatic_write_does_not_recursively_trigger_task_change | pass / current | N/A for tested observation origin. |
| A15 / GAP-17 | 220 open insights/artifacts survive prior result caps; frozen records remain self-contained in retained window. | backend.log: test_open_insights_and_split_artifacts_survive_legacy_retention_caps; author review inbox_store.py | pass / current | Broader retention stress is not claimed. |
| A16 / GAP-18 | Real modules plus fake external adapters exercised; full suites passed, but complete acceptance still has gaps above. | implementation-05/logs/{backend,node}.log and execution.json; browser-02/logs/dom-completed.json | inconclusive / current | Complete missing criterion-specific scenarios. |
| A17 / permission admission | Revocation after preliminary permission check prevents execution before private-store admission; settings and admission share store mutation lock. | backend.log: test_execution_admission_rechecks_permission_after_outer_check, test_disable_during_generation_prevents_write; author review ai_inbox.py:execute_job | pass / current | Already-admitted external actions are not cancelled by later disable. |
| A18 / complete delivery | All approved UI/actions/triggers/storage/outcomes have current evidence. This expected condition is not yet met. | A01–A17 and results.md remaining gaps | inconclusive / current | Finish unresolved implementation and acceptance; no deployment or complete-delivery claim. |

Evidence paths in this table abbreviate backend.log/node.log to implementation-05/logs/. Earlier failed runs remain historical with their original execution status. No current runtime failure is hidden by relabeling those runs.

Final evidence integrity: implementation-05/logs/source-freshness.json reports no runtime source changes after the passing suites; logs/static-check.json records git diff --check exit 0. Browser cleanup is confirmed in browser-02/logs/cleanup.json: only isolated PID 60840 was sent SIGTERM and the owned tab close command exited 0. No production restart.
