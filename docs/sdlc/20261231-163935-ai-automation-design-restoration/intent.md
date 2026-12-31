<!-- SDLC-Dir: docs/sdlc/20261231-163935-ai-automation-design-restoration -->
<!-- Branch: feature/ai-inbox-auto-plan -->
# Intent: restore the approved AI automation design

Status: implementation and isolated verification in progress. Updated: 2026-12-31, Asia/Shanghai.

## Problem and authorization

The existing implementation did not establish equivalence with the approved Demo. Prior passing test totals did not cover important interaction, generation, scope, provenance and historical-record contracts. The user first authorized analysis/design, then approved the design and explicitly authorized coding in the conversation. Implementation and isolated verification in the current worktree are authorized; deployment, production restart and commits are not.

Sources: [design audit](../../ai-automation-design-audit.md), [Demo behavior](../../prototypes/ai-automation-demo.md), Demo HTML/MJS, Overview, retained conversation decisions, `CONTEXT.md`, and existing task enrichment, Today and dispatch contracts. Unsaved earlier discussion cannot be recovered completely; these are the available evidence baseline, not a verbatim reconstruction.

## Goals and acceptance

| Goal | Acceptance for this design round |
| --- | --- |
| G1 Preserve approved product behavior | Specify seven preparation types, six independent execution permissions, manual result adoption and independent view-only notifications without removing Demo features. |
| G2 Restore interface fidelity | Map all 20 audit UI requirements to exact settings, Inbox, review and Run details behavior. |
| G3 Make the complete chain explicit | Define triggers, scoped inputs, generation, authorization, existing mutation/dispatch seams, private publication, history and outcomes. |
| G4 Protect human work and evidence | Specify stale/partial/failure semantics, source/destination provenance, immutable historical facts and non-destructive replacement. |
| G5 Make implementation reviewable | Map all 18 audit gaps to proposed changes and isolated acceptance evidence; distinguish proposals from confirmed decisions. |

Task type: design restoration within the current worktree, not a new feature dispatch.
Results gate: criterion-level design and implementation assessment, not suite totals. Runtime acceptance must cite isolated evidence and unresolved gaps.

## Scope and non-goals

Produce intent, specification, implementation order, implementation and isolated verification evidence. Preserve the existing audit and approved prototypes unchanged. No personal board/configuration changes, production service restart or real AI/Agent calls. Do not discard pre-existing modified/untracked work.

Do not introduce budgets, policy versions, parent jobs, receipt/reconciliation systems, recurring reminders, terminal resumption or a second orchestration platform. Reuse current board transactions, AI settings/prompts, dispatch plans/ledger, result review and popup interfaces.

## Assumptions, security and open decisions

- English UI chrome and new durable documents; original personal content retains existing language behavior.
- Automation and write permissions remain off by default. Suggested content is untrusted input and cannot authorize execution or select an arbitrary write target.
- Generation is permission-independent; automatic execution rechecks current enablement and the exact target-project/action cell.
- Existing-task requirement proposals and Agent-result adoption remain manual.
- The approved implementation uses the specification's recommended timing, partial replacement, same-trigger frozen ordering, independent launch columns and empty-type-selection details; see the Decision Log.
- Tests must use temporary board/history/backup/private-store paths and fake AI/runner adapters. Real validation, storage and UI modules remain in the chain.

## Decision Log

| Date | What changed | Why | Downstream artifacts touched |
| --- | --- | --- | --- |
| 2026-12-31 | Continued from approved design into authorized coding and isolated verification. Adopted the five recommended details in spec §9. | Explicit user approval and coding authorization in the conversation. | spec.md, plan.md, verify.md, results.md, runs/ |
