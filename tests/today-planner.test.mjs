import test from "node:test";
import assert from "node:assert/strict";

import { createStore } from "../static/js/api.mjs";
import { planToday } from "../static/js/ai-api.mjs";
import { focusEntryView, focusState, createFocusEditor, readsSummary, focusHistoryView, FOCUS_HISTORY_FILTER } from "../static/js/focus.mjs";
import {
  planBadgeView, planMemoryNote, staleBannerText, defaultCheckedKeys,
  buildPlanView, buildApplyItems, applyPlanSelection, sourceLabel, urgentReminder, formatSuggestedHours,
} from "../static/js/today-planner.mjs";

const now = new Date("2026-01-10T10:00:00+08:00");
const plan = {
  schema_version: 1,
  request_id: "req-1",
  prompt_version: "today-plan-v1",
  state_revision: "rev1",
  focus: { present: true, text: "想把影子验证跑通，但权限申请拖太久", updated_at: "2026-01-09T09:00:00+08:00", stale: false, stale_days: 1 },
  board: { projects: 3, open_tasks: 27, subtasks: 9, today_used: 1.0, daily_bandwidth: 6.0, remaining: 5.0, missing_hours: 0, today_entries: [] },
  reads: { cares: ["ship shadow validation"], worries: ["slow access"], hopes: ["first comparison Monday"], open_questions: [] },
  urgent: [
    { task_id: "u1", project_id: "p2", project_name: "Outbreak API", title: "Reply to platform", status: "delivering", priority: 1, deadline: "2026-01-12", parent_id: null, evidence: "Waiting acceptance 4d", hours: 1, reason: "Waiting acceptance 4d.", source: { type: "board_signal", evidence: "Waiting acceptance 4d" } },
  ],
  candidates: [
    { task_id: "c1", project_id: "p1", project_name: "CPS Migration", title: "Run shadow comparison", status: "blocked", priority: 1, deadline: "2026-01-11", parent_id: null, attention_action: "at_risk", hours: 2, reason: "Unlocks the comparison.", source: { type: "focus_match", quote: "影子验证" } },
    { task_id: "c2", project_id: "p1", project_name: "CPS Migration", title: "Fill Scope", status: "defining", priority: 2, deadline: null, parent_id: "parent", attention_action: "none", hours: 1, reason: "Missing scope.", source: { type: "board_signal", evidence: "High priority" } },
    { task_id: "c3", project_id: "p3", project_name: "Small", title: "Low item", status: "backlog", priority: 3, deadline: null, parent_id: null, attention_action: "none", hours: 3, reason: "Optional.", source: { type: "board_signal", evidence: "No update 20d" } },
  ],
  beyond: [{ task_id: "b1", project_id: "p3", project_name: "Small", title: "Old card", evidence: "No update 20d" }],
  decisions: ["Blocked cards lack Wait/When.", "Second decision."],
  warnings: [],
};

test("focus entry exposes only a quiet Focus entry and handles stale notes without clearing", () => {
  const fresh = focusEntryView({ text: "Ship comparison", updated_at: "2026-01-09T09:00:00+08:00" }, now);
  assert.equal(fresh.label, "Focus");
  assert.equal(fresh.hasFocus, true);
  assert.match(fresh.title, /Focus note · applies to all projects/);
  assert.match(fresh.title, /Updated 1d ago/);
  const empty = focusEntryView(undefined, now);
  assert.equal(empty.label, "Focus");
  assert.equal(empty.hasFocus, false);
  assert.match(empty.title, /Focus note · applies to all projects/);
  const stale = focusState({ text: "Old note", updated_at: "2025-12-20T09:00:00+08:00" }, now);
  assert.equal(stale.hasFocus, true);
  assert.equal(stale.stale, true);
  assert.equal(stale.days, 21);
  assert.equal(stale.metaLabel, "Updated 21d ago");
});

test("focus single-input editor saves trimmed text, cancels without saving and clears explicitly", async () => {
  const saved = [];
  let stored = "Existing focus";
  const editor = createFocusEditor({
    getText: () => stored,
    onSave: async (text) => { saved.push(text); stored = text; return { focus: { text } }; },
  });
  assert.equal(editor.open(), "Existing focus");
  assert.equal(editor.isOpen, true);
  editor.setDraft("  new focus\nline two  ");
  await editor.save();
  assert.deepEqual(saved, ["new focus\nline two"]);
  assert.equal(editor.isOpen, false);

  editor.open();
  editor.setDraft("abandoned edit");
  editor.cancel();
  assert.deepEqual(saved, ["new focus\nline two"]);
  assert.equal(editor.isOpen, false);

  editor.open();
  await editor.clear();
  assert.deepEqual(saved, ["new focus\nline two", ""]);
  assert.equal(stored, "");
  assert.equal(editor.isOpen, false);
});

