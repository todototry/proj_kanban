import test from "node:test";
import assert from "node:assert/strict";

import {
  INBOX_TABS, SNOOZE_OPTIONS, buildInboxView, buildDraftView, buildPlanView, itemView,
  inboxTabs, filterInboxItems, inboxStatusView, planApprovalPayload, activityLabel,
  applyDraftToStore, applySplitToStore, createTaskFromIdea, buildSplitView,
  rowActionLabel, doneNote, stateLabel, severityLabel, openInboxItem, createInboxApi,
  pendingSuggestionCount, inboxRunRows,
} from "../static/js/inbox.mjs";

const now = "2026-01-10T10:00:00+08:00";

test("execution notifications route to view-only destinations with locator context", () => {
  for (const [type, label, handler] of [["view_task", "View task", "onOpenTask"], ["view_subtasks", "View subtasks", "onOpenTask"],
    ["view_today", "View Today", "onViewToday"], ["view_run", "View run", "onOpenRun"], ["view_execution", "View details", "onViewExecution"]]) {
    const item = itemView({ id: "notice", kind: "execution_notification", task_id: "t1", project_id: "p1", run_id: type === "view_run" ? "r1" : null,
      action: { type, label, tier: "read_only" }, focus: { fields: ["title"], task_ids: ["child-1"] } });
    const calls = [];
    const handlers = Object.fromEntries(["onOpenTask", "onViewToday", "onOpenRun", "onViewExecution", "onOpenIdea", "onOpenLaunch", "onError"].map((name) => [name, (...args) => calls.push([name, ...args])]));
    openInboxItem(item, null, handlers);
    assert.equal(rowActionLabel(item), label);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], handler);
    if (handler === "onOpenTask") assert.deepEqual(calls[0][2].notificationFocus, { fields: ["title"], task_ids: ["child-1"], subtasks: type === "view_subtasks" });
    if (handler === "onOpenRun") assert.deepEqual(calls[0][2], { view: "run", notificationFocus: true });
  }
});

test("refresh pending count excludes execution notifications", () => {
  assert.equal(pendingSuggestionCount({ items: [{ state: "open", kind: "execution_notification" }, { state: "done", kind: "task" }, { kind: "task" }] }), 1);
});

