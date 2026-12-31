import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createStore } from "../static/js/api.mjs";
import { planToday } from "../static/js/ai-api.mjs";
import { caresEntryView, caresState, createCaresEditor, readsSummary, caresHistoryView, CARES_HISTORY_FILTER } from "../static/js/cares.mjs";
import {
  planBadgeView, planMemoryNote, staleBannerText, defaultCheckedKeys,
  buildPlanView, buildApplyItems, applyPlanSelection, sourceLabel, urgentReminder, formatSuggestedHours,
  groupPlanEntries, planCategory, PLAN_CATEGORIES,
} from "../static/js/today-planner.mjs";

const now = new Date("2026-01-10T10:00:00+08:00");
const plan = {
  schema_version: 2,
  request_id: "req-1",
  prompt_version: "today-plan-v7",
  state_revision: "rev1",
  cares: { present: true, text: "想把影子验证跑通，但权限申请拖太久", updated_at: "2026-01-09T09:00:00+08:00", stale: false, stale_days: 1 },
  board: { projects: 3, open_tasks: 27, subtasks: 9, today_used: 1.0, daily_bandwidth: 6.0, remaining: 5.0, missing_hours: 0, today_entries: [] },
  reads: { cares: ["ship shadow validation"], worries: ["slow access"], hopes: ["first comparison Monday"], open_questions: [] },
  urgent: [
    { task_id: "u1", project_id: "p2", project_name: "Outbreak API", title: "Reply to platform", status: "delivering", priority: 1, deadline: "2026-01-12", parent_id: null, evidence: "Waiting acceptance 4d", hours: 1, reason: "Waiting acceptance 4d.", source: { type: "board_signal", evidence: "Waiting acceptance 4d" } },
  ],
  candidates: [
    { task_id: "c1", project_id: "p1", project_name: "CPS Migration", title: "Run shadow comparison", status: "blocked", priority: 1, deadline: "2026-01-11", parent_id: null, attention_action: "at_risk", hours: 2, reason: "Unlocks the comparison.", source: { type: "cares_match", quote: "影子验证" } },
    { task_id: "c2", project_id: "p1", project_name: "CPS Migration", title: "Fill Scope", status: "defining", priority: 2, deadline: null, parent_id: "parent", attention_action: "none", hours: 1, reason: "Missing scope.", source: { type: "board_signal", evidence: "High priority" } },
    { task_id: "c3", project_id: "p3", project_name: "Small", title: "Low item", status: "backlog", priority: 3, deadline: null, parent_id: null, attention_action: "none", hours: 3, reason: "Optional.", source: { type: "board_signal", evidence: "No update 20d" } },
  ],
  beyond: [{ task_id: "b1", project_id: "p3", project_name: "Small", title: "Old card", evidence: "No update 20d" }],
  decisions: ["Blocked cards lack Wait/When.", "Second decision."],
  warnings: [],
};

test("cares entry exposes only a quiet Cares entry and handles stale notes without clearing", () => {
  const fresh = caresEntryView({ text: "Ship comparison", updated_at: "2026-01-09T09:00:00+08:00" }, now);
  assert.equal(fresh.label, "Cares");
  assert.equal(fresh.hasCares, true);
  assert.match(fresh.title, /Cares · applies to all projects/);
  assert.match(fresh.title, /Updated 1d ago/);
  const empty = caresEntryView(undefined, now);
  assert.equal(empty.label, "Cares");
  assert.equal(empty.hasCares, false);
  assert.match(empty.title, /Cares · applies to all projects/);
  const stale = caresState({ text: "Old note", updated_at: "2025-12-20T09:00:00+08:00" }, now);
  assert.equal(stale.hasCares, true);
  assert.equal(stale.stale, true);
  assert.equal(stale.days, 21);
  assert.equal(stale.metaLabel, "Updated 21d ago");
});