test("global Focus history view shows saved changes across projects and labels a clear", () => {
  assert.deepEqual(FOCUS_HISTORY_FILTER, { entity_type: "focus", entity_id: "global" });
  const view = focusHistoryView([
    { event_type: "focus_changed", sequence: 3, entity_type: "focus", entity_id: "global", time_text: "2026-01-03 10:00", payload: { field: "Focus note", before: "Second", after: "" }, metadata: { focus_cleared: true } },
    { event_type: "focus_changed", sequence: 2, entity_type: "focus", entity_id: "global", time_text: "2026-01-02 10:00", payload: { field: "Focus note", before: "First", after: "Second" }, metadata: {} },
    { event_type: "focus_changed", sequence: 1, entity_type: "focus", entity_id: "global", time_text: "2026-01-01 10:00", payload: { field: "Focus note", before: "", after: "First" }, metadata: {} },
  ]);
  assert.equal(view.title, "Focus note · history");
  assert.match(view.eyebrow, /GLOBAL/);
  assert.equal(view.rows.length, 3);
  assert.equal(view.rows[0].field_name, "Focus note");
  assert.equal(view.rows[0].origin_state, "Second");
  assert.equal(view.rows[0].new_state, "");
  assert.equal(view.rows[0].focus_cleared, true);
  assert.equal(view.rows[1].new_state, "Second");
  assert.equal(view.rows.every((row) => row.entity_id === "global"), true);
});

test("AI reads summary stays display-only and compact", () => {
  assert.equal(readsSummary(plan.reads), "cares: ship shadow validation · worries: slow access · hopes: first comparison Monday");
  assert.equal(readsSummary({}), "");
});

test("plan badge is derived from deterministic urgent count, not focus or model", () => {
  assert.deepEqual(planBadgeView({ urgent_count: 0 }), { count: 0, hidden: true, text: "0 urgent", title: "Plan today across all projects" });
  assert.equal(planBadgeView({ urgent_count: 1 }).text, "1 urgent");
  assert.equal(planBadgeView({ urgent_count: 3 }).text, "3 urgent");
  assert.match(planBadgeView({ urgent_count: 2 }).title, /2 urgent board signals not in Today/);
});

test("plan dialog view model renders focus strip, urgent, candidates, beyond, decisions and memory basis", () => {
  const checked = new Set(defaultCheckedKeys(plan));
  const view = buildPlanView(plan, checked);
  assert.match(view.subtitle, /3 projects · 27 open tasks \(9 subtasks\) · 1\.0h already in Today · 5\.0h free of 6h shared bandwidth/);
  assert.equal(view.focus.present, true);
  assert.equal(view.focus.text, plan.focus.text);
  assert.match(view.reads, /cares: ship shadow validation/);
  assert.match(view.memoryNote, /Combined your focus with the whole board/);
  assert.match(view.memoryNote, /never suppressed/);
  assert.equal(view.urgent.length, 1);
  assert.equal(view.urgent[0].sourceText, "Board signal · Waiting acceptance 4d");
  assert.equal(view.urgent[0].priorityTone, "high");
  assert.equal(view.candidates.length, 3);
  assert.equal(view.candidates[0].sourceText, "Focus match · “影子验证”");
  assert.equal(view.candidates[0].allocLabel, "2h");
  assert.equal(view.candidates[1].isSubtask, true);
  assert.equal(view.beyond.length, 1);
  assert.equal(view.decisions.length, 2);
  assert.equal(view.selectedCount, 4);
  assert.equal(view.selectedHours, 7);
  assert.equal(view.over, true);
  assert.equal(view.selectionBlocked, true, "Over free hours disables Add");
  assert.match(view.summaryText, /Selected 4 · 7\.0h — over free time by 2\.0h/);
  assert.equal(view.addLabel, "Add 4 to Today");

  const within = new Set(["candidate:c1", "candidate:c2"]);
  const under = buildPlanView(plan, within);
  assert.equal(under.over, false);
  assert.equal(under.selectionBlocked, false);
  assert.equal(under.summaryText, "Selected 2 · 3.0 / 5.0h free");
  assert.equal(under.addLabel, "Add 2 to Today");
  assert.match(under.urgentReminder, /1 urgent board signal left out of today's plan/);
  assert.match(under.urgentReminder, /Reply to platform/);
});

test("empty focus still plans from board signals and explains the basis without requiring fields", () => {
  const emptyPlan = { ...plan, focus: { present: false, text: "", updated_at: null, stale: false, stale_days: null }, urgent: [], reads: {} };
  const view = buildPlanView(emptyPlan, new Set());
  assert.equal(view.focus.present, false);
  assert.match(view.memoryNote, /No focus note — planning from board signals, history and dependencies only/);
  assert.equal(view.selectionBlocked, true);
  assert.equal(planMemoryNote(emptyPlan).includes("No focus note"), true);
  const stale = buildPlanView({ ...plan, focus: { ...plan.focus, stale: true, stale_days: 12 } }, new Set());
  assert.match(stale.staleText, /12 days old/);
  assert.match(staleBannerText({ focus: { stale: true, stale_days: 12 } }), /Treat matches as weaker/);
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
    return { projects: [], settings: {}, focus: { text: requests.length === 1 ? "focus" : "" }, revision: requests.length };
  });
  const pendingPlan = applyPlanSelection(queued, items, {});
  const pendingFocus = queued.mutate("/api/focus", { method: "PUT", body: { text: "focus" } });
  items[0].bandwidth = 99;
  await Promise.all([pendingPlan, pendingFocus]);
  assert.deepEqual(requests.map((item) => item.path), ["/api/today-plan/apply", "/api/focus"]);
  assert.equal(requests[0].body.items[0].bandwidth, 1, "Enqueue-time snapshot is not mutated later");
  assert.equal(queued.state.focus.text, "");
});

test("planToday uses the dedicated generation endpoint and cancellation-safe AI client", async () => {
  const realFetch = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ schema_version: 1, request_id: "r1" }), { status: 200 });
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