test("run details have seven columns and actual execution scope", () => {
  const rows = inboxRunRows({ runs: [{ id: "inboxrun_1", kind: "apply_split", trigger: "auto", started_at: now, record: { project: "Project", action_type: "Create subtasks", action_scope: "child-1, child-2", changes: "Created 2 subtasks", automatic: true } }], items: [{
    inbox_run_id: "inboxrun_1", project_name: "Project", impact: { scope: "child-1, child-2" },
    execution: { action_type: "Create subtasks", changes: "Created 2 subtasks", automatic: true },
  }] });
  assert.deepEqual(rows[0], [now, "Automatic", "Project", "Create subtasks", "child-1, child-2", "Created 2 subtasks", "Yes"]);
});
const projection = {
  schema_version: 1,
  generated_at: now,
  trigger: "manual",
  scan: {
    status: "succeeded",
    ai: { requested: true, status: "succeeded", enriched: 2, error: null },
    error: null,
  },
  settings: { background_scan_enabled: false, scan_interval_minutes: 15, ai_scan_enabled: true, auto_prepare_agent: false },
  summary: { open: 2, ignored: 1, snoozed: 1, done: 1, urgent: 1, ready: 1, failed: 0, running: 0, item_count: 5 },
  warnings: ["One warning"],
  items: [
    {
      id: "item-1", key: "task:t1", kind: "task", title: "Ship shadow validation", project_id: "p1", project_name: "Migration",
      task_id: "t1", milestone_id: null, status: "in_progress", in_today: true, parent_id: null,
      severity: "urgent", state: "open", why_now: "Overdue 2d · Matches cares “shadow”", next_step: "Prepare a plan focused on comparing outputs.",
      why_now_source: "ai", evidence: ["Overdue 2d", "High priority"], impact: { scope: "Top-level task · in Today" },
      action: { type: "prepare_plan", label: "Prepare Agent plan", tier: "prepare_plan", eligible: true, requires_approval: false, hint: "" },
      actions: [
        { type: "prepare_plan", label: "Prepare Agent plan", tier: "prepare_plan", eligible: true },
        { type: "draft", label: "Generate review draft", tier: "draft", eligible: true },
        { type: "open_task", label: "Open task", tier: "read_only", eligible: true },
        { type: "open_today_planner", label: "Open Today Planner", tier: "read_only", eligible: true },
      ],
      result: {
        draft: {
          id: "draft-1", state: "pending", summary: "Clarify scope",
          changes: [{ field: "checks.scope", before: "Old", after: "New scope", reason: "Clearer", kind: "evidence" }],
          questions: ["Which environment?"], stale: false,
        },
        plan: {
          plan_id: "plan-task-t1-abc", state: "prepared", prompt_hash: "ph", input_hash: "ih",
          agent: { id: "opencode2", model: "gpt" }, template_label: "Start development", branch: "task/ship-shadow-validation-t1",
          target: { name: "Service" }, worktree_path: "/repo/.worktrees/task/ship", warnings: ["Worktree ignored"],
          detail: { prompt: "Complete prompt text", prompt_hash: "ph", input_hash: "ih", agent: { id: "opencode2", model: "gpt" } },
          stale: false,
        },
      },
      run: null, snoozed_until: null, ready: true,
      maturity: { level: "ready_to_start", label: "Ready to start", score: 90, missing: [], checklist: [], reason: "Definition complete." },
    },
    {
      id: "item-2", key: "task:t2", kind: "task", title: "Waiting access", project_id: "p1", project_name: "Migration",
      task_id: "t2", status: "blocked", parent_id: "t1", severity: "high", state: "open", in_today: false,
      why_now: "Blocked 5d", next_step: "Generate a reviewable AI draft.", why_now_source: "deterministic",
      evidence: ["Blocked 5d"], impact: { scope: "Subtask of “Ship shadow validation”" },
      action: { type: "draft", label: "Generate review draft", tier: "draft", eligible: true },
      actions: [
        { type: "draft", label: "Generate review draft", tier: "draft", eligible: true },
        { type: "open_task", label: "Open task", tier: "read_only", eligible: true },
      ],
      result: { draft: null, plan: null },
      run: { id: "run-1", status: "failed", kind: "draft", trigger: "manual", error: { code: "proxy_offline", message: "Proxy offline." }, started_at: now },
      snoozed_until: null,
    },
    {
      id: "item-3", key: "milestone:p1:m1", kind: "milestone", title: "Release gate", project_id: "p1", project_name: "Migration",
      milestone_id: "m1", status: "milestone", severity: "high", state: "snoozed", snoozed_until: "2026-01-11T10:00:00+08:00",
      why_now: "Milestone overdue 1d", next_step: "Review milestone.", evidence: ["Milestone overdue 1d"], impact: { scope: "Project milestone" },
      action: { type: "open_milestone", label: "Open milestone", tier: "read_only", eligible: true },
      actions: [{ type: "open_milestone", label: "Open milestone", tier: "read_only", eligible: true }],
      result: { draft: null, plan: null }, run: null,
    },
    {
      id: "item-4", key: "task:t4", kind: "task", title: "Ignored task", project_id: "p1", project_name: "Migration",
      task_id: "t4", status: "defining", severity: "normal", state: "ignored", why_now: "Stale", next_step: "Draft",
      evidence: ["Stale"], impact: { scope: "Top-level task" }, action: { type: "draft", label: "Generate review draft", tier: "draft", eligible: true },
      actions: [{ type: "draft", label: "Generate review draft", tier: "draft", eligible: true }], result: { draft: null, plan: null }, run: null,
    },
    {
      id: "item-5", key: "task:t5", kind: "task", title: "Applied task", project_id: "p1", project_name: "Migration",
      task_id: "t5", status: "defining", severity: "normal", state: "done", why_now: "Stale", next_step: "Draft",
      evidence: ["Stale"], impact: { scope: "Top-level task" }, action: { type: "draft", label: "Generate review draft", tier: "draft", eligible: true },
      actions: [{ type: "draft", label: "Generate review draft", tier: "draft", eligible: true }],
      result: { draft: { id: "draft-5", state: "applied", changes: [], applied_fields: ["checks.scope"] }, plan: null }, run: null,
    },
  ],
  activity: [
    { id: "a2", at: now, action: "plan_approved", detail: "run run-1 (launched)", actor: "local-user" },
    { id: "a1", at: now, action: "scan_completed", detail: "5 item(s) · AI succeeded", actor: "local-user" },
  ],
};