test("cares single-input editor saves trimmed text, cancels without saving and clears explicitly", async () => {
  const saved = [];
  let stored = "Existing cares";
  const editor = createCaresEditor({
    getText: () => stored,
    onSave: async (text) => { saved.push(text); stored = text; return { cares: { text } }; },
  });
  assert.equal(editor.open(), "Existing cares");
  assert.equal(editor.isOpen, true);
  editor.setDraft("  new cares\nline two  ");
  await editor.save();
  assert.deepEqual(saved, ["new cares\nline two"]);
  assert.equal(editor.isOpen, false);

  editor.open();
  editor.setDraft("abandoned edit");
  editor.cancel();
  assert.deepEqual(saved, ["new cares\nline two"]);
  assert.equal(editor.isOpen, false);

  editor.open();
  await editor.clear();
  assert.deepEqual(saved, ["new cares\nline two", ""]);
  assert.equal(stored, "");
  assert.equal(editor.isOpen, false);
});

test("global Cares history view shows saved changes across projects and labels a clear", () => {
  assert.deepEqual(CARES_HISTORY_FILTER, { entity_type: "cares", entity_id: "global" });
  const view = caresHistoryView([
    { event_type: "cares_changed", sequence: 3, entity_type: "cares", entity_id: "global", time_text: "2026-01-03 10:00", payload: { field: "Cares", before: "Second", after: "" }, metadata: { cares_cleared: true } },
    { event_type: "cares_changed", sequence: 2, entity_type: "cares", entity_id: "global", time_text: "2026-01-02 10:00", payload: { field: "Cares", before: "First", after: "Second" }, metadata: {} },
    { event_type: "cares_changed", sequence: 1, entity_type: "cares", entity_id: "global", time_text: "2026-01-01 10:00", payload: { field: "Cares", before: "", after: "First" }, metadata: {} },
  ]);
  assert.equal(view.title, "Cares · history");
  assert.match(view.eyebrow, /GLOBAL/);
  assert.equal(view.rows.length, 3);
  assert.equal(view.rows[0].field_name, "Cares");
  assert.equal(view.rows[0].origin_state, "Second");
  assert.equal(view.rows[0].new_state, "");
  assert.equal(view.rows[0].cares_cleared, true);
  assert.equal(view.rows[1].new_state, "Second");
  assert.equal(view.rows.every((row) => row.entity_id === "global"), true);
});

test("AI reads summary stays display-only and compact", () => {
  assert.equal(readsSummary(plan.reads), "cares: ship shadow validation · worries: slow access · hopes: first comparison Monday");
  assert.equal(readsSummary({}), "");
});

test("More tab uses the compact task-card grid and grouped meta card", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.match(html, /id="today-plan-more" class="plan-tab-panel more-panel"/);
  assert.match(html, /id="today-plan-decisions" class="more-section"/);
  assert.match(html, /id="today-plan-decisions-list" class="notice-grid"/);
  assert.match(html, /id="today-plan-beyond" class="more-section"/);
  assert.match(html, /id="today-plan-beyond-list" class="notice-grid"/);
  assert.match(html, /class="meta-card"/);
  assert.match(html, /id="today-plan-reads" class="meta-text today-plan-memory"/);
  assert.doesNotMatch(html, /id="today-plan-decisions" class="callout/);
  const css = readFileSync(new URL("../static/board.css", import.meta.url), "utf8");
  assert.match(css, /\.notice-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 6px; \}/);
  assert.match(css, /\.meta-row \{ display: grid; grid-template-columns: 72px minmax\(0, 1fr\);/);
  const planner = readFileSync(new URL("../static/js/today-planner.mjs", import.meta.url), "utf8");
  assert.match(planner, /class: "notice-card decision"/);
  assert.match(planner, /class: "notice-title-row"/);
  assert.match(planner, /class: "plan-chip warn"/);
});

test("plan badge is derived from deterministic urgent count, not focus or model", () => {
  assert.deepEqual(planBadgeView({ urgent_count: 0 }), { count: 0, hidden: true, text: "0 urgent", title: "Plan today across all projects" });
  assert.equal(planBadgeView({ urgent_count: 1 }).text, "1 urgent");
  assert.equal(planBadgeView({ urgent_count: 3 }).text, "3 urgent");
  assert.match(planBadgeView({ urgent_count: 2 }).title, /2 urgent board signals not in Today/);
});