test("inbox tabs and filtering cover open, later, ignored, done and activity", () => {
  assert.deepEqual(INBOX_TABS.map((tab) => tab.id), ["open", "later", "ignored", "done", "activity"]);
  const tabs = inboxTabs(projection);
  assert.equal(tabs.find((tab) => tab.id === "open").count, 2);
  assert.equal(tabs.find((tab) => tab.id === "ready"), undefined);
  assert.equal(tabs.find((tab) => tab.id === "later").count, 1);
  assert.equal(tabs.find((tab) => tab.id === "ignored").count, 1);
  assert.equal(tabs.find((tab) => tab.id === "done").count, 1);
  assert.equal(tabs.find((tab) => tab.id === "activity").count, 2);
  assert.deepEqual(filterInboxItems(projection, "open").map((item) => item.id), ["item-1", "item-2"]);
  assert.deepEqual(filterInboxItems(projection, "ready").map((item) => item.id), ["item-1"]);
  assert.deepEqual(filterInboxItems(projection, "later").map((item) => item.id), ["item-3"]);
  const view = buildInboxView(projection, "activity");
  assert.equal(view.activeTab, "activity");
  assert.equal(view.activity.length, 2);
  assert.equal(activityLabel(view.activity[0]), "Plan launched");
  assert.equal(activityLabel({ action: "unknown_action" }), "unknown_action");
  const fallback = buildInboxView(projection, "missing-tab");
  assert.equal(fallback.activeTab, "open");
  assert.equal(fallback.items.length, 2);
});

test("status view distinguishes scanning, AI enrichment, failure and stale warnings", () => {
  const ok = inboxStatusView(projection);
  assert.equal(ok.status, "succeeded");
  assert.equal(ok.running, false);
  assert.equal(ok.failed, false);
  assert.equal(ok.label, "Updated");
  assert.equal(ok.aiEnriched, 2);
  assert.deepEqual(ok.warnings, ["One warning"]);
  const running = inboxStatusView({ ...projection, scan: { ...projection.scan, status: "running" } });
  assert.equal(running.running, true);
  assert.equal(running.label, "Scanning…");
  const failed = inboxStatusView({
    ...projection,
    scan: { status: "failed", error: { code: "proxy_offline", message: "Proxy offline." }, ai: { requested: true, status: "failed", enriched: 0, error: { message: "Proxy offline." } } },
  });
  assert.equal(failed.failed, true);
  assert.equal(failed.errorMessage, "Proxy offline.");
  const never = inboxStatusView({ generated_at: null, scan: { status: "never", ai: { requested: false, status: "skipped" } } });
  assert.equal(never.label, "Not scanned");
});

test("item view exposes evidence, impact, action tiers, draft and prepared plan details", () => {
  const first = itemView(projection.items[0]);
  assert.equal(first.title, "Ship shadow validation");
  assert.equal(first.severityLabel, "Urgent");
  assert.equal(first.impactScope, "Top-level task · in Today");
  assert.equal(first.whyNowSource, "ai");
  assert.equal(first.primary.type, "prepare_plan");
  assert.equal(first.primary.tier, "prepare_plan");
  assert.deepEqual(first.secondary.map((entry) => entry.type), ["draft", "open_task", "open_today_planner"]);
  assert.equal(first.draft.changes[0].label, "Scope");
  assert.equal(first.draft.canApply, true);
  assert.equal(first.draft.canDiscard, true);
  assert.equal(first.plan.canApprove, true);
  assert.equal(first.plan.agentLabel, "opencode2 · gpt");
  assert.equal(first.plan.templateLabel, "Start development");
  assert.equal(first.plan.branch, "task/ship-shadow-validation-t1");
  assert.equal(first.plan.prompt, "Complete prompt text");
  assert.equal(first.inToday, true);
  assert.equal(first.ready, true);
  assert.equal(first.maturityLabel, "Ready to start");
  assert.equal(first.maturityLevel, "ready_to_start");

  const failed = itemView(projection.items[1]);
  assert.equal(failed.failed, true);
  assert.equal(failed.runError, "Proxy offline.");
  assert.equal(failed.primary.type, "draft");
  assert.match(failed.runError, /Proxy offline/);
  assert.equal(failed.primary.label, "Generate review draft");
  assert.equal(severityLabel("high"), "High");
  assert.equal(stateLabel({ state: "snoozed" }), "Later");

  const staleDraft = buildDraftView({ changes: [{ field: "checks.scope", before: "a", after: "b" }], state: "pending", stale: true });
  assert.equal(staleDraft.canApply, false);
  assert.equal(staleDraft.stale, true);
  assert.equal(buildDraftView(null), null);

  const stalePlan = buildPlanView({ plan_id: "plan-1", prompt_hash: "p", input_hash: "i", state: "prepared", stale: true, detail: { prompt: "x" } });
  assert.equal(stalePlan.canApprove, false);
  assert.equal(stalePlan.stale, true);
  const missingPlan = buildPlanView({ plan_id: "plan-1", state: "prepared" });
  assert.equal(missingPlan.canApprove, false);
  assert.match(missingPlan.detailError, /unavailable/);
  assert.equal(buildPlanView(null), null);
});

test("plan approval payload binds exact frozen hashes and explicit confirmation", () => {
  const plan = projection.items[0].result.plan;
  assert.deepEqual(planApprovalPayload(plan), {
    plan_id: "plan-task-t1-abc", prompt_hash: "ph", input_hash: "ih", confirm: true,
  });
  assert.equal(planApprovalPayload({ detail: { id: "plan-2", prompt_hash: "p2", input_hash: "i2" } }).plan_id, "plan-2");
});

test("draft apply routes through the serialized store mutation queue", async () => {
  const calls = [];
  const store = {
    mutate(path, options) {
      calls.push({ path, options });
      return Promise.resolve({ projects: [] });
    },
  };
  await applyDraftToStore(store, "item-1");
  await applyDraftToStore(store, "item-1", ["checks.scope"]);
  assert.equal(calls[0].path, "/api/inbox/items/item-1/apply-draft");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(calls[0].options.body, {});
  assert.deepEqual(calls[1].options.body, { fields: ["checks.scope"] });
  assert.throws(() => applyDraftToStore(null, "item-1"), /store is unavailable/);
});

test("split proposal view shows ready subtasks and stale guards", () => {
  const ready = buildSplitView({
    id: "split-1", state: "pending", status: "ready", summary: "Two parts",
    subtasks: [{ title: "Part A", description: "First", checks: { pain: "p" }, rationale: "Do first" }],
    gaps: [], questions: [],
  });
  assert.equal(ready.canApply, true);
  assert.equal(ready.subtasks[0].title, "Part A");
  assert.match(ready.subtasks[0].checks.pain, /p/);
  const needs = buildSplitView({ status: "needs_definition", state: "pending", stale: false, gaps: [{ field: "checks.scope", note: "Missing", draft: "d" }] });
  assert.equal(needs.canApply, false);
  assert.equal(needs.canShowDefinition, true);
  assert.equal(needs.gaps.length, 1);
  const stale = buildSplitView({ status: "ready", state: "pending", stale: true, subtasks: [{ title: "A" }] });
  assert.equal(stale.canApply, false);
  assert.equal(stale.stale, true);
  assert.equal(buildSplitView(null), null);
});

test("split apply and idea task creation use serialized store mutations with confirmation", async () => {
  const calls = [];
  const store = { mutate(path, options) { calls.push({ path, options }); return Promise.resolve({ projects: [] }); } };
  await applySplitToStore(store, "item-5");
  await createTaskFromIdea(store, "idea-1");
  assert.equal(calls[0].path, "/api/inbox/items/item-5/apply-split");
  assert.deepEqual(calls[0].options.body, { confirm: true });
  assert.equal(calls[1].path, "/api/inbox/items/idea-1/create-task");
  assert.deepEqual(calls[1].options.body, { confirm: true });
  assert.throws(() => applySplitToStore(null, "x"), /store is unavailable/);
});

test("launcher rows pick one primary action and done notes summarize handled items", () => {
  const draftItem = itemView(projection.items[0]);
  assert.equal(rowActionLabel(draftItem), "Review plan");
  const idea = itemView({ id: "idea", kind: "idea", title: "Idea", repeat: false, action: { type: "create_task" }, result: {} });
  assert.equal(rowActionLabel(idea), "Create task");
  assert.equal(rowActionLabel({ primary: { type: "draft" }, draft: { state: "pending", stale: false } }), "Review draft");
  assert.equal(rowActionLabel({ primary: { type: "draft" }, draft: null }), "Open task");
  assert.equal(rowActionLabel({ primary: { type: "split_plan" }, split: null }), "Open task");
  assert.equal(doneNote({ plan: { state: "launched", runId: "run-1" } }), "Launched · run-1");
  assert.equal(doneNote({ draft: { state: "applied", changes: [{}, {}], appliedFields: ["title"] } }), "Applied 1 field(s)");
  assert.equal(doneNote({ createdTask: { task_id: "t9" } }), "Created task t9");
});