test("plan dialog view model renders cares strip, urgent, candidates, beyond, decisions and memory basis", () => {
  const checked = new Set(defaultCheckedKeys(plan));
  const view = buildPlanView(plan, checked);
  assert.match(view.subtitle, /3 projects · 27 open \(9 subtasks\) · 1\.0h in Today · 5\.0h free \/ 6h/);
  assert.equal(view.cares.present, true);
  assert.equal(view.cares.text, plan.cares.text);
  assert.match(view.reads, /cares: ship shadow validation/);
  assert.match(view.memoryNote, /Combined your cares with the whole board/);
  assert.match(view.memoryNote, /never suppressed/);
  assert.equal(view.urgent.length, 1);
  assert.equal(view.urgent[0].sourceText, "Board signal · Waiting acceptance 4d");
  assert.equal(view.urgent[0].priorityTone, "high");
  assert.equal(view.candidates.length, 3);
  assert.equal(view.candidates[0].sourceText, "Cares match · “影子验证”");
  assert.equal(view.candidates[0].allocLabel, "2h");
  assert.equal(view.candidates[1].isSubtask, true);
  assert.equal(view.beyond.length, 1);
  assert.equal(view.decisions.length, 2);
  assert.equal(view.selectedCount, 3);
  assert.equal(view.selectedHours, 4);
  assert.equal(view.over, false);
  assert.equal(view.selectionBlocked, false, "Default selection stays within free hours");
  assert.match(view.summaryText, /Selected 3 · 4\.0 \/ 5\.0h free/);
  assert.equal(view.addLabel, "Add 3 to Today");

  const within = new Set(["candidate:c1", "candidate:c2"]);
  const under = buildPlanView(plan, within);
  assert.equal(under.over, false);
  assert.equal(under.selectionBlocked, false);
  assert.equal(under.summaryText, "Selected 2 · 3.0 / 5.0h free");
  assert.equal(under.addLabel, "Add 2 to Today");
  assert.match(under.urgentReminder, /1 urgent board signal left out of today's plan/);
  assert.match(under.urgentReminder, /Reply to platform/);
});

test("plan tabs order categories as cares, high priority, needs push, then other", () => {
  assert.deepEqual(PLAN_CATEGORIES.map((category) => category.id), ["cares", "high", "push", "other"]);
  const entries = [
    { key: "candidate:a", kind: "candidate", item: { task_id: "a", source: { type: "cares_match", quote: "x" }, priority: 0, status: "blocked" } },
    { key: "candidate:b", kind: "candidate", item: { task_id: "b", source: { type: "board_signal", evidence: "Blocked 2d" }, priority: 1, status: "blocked" } },
    { key: "urgent:c", kind: "urgent", item: { task_id: "c", source: { type: "board_signal", evidence: "Overdue 2d" }, priority: 2, status: "defining", deadline: "2026-01-01" } },
    { key: "candidate:d", kind: "candidate", item: { task_id: "d", source: { type: "board_signal", evidence: "Blocked 3d" }, priority: 2, status: "blocked" } },
    { key: "candidate:e", kind: "candidate", item: { task_id: "e", source: { type: "board_signal", evidence: "Waiting acceptance 4d" }, priority: 3, status: "delivering" } },
    { key: "candidate:f", kind: "candidate", item: { task_id: "f", source: { type: "board_signal", evidence: "Status defining" }, priority: 3, status: "defining" } },
  ];
  assert.equal(planCategory(entries[0], "2026-01-10"), "cares");
  assert.equal(planCategory(entries[1], "2026-01-10"), "high");
  assert.equal(planCategory(entries[2], "2026-01-10"), "push");
  const tabs = groupPlanEntries(entries, "2026-01-10");
  assert.deepEqual(tabs.map((tab) => tab.id), ["cares", "high", "push", "other"]);
  assert.deepEqual(tabs.map((tab) => tab.entries.map((entry) => entry.item.task_id)), [["a"], ["b"], ["c", "d", "e"], ["f"]]);
  assert.equal(tabs[0].single, true);
  assert.equal(tabs[1].single, false);

  const view = buildPlanView(plan, new Set(defaultCheckedKeys(plan)));
  assert.deepEqual(view.tabs.map((tab) => tab.id), ["cares", "high", "other"]);
  assert.deepEqual(view.tabs[0].entries.map((entry) => entry.item.task_id), ["c1"]);
  assert.equal(view.tabs[0].single, true);
  assert.equal(view.tabs[0].entries[0].sourceCompact, "Cares · “影子验证”");
  assert.deepEqual(view.tabs[0].entries[0].chips, [{ text: "Blocked", cls: "blocked" }, { text: "At Risk", cls: "overdue" }]);
  assert.equal(view.urgent[0].sourceCompact, "Waiting acceptance 4d");
});

test("default selection fills free hours in cares/high/push order and urgent cares matches route to Cares", () => {
  const picked = defaultCheckedKeys(plan);
  assert.deepEqual([...picked].sort(), ["candidate:c1", "candidate:c2", "urgent:u1"]);
  const urgentCare = {
    ...plan,
    urgent: [{ ...plan.urgent[0], cares_matches: ["nicky email complaint"] }],
    candidates: [],
  };
  const view = buildPlanView(urgentCare, new Set());
  assert.deepEqual(view.tabs.map((tab) => tab.id), ["cares"]);
  assert.equal(view.tabs[0].entries[0].sourceCompact, "Cares · “nicky email complaint”");
  assert.equal(view.tabs[0].entries[0].sourceClass, "cares-match");
});

test("empty cares still plans from board signals and explains the basis without requiring fields", () => {
  const emptyPlan = { ...plan, cares: { present: false, text: "", updated_at: null, stale: false, stale_days: null }, urgent: [], reads: {} };
  const view = buildPlanView(emptyPlan, new Set());
  assert.equal(view.cares.present, false);
  assert.match(view.memoryNote, /No cares yet — planning from board signals, history and dependencies only/);
  assert.equal(view.selectionBlocked, true);
  assert.equal(planMemoryNote(emptyPlan).includes("No cares yet"), true);
  const stale = buildPlanView({ ...plan, cares: { ...plan.cares, stale: true, stale_days: 12 } }, new Set());
  assert.match(stale.staleText, /12 days old/);
  assert.match(staleBannerText({ cares: { stale: true, stale_days: 12 } }), /Treat matches as weaker/);
  assert.equal(sourceLabel({ source: { type: "board_signal", evidence: "Overdue 2d" } }), "Board signal · Overdue 2d");
  assert.equal(urgentReminder({ urgent: [] }, new Set()), "");
  assert.equal(formatSuggestedHours(1.5), "1.5h");
});

test("apply payload stays explicit and add updates state through the serialized store queue", async () => {
  const checked = new Set(["urgent:u1", "candidate:c1"]);
  const items = buildApplyItems(plan, checked);
  assert.deepEqual(items, [
    { task_id: "u1", project_id: "p2", bandwidth: 1 },
    { task_id: "c1", project_id: "p1", bandwidth: 2 },
  ]);
  const calls = [];
  const store = {
    mutate(path, options) {
      calls.push({ path, options: structuredClone(options) });
      return Promise.resolve({ projects: [] });
    },
  };
  await applyPlanSelection(store, items, { replaceRelated: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/today-plan/apply");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(calls[0].options.body, {
    items, replace_related: true, force: false,
  });

  // The real queue preserves call order and snapshots payloads at enqueue time.
  const requests = [];
  const queued = createStore(async (path, options) => {
    const body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
    requests.push({ path, method: options.method, body });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { projects: [], settings: {}, cares: { text: requests.length === 1 ? "cares" : "" }, revision: requests.length };
  });
  const pendingPlan = applyPlanSelection(queued, items, {});
  const pendingCares = queued.mutate("/api/cares", { method: "PUT", body: { text: "cares" } });
  items[0].bandwidth = 99;
  await Promise.all([pendingPlan, pendingCares]);
  assert.deepEqual(requests.map((item) => item.path), ["/api/today-plan/apply", "/api/cares"]);
  assert.equal(requests[0].body.items[0].bandwidth, 1, "Enqueue-time snapshot is not mutated later");
  assert.equal(queued.state.cares.text, "");
});

test("planToday uses the dedicated generation endpoint and cancellation-safe AI client", async () => {
  const realFetch = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ schema_version: 2, request_id: "r1" }), { status: 200 });
    };
    const result = await planToday({ schema_version: 1, request_id: "r1" });
    assert.equal(result.request_id, "r1");
    assert.equal(calls[0].url, "/api/ai/today-plan");
    assert.equal(calls[0].options.method, "POST");
    const controller = new AbortController();
    globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => { const error = new Error("aborted"); error.name = "AbortError"; reject(error); }, { once: true });
    });
    const pending = planToday({ schema_version: 1, request_id: "r2" }, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error) => error.code === "cancelled");
  } finally {
    globalThis.fetch = realFetch;
  }
});