test("snooze presets are bounded user choices", () => {
  assert.deepEqual(SNOOZE_OPTIONS.map((option) => option.hours), [4, 24, 72]);
});

function launch(item, state = projection) {
  const calls = [];
  const handlers = Object.fromEntries(["onOpenTask", "onOpenLaunch", "onOpenTodayPlan", "onOpenTodayPlanner", "onOpenRun", "onOpenIdea", "onOpenMilestone", "onEditCares", "onError"].map((name) => [name, (...args) => calls.push({ name, args })]));
  openInboxItem(itemView(item), state, handlers);
  return calls[0];
}

test("launcher label and navigation use the same fresh artifact precedence", () => {
  const item = structuredClone(projection.items[0]);
  item.action.type = "draft";
  assert.equal(launch(item).name, "onOpenLaunch");
  assert.equal(launch(item).args[1].preparedPlan.prompt, "Complete prompt text");
  item.result.plan.stale = true;
  item.result.split = { state: "pending", status: "ready", request_id: "req", task_id: "t1", subtasks: [{ title: "Child" }] };
  assert.equal(rowActionLabel(itemView(item)), "Review draft");
  assert.equal(launch(item).args[1].inboxDraft.changes[0].after, "New scope");
  item.result.draft.stale = true;
  assert.equal(rowActionLabel(itemView(item)), "Review split");
  assert.equal(launch(item).args[1].inboxSplit.request_id, "req");
  item.result.split.stale = true;
  assert.equal(rowActionLabel(itemView(item)), "Open task");
  assert.deepEqual(launch(item), { name: "onOpenTask", args: ["t1"] });
});

test("missing plan details never masquerade as a preloaded review", () => {
  const item = structuredClone(projection.items[0]);
  delete item.result.draft;
  delete item.result.plan.detail;
  assert.equal(rowActionLabel(itemView(item)), "Launch agent");
  assert.equal(launch(item).args[1].preparedPlan, null);
});

test("Today cached plan opens preloaded; stale or malformed cache opens explicit planner", () => {
  const item = { id: "today", kind: "today_plan", action: { type: "open_today_plan" } };
  const plan = { schema_version: 2, candidates: [] };
  assert.deepEqual(launch(item, { today_plan: { result: plan, stale: false } }), { name: "onOpenTodayPlan", args: [plan] });
  assert.equal(launch(item, { today_plan: { result: plan, stale: true } }).name, "onOpenTodayPlanner");
  assert.equal(launch(item, { today_plan: { result: {} } }).name, "onOpenTodayPlanner");
  const capacity = { id: "capacity", kind: "capacity", action: { type: "open_today_planner" } };
  const projection = { today_plan: { result: plan, stale: false } };
  assert.equal(rowActionLabel(itemView(capacity), projection), "Review plan");
  assert.deepEqual(launch(capacity, projection), { name: "onOpenTodayPlan", args: [plan] });
});

test("run failures open run detail, while saved results open Result review", () => {
  const item = { kind: "run_review", run_id: "run-2", source: { signals: [{ code: "run_failed" }] }, action: { type: "open_run_review" } };
  assert.deepEqual(launch(item).args, ["run-2", { view: "run" }]);
  item.source.signals[0].code = "run_result_pending";
  assert.deepEqual(launch(item).args, ["run-2", { view: "review" }]);
});

test("frozen Inbox Today suggestions remain readable when stale", () => {
  const plan = { schema_version: 2, candidates: [{ task_id: "task-1" }], inbox_item_id: "today-1" };
  const item = { id: "today-1", kind: "today_plan", action: { type: "open_today_plan" }, today_plan: plan, today_stale: true };
  assert.deepEqual(launch(item), { name: "onOpenTodayPlan", args: [{ ...plan, inbox_stale: true }] });
});

test("completion preserves selected field outcomes without inventing applied fields", async () => {
  const calls = [];
  const api = createInboxApi(async (path, options) => calls.push({ path, options }));
  await api.complete("item-1", "draft", "Applied 1 field(s)", ["title"]);
  assert.deepEqual(calls[0].options.body, { kind: "draft", detail: "Applied 1 field(s)", fields: ["title"] });
  assert.equal(doneNote(itemView({ completion_note: "Added 2 item(s) to Today" })), "Added 2 item(s) to Today");
});
