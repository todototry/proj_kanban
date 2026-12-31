// Native DOM checks: run at /__tests__ using tests/browser_server.py.
import { el, choiceField } from "../static/js/ui.mjs";
import { createBoard, cardView } from "../static/js/board.mjs";
import { createTaskDetail } from "../static/js/task-detail.mjs";
import { createSubtaskMove } from "../static/js/subtask-move.mjs";
import { createCatalogManager } from "../static/js/catalog-manager.mjs";
import { createCheckTooltips } from "../static/js/check-tooltip.mjs?v=compact-progress";
import { PRIORITIES, QUESTIONS, questionField, readChecks } from "../static/js/workflow.mjs";
import { ATTENTION_ACTIONS, attentionNotePrompt } from "../static/js/attention.mjs";
import { historyRows, historyTable } from "../static/js/history.mjs";
import { createProjectTabSorting } from "../static/js/project-tabs.mjs";
import { registerGanttTests } from "./gantt-browser.mjs?v=independent-subtasks-2";
import { registerProjectSettingsTests } from "./project-settings-browser.mjs";
import { registerTaskEnrichTests } from "./task-enrich-browser.mjs";
import { registerSubtaskPlanTests, registerSubtaskPlanScrollTests } from "./subtask-plan-browser.mjs";
import { createRecentRuns } from "../static/js/recent-runs.mjs";
import { registerInboxTests } from "./inbox-browser.mjs";

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected) => assert(JSON.stringify(actual) === JSON.stringify(expected), `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
const rules = {
  normal_flow: ["backlog", "defining", "in_progress", "delivering", "archived"],
  transitions: { backlog: ["defining"], defining: ["backlog", "in_progress", "blocked"], in_progress: ["defining", "blocked", "delivering"], blocked: ["backlog", "defining", "in_progress", "delivering"], delivering: ["in_progress", "blocked", "archived"], archived: ["delivering", "blocked"] },
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([status, questions]) => [status, questions.map((item) => item.id)])),
};
const initial = {
  id: "test", name: "DOM checks", tasks: [
    { id: "a", title: "A task", status: "in_progress", priority: 2, stress_type: "challenge", checks: { ship: "Keep this note" } },
    { id: "b", title: "Another task", status: "defining", priority: 2, stress_type: "normal", checks: { class: "decided" } },
  ], plate: { closed: false, entries: [{ task_id: "a", active: true }] },
};
const boardNode = document.getElementById("board"), todayList = document.getElementById("today-list"), todayPanel = document.getElementById("today-panel");
const tooltips = createCheckTooltips();
let drops = [], errors = [], project, todayActions = [], opened = [], subtaskActions = [], moveActions = [];
const board = createBoard({ board: boardNode, todayList, todayPanel, onOpen: (id, options) => opened.push({ id, ...options }), onMenu() {}, onAdd() {}, onSubtask: (id) => subtaskActions.push(id), onToday: (id, add) => todayActions.push({ id, add }), onMove: (id, status) => moveActions.push({ id, status }), onDrop: (plan) => drops.push(plan), onError: (error) => errors.push(error) });
function render(next = structuredClone(initial)) {
  project = next; drops = []; errors = [];
  board.render({ project, rules, filters: { query: "", priority: "" }, showBacklog: false, showArchived: false, mobileStatus: "defining" });
}
function drag(source, target) {
  const dataTransfer = new DataTransfer();
  source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
  const over = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer });
  target.dispatchEvent(over);
  assert(over.defaultPrevented, "The destination must accept dragover");
  target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
  assert(!document.querySelector('.drop-hint:not([data-persistent]), .is-over, .is-dragging'), "Transient drag visuals must clear on dragend");
  return drops.at(-1);
}
const card = (id, source = "board") => document.querySelector(`.card[data-task-id="${id}"][data-source="${source}"]`);
const zone = (status, source = "board") => document.querySelector(`[data-drop-zone="${source}"][data-status="${status}"]`);
function clickChoice(host, name, value) { host.querySelector(`input[name="${name}"][value="${value}"]`).closest("label").click(); }

const tests = [];
const test = (name, run) => tests.push({ name, run });
registerProjectSettingsTests(test, assert, equal);
test("Relationship history renders frozen names, moved children and explicit top-level safely", () => {
  const change = { child: { id: "c", title: "Child <script>never execute</script>" },
    old_parent: { id: "a", title: "Original parent" }, new_parent: null };
  const rows = historyRows([
    { field_name: "parent_id", origin_state: "a", new_state: "", parent_change: change },
    { event_type: "field_changed", payload: { field: "Subtask moved out", before: "a", after: "" }, metadata: { parent_change: change } },
    { field_name: "parent_id", origin_state: "older-parent-id", new_state: "" },
  ]);
  const table = historyTable(rows);
  equal(table.querySelectorAll("thead th").length, 5);
  equal(table.querySelectorAll("tbody tr").length, 3);
  const cells = [...table.querySelectorAll("tbody tr")].map(tr => [...tr.children].map(td => td.textContent));
  equal(cells.find(row => row[1] === "Parent" && row[3] !== "older-parent-id").slice(3), ["Original parent (a)", "Top-level task"]);
  assert(cells.find(row => row[1].startsWith("Subtask moved out"))[1].includes("Child <script>never execute</script> (c)"), "Parent history names the child at the time");
  equal(cells.find(row => row[3] === "older-parent-id").slice(3), ["older-parent-id", "Top-level task"]);
  assert(!table.querySelector("script"), "Titles are rendered as literal text, not markup");
});
test("Every stage uses label-only card checks while preserving full previews and states", () => {
  for (const status of [...Object.keys(QUESTIONS), "archived"]) {
    const items = QUESTIONS[status] || [];
    for (const value of ["", "Short", "A long answer\n".repeat(20)]) {
      const checks = Object.fromEntries(items.map(item => [item.id, value ? item.id === "class" ? "decided" : item.type === "date" ? "2026-12-21" : value : ""]));
      const task = { id: "compact", title: "Compact checks", status, checks };
      const before = JSON.stringify(task);
      for (const today of [false, true]) {
        const node = cardView(task, { rules, today });
        const tags = [...node.querySelectorAll(".card-bottom .check-tag")];
        equal(tags.length, items.length);
        assert(!node.querySelector(".tag-value"), "Cards never render inline value placeholders");
        tags.forEach((tag, index) => {
          const item = items[index];
          const answer = item.id === "class" && value ? "Decided work" : checks[item.id].trim();
          equal(tag.firstChild.textContent, item.id === "class" && value ? answer : item.label);
          equal(tag.dataset.previewValue, answer || "Not answered");
          equal(tag.dataset.previewLabel, item.label);
          equal(tag.dataset.previewHint, item.hint);
          equal(tag.dataset.action, "checks");
          equal(tag.dataset.checkId, item.id);
          assert(tag.getAttribute("aria-label").includes(answer || "Not answered"), "Accessible labels keep full answers");
          equal(tag.classList.contains("filled"), Boolean(value));
          equal(tag.classList.contains("empty"), !value);
          equal(Boolean(tag.querySelector(".required-star")), tag.dataset.requirement === "required");
          if (item.id === "class" && value) assert(tag.classList.contains("decision-decided"), "Decision keeps its color family");
        });
      }
      equal(JSON.stringify(task), before);
    }
  }
  for (const [value, label] of QUESTIONS.defining[0].options) {
    const node = cardView({ id: "choice", title: "Choice", status: "defining", checks: { class: value } }, { rules });
    const tag = node.querySelector('[data-check-id="class"]');
    equal(tag.firstChild.textContent, label);
    assert(tag.classList.contains(`decision-${value}`), "Each decision keeps its own color family");
  }
});
test("Parent badges reveal hidden columns, locate the Board card, flash three times and keep task data unchanged", async () => {
  for (const status of ["in_progress", "backlog", "archived"]) {
    const parent = { id: "locate-parent", title: "Parent to locate", status };
    const child = { id: "locate-child", title: "Independent child", parent_id: parent.id, status: "blocked" };
    const next = { id: "locate", tasks: [parent, child], plate: { closed: false, entries: [{ task_id: child.id, active: true }] } };
    const before = JSON.stringify(next);
    opened = []; todayActions = []; moveActions = [];
    const independentCard = (source) => source === "today" ? card(child.id, source) : zone(child.status).querySelector(`.card[data-task-id="${child.id}"]`);
    for (const source of ["board", "today"]) {
      board.render({ project: next, rules, filters: { query: child.title }, showBacklog: false, showArchived: false, mobileStatus: child.status });
      if (["backlog", "archived"].includes(status)) assert(!zone(status), "Parent column starts hidden");
      const badge = independentCard(source).querySelector(".card-parent");
      equal(badge.tagName, "BUTTON");
      equal(badge.title, "Find the Parent-Task.");
      assert(badge.getAttribute("aria-label").includes(parent.title), "Badge describes its independent action");
      badge.click();
      const target = card(parent.id);
      assert(target.classList.contains("is-parent-highlight"), "The Board parent is highlighted");
      assert(document.activeElement === target, "Keyboard focus moves to the parent");
      equal(zone(status).dataset.mobileActive, "true");
      equal(getComputedStyle(target).animationIterationCount, matchMedia("(prefers-reduced-motion: reduce)").matches ? "1" : "3");
      assert(!independentCard(source).classList.contains("is-parent-highlight"), "The child does not flash");
      equal(opened, []); equal(todayActions, []); equal(moveActions, []);
      equal(JSON.stringify(next), before);
      // A second click starts a fresh animation, not a stale highlight.
      independentCard(source).querySelector(".card-parent").click();
      const refreshed = card(parent.id);
      assert(refreshed !== target && refreshed.classList.contains("is-parent-highlight"), "Repeated navigation restarts the flash");
      const ended = new Promise((resolve) => refreshed.addEventListener("animationend", resolve, { once: true }));
      refreshed.getAnimations()[0].finish();
      await ended;
      assert(!refreshed.classList.contains("is-parent-highlight"), "Highlight clears after the animation");
    }
  }
  const orphan = cardView({ id: "orphan", title: "Orphan", status: "blocked", parent_id: "missing" }, { rules });
  assert(orphan.querySelector(".card-parent").disabled, "Missing parent is safe and cannot open child details");
  render();
});
test("Other-stage children are muted references that locate only the actual card and replay three flashes", async () => {
  for (const status of ["blocked", "backlog", "archived"]) {
    const parent = { id: `reference-parent-${status}`, title: "Parent", status: "in_progress" };
    const same = { id: "reference-same", title: "Same stage", parent_id: parent.id, status: parent.status };
    const child = { id: "reference-child", title: "Different stage", parent_id: parent.id, status };
    const next = { id: "reference", tasks: [parent, same, child], plate: { closed: false, entries: [{ task_id: child.id, active: true }] } };
    const before = JSON.stringify(next);
    opened = []; todayActions = []; moveActions = [];
    board.render({ project: next, rules, filters: { query: "" }, showBacklog: false, showArchived: false, mobileStatus: parent.status });
    const group = card(parent.id).closest(".task-group");
    const children = group.querySelector(".children");
    assert(children.hidden, "Parent list starts collapsed");
    card(parent.id).querySelector('[data-action="children"]').click();
    const getReference = () => card(parent.id).closest(".task-group").querySelector(`[data-target-task-id="${child.id}"]`);
    const reference = getReference();
    assert(!reference.closest(".children").hidden, "Expand reveals references");
    assert(reference.previousElementSibling.matches(`.card[data-task-id="${same.id}"]`), "References follow same-stage children");
    assert(!reference.matches(".card") && !reference.draggable, "Reference is not an editable/draggable duplicate card");
    assert(Number(getComputedStyle(reference).opacity) < 1, "Reference is visually muted");
    assert(reference.textContent.includes(child.title) && reference.querySelector(".status-label"), "Reference shows title and actual status");
    if (["backlog", "archived"].includes(status)) assert(!zone(status), "Target column starts hidden");
    for (let attempt = 0; attempt < 2; attempt++) {
      getReference().click();
      const target = zone(status).querySelector(`.card[data-task-id="${child.id}"]`);
      assert(target.classList.contains("is-parent-highlight"), "Actual child in its own column flashes");
      assert(document.activeElement === target, "Focus lands on the actual child");
      equal(zone(status).dataset.mobileActive, "true");
      equal(boardNode.querySelectorAll(`.card[data-task-id="${child.id}"]`).length, 1);
      assert(!card(child.id, "today")?.classList.contains("is-parent-highlight"), "Today reference does not flash (archived children stay off Today)");
      assert(!card(parent.id).classList.contains("is-parent-highlight"), "Parent does not flash");
      equal(getComputedStyle(target).animationIterationCount, matchMedia("(prefers-reduced-motion: reduce)").matches ? "1" : "3");
      const ended = new Promise((resolve) => target.addEventListener("animationend", resolve, { once: true }));
      target.getAnimations()[0].finish(); await ended;
      assert(!target.classList.contains("is-parent-highlight"), "Highlight clears");
    }
    equal(opened, []); equal(todayActions, []); equal(moveActions, []);
    equal(JSON.stringify(next), before);
    board.render({ project: next, rules, filters: { query: same.title }, showBacklog: false, showArchived: false, mobileStatus: parent.status });
    assert(!getReference(), "Filters omit nonmatching references");
  }
  render();
});
test("Parent family option defaults off and needs only parent checks", () => {
  const parent = { id: "parent", title: "Parent", status: "in_progress" };
  const children = ["one", "two"].map((id) => ({ id, title: id, parent_id: parent.id, status: "in_progress", checks: { find: `${id} finding`, risk: `${id} risk` } }));
  const control = createSubtaskMove(parent, "delivering", [parent, ...children], rules, {});
  document.body.append(control.node);
  assert(!/[\u3400-\u9fff]/u.test(control.node.textContent), "Move control uses English-only UI copy");
  assert(!control.node.querySelector("details").open, "Subtask preview starts collapsed");
  equal(control.read(), { update_subtasks: false, subtask_checks: {} });
  const toggle = control.node.querySelector('[name="update_subtasks"]');
  assert(!toggle.checked && !control.node.querySelector("fieldset"), "Subtasks add no required fields");
  toggle.click();
  assert(!control.node.querySelector("[data-check]"), "Selection never asks for child checks");
  assert([...control.node.querySelectorAll("p")].some(p => !p.hidden && p.textContent.includes("Only the parent's required checks")), "Selected guidance explains the parent gate");
  equal(control.read(), { update_subtasks: true, subtask_checks: {} });
  const same = createSubtaskMove(parent, "delivering", [parent, { ...children[0], status: "delivering" }], rules, {});
  assert(same.node.querySelector('[name="update_subtasks"]').disabled, "No changes when all children match");
  const childControl = createSubtaskMove(children[0], "delivering", [parent, ...children], rules, {});
  assert(childControl.node.hidden, "Child moves never offer a parent cascade");
  const invalid = createSubtaskMove(parent, "delivering", [parent, { ...children[0], status: "backlog" }], rules, {});
  document.body.append(invalid.node);
  invalid.node.querySelector('[name="update_subtasks"]').click();
  equal(invalid.read(), { update_subtasks: true, subtask_checks: {} });
  const reopen = createSubtaskMove(parent, "defining", [parent, { ...children[0], status: "archived" }]);
  document.body.append(reopen.node);
  const warning = [...reopen.node.querySelectorAll("p")].find(p => p.textContent.includes("This reopens"));
  assert(warning.hidden, "Reopen warning stays hidden for parent-only moves");
  reopen.node.querySelector('[name="update_subtasks"]').click();
  assert(!warning.hidden && warning.textContent.includes("one"), "Selection warns about completed children by title");
  reopen.node.querySelector('[name="update_subtasks"]').click();
  assert(warning.hidden, "Unchecking hides the warning again");
  equal(reopen.read(), { update_subtasks: false, subtask_checks: {} });
  control.node.remove(); invalid.node.remove(); reopen.node.remove();
});
test("Parent completion sits alongside the subtask count and keeps expansion working", () => {
  const next = structuredClone(initial);
  next.tasks.push(
    { id: "child-one", title: "Delivered child", parent_id: "a", status: "delivering" },
    { id: "child-two", title: "Open child", parent_id: "a", status: "in_progress" },
  );
  render(next);
  for (const source of ["board", "today"]) {
    const node = card("a", source), summary = node.querySelector(".card-subtasks");
    equal(summary.querySelector(".subtask-progress").textContent, "1/2 completed");
    assert(!node.querySelector(":scope > .subtask-progress"), "Completion is no longer near the heading");
    equal(summary.querySelector(".subtask-toggle,.subtask-count").textContent.trim(), "2 subtasks");
    const countBounds = summary.querySelector(".subtask-toggle,.subtask-count").getBoundingClientRect();
    const progressBounds = summary.querySelector(".subtask-progress").getBoundingClientRect();
    assert(Math.abs((countBounds.top + countBounds.bottom) / 2 - (progressBounds.top + progressBounds.bottom) / 2) < 1, "Count and completion share a row");
  }
  const toggle = card("a").querySelector(".subtask-toggle");
  equal(toggle.getAttribute("aria-expanded"), "false");
  toggle.click();
  equal(card("a").querySelector(".subtask-toggle").getAttribute("aria-expanded"), "true");
  assert(!card("a").closest(".task-group").querySelector(".children").hidden, "Children still expand");
  assert(!card("b").querySelector(".card-subtasks"), "Tasks without children have no summary row");
});
test("Stakeholder card previews keep names, roles and complete notes separate without changing other cards", () => {
  const note = "Confirm scope\n" + "A long communication note. ".repeat(30);
  const task = { ...initial.tasks[0], stakeholders: [{ stakeholder_id: "alice", role: "decision", reason: note }, { stakeholder_id: "bob", role: "review", reason: "Check compatibility" }] };
  const options = { rules, stakeholders: [{ id: "alice", name: "Alice" }, { id: "bob", name: "Bob" }], stakeholderIds: ["alice"] };
  const card = cardView(task, options);
  equal(card.querySelectorAll(".card-communication").length, 1);
  equal(card.querySelector(".card-communication-heading").textContent, "AliceDecision");
  equal(card.querySelector(".card-communication-note").dataset.previewValue, note.trim());
  equal(card.querySelector(".card-communication-note").tabIndex, 0);
  assert(!card.textContent.includes("Check compatibility"), "Unselected person's note is omitted");
  equal(cardView(task, { ...options, stakeholderIds: ["alice", "bob"] }).querySelectorAll(".card-communication").length, 2);
  assert(!cardView(task, { rules }).querySelector(".card-communications"), "Ordinary cards are unchanged");
  const host = el("div"), today = el("div"), panel = el("section"), opened = [];
  panel.append(today);
  const local = createBoard({ board: host, todayList: today, todayPanel: panel, onOpen: (id) => opened.push(id), onMenu() {}, onDrop() {}, onAdd() {}, onError() {} });
  local.render({ project: { ...initial, stakeholders: options.stakeholders, tasks: [task] }, rules, filters: { stakeholder: ["alice"] }, stakeholderIds: ["alice"], showBacklog: false, showArchived: false, mobileStatus: "in_progress" });
  host.querySelector(".card-communication-note").click();
  equal(opened, [task.id]);
  assert(!today.querySelector(".card-communications"), "Today remains unchanged");
});
test("Selected communication tags and task choices have a dark fill, white text and a checkmark", () => {
  const selected = el("button", { class: "button quiet selection-tag", "aria-pressed": "true" }, ["Weekly"]);
  const unselected = el("button", { class: "button quiet selection-tag", "aria-pressed": "false" }, ["Review"]);
  const tags = el("div", { class: "collaboration-tags" }, [selected, unselected]);
  const priority = choiceField("Priority", "test-priority", PRIORITIES, 1);
  const attention = choiceField("Attention", "test-attention", ATTENTION_ACTIONS, "align");
  const decide = questionField(QUESTIONS.defining[0], "idea");
  const host = el("div", {}, [tags, priority, attention, decide]); document.body.append(host);
  try {
    const contrast = (color) => {
      const channels = color.match(/\d+/g).slice(0, 3).map((channel) => Number(channel) / 255).map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return 1.05 / (.2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2] + .05);
    };
    assert(getComputedStyle(selected).backgroundColor !== getComputedStyle(unselected).backgroundColor, "Selected and unselected tags are visibly different");
    const buttons = [selected, ...host.querySelectorAll("input:checked + .choice-button")];
    equal(buttons.length, 4);
    for (const button of buttons) {
      equal(getComputedStyle(button).color, "rgb(255, 255, 255)");
      assert(contrast(getComputedStyle(button).backgroundColor) >= 4.5, "Selected text meets 4.5:1 contrast");
      assert(getComputedStyle(button, "::before").content.includes("✓"), "Selection is not communicated by color alone");
    }
    assert(!getComputedStyle(unselected, "::before").content.includes("✓"), "Unselected tags have no checkmark");
  } finally { host.remove(); }
});
test("Board cards expose existing agent runs while launch controls stay in Today", () => {
  const run = { id: "run-visible", state: "launched", live_state: "working", runCount: 2, worktree_path: "/tmp/agent-worktree" };
  const task = { id: "agent-visible", title: "Agent visible", status: "in_progress" };
  const boardWithRun = cardView(task, { rules, agentRun: run });
  const boardWithoutRun = cardView(task, { rules });
  const todayWithRun = cardView(task, { rules, today: true, agentRun: run });
  const todayWithoutRun = cardView(task, { rules, today: true });
  const history = boardWithRun.querySelector('[data-action="agent"]');
  assert(history, "Board card shows an existing agent run entry outside Today");
  equal(history.textContent, "Agent working · 2 runs");
  assert(history.title.includes(run.worktree_path), "History entry opens the recorded worktree");
  assert(!boardWithRun.querySelector('[data-action="agent-new"]'), "Board card never starts another run");
  assert(!boardWithoutRun.querySelector('[data-action="agent"], [data-action="agent-new"]'), "Board card without history has no launch entry");
  equal(todayWithoutRun.querySelector('[data-action="agent"]').textContent, "Launch agent");
  assert(!todayWithoutRun.querySelector('[data-action="agent-new"]'), "Today needs history before showing a repeat-run shortcut");
  assert(todayWithRun.querySelector('[data-action="agent-new"]'), "Today keeps the new-run shortcut");
  const historyButton = todayWithRun.querySelector('[data-action="agent-history"]');
  assert(historyButton, "Today card exposes History & runs beside Launch agent");
  assert(historyButton.textContent.includes("History") && historyButton.textContent.includes("2"), "History button shows run count");
  assert(historyButton.getAttribute("aria-label").includes("History & runs for Agent visible") && historyButton.title.includes("2 runs"), "History button accessibility label missing");
  assert(todayWithoutRun.querySelector('[data-action="agent-history"]').querySelector(".agent-history-count").textContent === "0", "No-run card shows a zero badge");
  const historyHost = el("div"), historyToday = el("div"), historyPanel = el("section");
  historyPanel.append(historyToday);
  const historyClicks = [];
  const historyBoard = createBoard({ board: historyHost, todayList: historyToday, todayPanel: historyPanel, onOpen() {}, onMenu() {}, onDrop() {}, onAdd() {}, onError() {}, onAgentHistory: (id) => historyClicks.push(id), runFor: (id) => id === "agent-visible" ? { ...run, pendingCount: 1 } : null });
  historyBoard.render({ project: { id: "agent-history-wiring", tasks: [task], plate: { closed: false, entries: [{ task_id: "agent-visible", active: true }] } }, rules, filters: {}, showBacklog: false, showArchived: false, mobileStatus: "in_progress" });
  const wiredHistory = historyHost.querySelector('.card[data-task-id="agent-visible"] [data-action="agent-history"]');
  assert(wiredHistory && wiredHistory.title.includes("1 pending"), "History button should mention pending review count");
  wiredHistory.click();
  equal(historyClicks, ["agent-visible"]);
  const host = el("div"), today = el("div"), panel = el("section");
  panel.append(today);
  const local = createBoard({ board: host, todayList: today, todayPanel: panel, onOpen() {}, onMenu() {}, onDrop() {}, onAdd() {}, onError() {}, runFor: (id) => id === "agent-visible" ? run : null });
  local.render({ project: { id: "agent-wiring", tasks: [task, { ...task, id: "b", title: "No agent run" }], plate: { closed: false, entries: [{ task_id: "agent-visible", active: true }] } }, rules, filters: {}, showBacklog: false, showArchived: false, mobileStatus: "in_progress" });
  assert(host.querySelector('.card[data-task-id="agent-visible"][data-source="board"] [data-action="agent"]'), "Board wiring passes existing runs to ordinary cards");
  assert(!host.querySelector('.card[data-task-id="b"][data-source="board"] [data-action="agent"]'), "Ordinary cards without runs stay clean");
  assert(today.querySelector('.card[data-task-id="agent-visible"][data-source="today"] [data-action="agent-new"]'), "Today wiring keeps the launch shortcut");
});
test("Attention note sits below attention and due date and truncates to one line", () => {
  const next = structuredClone(initial);
  const note = "Confirm the next action with the team.\n" + "Follow up on the dependency. ".repeat(30);
  next.tasks[0].block_reason = note;
  render(next);
  for (const source of ["board", "today"]) {
    const node = card("a", source), preview = node.querySelector(".card-note");
    equal(preview.textContent, note.trim());
    equal(preview.previousElementSibling.className, "card-meta");
    equal(preview.nextElementSibling.className, "card-bottom");
    equal(preview.dataset.previewLabel, "Attention note");
    equal(preview.dataset.previewValue, note.trim());
    assert(!preview.hasAttribute("title"), "Notes use the shared structured preview");
    preview.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    const tooltip = document.getElementById("check-tooltip");
    equal(tooltip.children.length, 2);
    equal(tooltip.querySelector(".tooltip-question").textContent, "Attention note");
    equal(tooltip.querySelector(".tooltip-value strong").textContent, note.trim());
    assert(Number(getComputedStyle(tooltip.querySelector(".tooltip-value strong")).fontWeight) >= 600, "Note value is bold");
    tooltips.hide();
    const style = getComputedStyle(preview);
    equal(style.whiteSpace, "nowrap");
    equal(style.overflow, "hidden");
    equal(style.textOverflow, "ellipsis");
    equal(style.fontSize, "12px");
    equal(style.fontWeight, "600");
    assert(preview.scrollWidth > preview.clientWidth, "Long notes overflow within the card, not outside it");
    assert(preview.getBoundingClientRect().height <= parseFloat(style.lineHeight) + 1, "Notes occupy only one line");
  }
  assert(!card("b").querySelector(".card-note"), "Empty notes do not leave a blank row");
  next.tasks[0].block_reason = " \n ";
  render(next);
  assert(!card("a").querySelector(".card-note"), "Whitespace-only notes are hidden");
  render();
});
test("Backlog-to-Blocked drops explain that Work agreement and the goal are undefined", async () => {
  const next = structuredClone(initial);
  next.tasks[1].status = "backlog";
  next.tasks[1].checks = {};
  next.plate.entries = [{ task_id: "b", active: true }];
  project = next; drops = []; errors = [];
  board.render({ project, rules, filters: {}, showBacklog: true, showArchived: false, mobileStatus: "backlog" });
  for (const source of ["board", "today"]) {
    const node = card("b", source), target = zone("blocked", source), dataTransfer = new DataTransfer();
    const cardsTop = target.querySelector(".cards, .focus-cards").getBoundingClientRect().top;
    node.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    const hint = target.querySelector(".drop-hint.invalid");
    assert(hint?.textContent.includes("Move to Defining first") && hint.textContent.includes("Work agreement"), "Drag preview gives a concise next step");
    equal(hint.previousElementSibling.className, "column-head");
    equal(getComputedStyle(hint).position, "absolute");
    equal(target.querySelector(".cards, .focus-cards").getBoundingClientRect().top, cardsTop);
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    node.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
    const retained = target.querySelector('.drop-hint[data-persistent]');
    assert(retained?.textContent.includes("Move to Defining"), "Rejected drop keeps an actionable message in the column");
    equal(target.querySelector(".cards, .focus-cards").getBoundingClientRect().top, cardsTop);
    await pause(1200);
    assert(retained.isConnected, "Hint stays visible after one second");
    retained.querySelector("button").click();
    assert(!target.querySelector(".drop-hint"), "Hint can be dismissed");
    equal(target.querySelector(".cards, .focus-cards").getBoundingClientRect().top, cardsTop);
    equal(errors, []);
  }
  equal(drops, []);
  equal(project.tasks[1].status, "backlog");
  render();
  await pause(180);
});
test("project tabs drag without switching selection, clean up and support keyboard ordering", async () => {
  const tabs = document.getElementById("project-tabs");
  const moves = [], failures = [], clicks = [];
  let failSave = false;
  const buttons = ["a", "b", "c"].map((id) => el("button", { class: "project-tab", draggable: "true", "data-project-id": id, "aria-current": id === "b" ? "page" : null }, [id]));
  tabs.replaceChildren(...buttons);
  createProjectTabSorting({ tabs, onMove: async (id, index) => { if (failSave) throw new Error("Save failed"); moves.push({ id, index }); }, onError: (error) => failures.push(error) });
  tabs.addEventListener("click", (event) => clicks.push(event.target.dataset.projectId));
  const transfer = new DataTransfer(), rect = buttons[2].getBoundingClientRect();
  buttons[0].dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  buttons[2].dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.right - 1 }));
  assert(buttons[2].classList.contains("tab-drop-after"), "Destination shows insertion edge");
  buttons[2].dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  buttons[0].dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
  buttons[0].click();
  await Promise.resolve();
  equal(moves, [{ id: "a", index: 2 }]);
  equal(clicks, []);
  equal(tabs.querySelector('[aria-current="page"]').dataset.projectId, "b");
  assert(!tabs.querySelector(".tab-drop-after, .tab-drop-before, .tab-dragging"), "Drag visuals clear");
  buttons[2].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, key: "ArrowLeft" }));
  await Promise.resolve();
  equal(moves.at(-1), { id: "c", index: 1 });
  const unrelated = new DataTransfer();
  const over = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: unrelated });
  buttons[1].dispatchEvent(over);
  assert(!over.defaultPrevented, "Task drags are not accepted as project drags");
  buttons[1].dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  buttons[1].dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
  equal(moves.length, 2);
  equal(failures, []);
  failSave = true;
  buttons[2].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, key: "ArrowLeft" }));
  await Promise.resolve();
  equal(failures.map((error) => error.message), ["Save failed"]);
  equal([...tabs.children].map((tab) => tab.dataset.projectId), ["a", "b", "c"]);
  equal(tabs.getAttribute("aria-busy"), "false");
  failSave = false;
  buttons[2].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, key: "ArrowLeft" }));
  await Promise.resolve();
  equal(moves.length, 3);
  tabs.replaceChildren();
  // Board dragend also guards clicks briefly; don't leak that guard into other tests.
  await pause(180);
});
test("global filters apply to board and Today and expand matching subtasks", () => {
  const next = structuredClone(initial);
  next.tasks[0].stress_score = 2;
  next.tasks.push({ id: "child", parent_id: "a", title: "Clarify requirements", status: "in_progress", priority: 0, stress_type: "unclear", stress_score: 9, checks: {}, agreement_pending: { id: "revision" } });
  next.plate.entries = [{ task_id: "child", active: true }];
  board.render({ project: next, rules, filters: { query: "", priority: "", stress: "high-plus", attention: "unclear", scope: "pending" }, showBacklog: false, showArchived: false, mobileStatus: "in_progress" });
  assert(card("a"), "A nonmatching parent stays as context");
  assert(card("child"), "Matching child is visible");
  assert(!card("child").closest(".children").hidden, "Matching children expand without a search term");
  assert(!card("b"), "Nonmatching task stays hidden");
  equal(zone("in_progress").querySelector(".small-count").textContent, "2/2");
  equal(zone("in_progress", "today").querySelectorAll(".card").length, 1);
  equal(card("child", "today").querySelector(".hold-mark").textContent, "Clarify");
  equal(next.tasks[0].stress_score, 2);
  render();
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Drive the dwell callback synchronously: background WebViews throttle real timers,
// and modal focus/scroll events should not race assertions about preview contents.
function hoverPreview(node, options = {}) {
  tooltips.hide();
  const original = window.setTimeout;
  let reveal;
  window.setTimeout = (run, delay, ...args) => delay === 100 ? (reveal = run, -1) : original(run, delay, ...args);
  try {
    node.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, ...options }));
    assert(document.getElementById("check-tooltip").hidden, "Hover schedules rather than immediately reveals");
    assert(reveal, "Hover schedules a 100ms dwell callback");
    reveal();
  } finally { window.setTimeout = original; }
}

test("four stage headers show stress bars, ratios and hover details, including Deliver and Today", () => {
  const next = structuredClone(initial);
  next.tasks[0].stress_score = 6;
  next.tasks.push({ id: "delivered", title: "Delivered task", status: "delivering", stress_score: 10, checks: {} });
  next.plate.entries.push({ task_id: "delivered", active: true });
  render(next);
  for (const source of ["board", "today"]) {
    for (const status of ["defining", "in_progress", "blocked", "delivering"]) {
      const summary = zone(status, source).querySelector(".column-head .column-stress");
      assert(summary, `Missing stress summary: ${source}/${status}`);
      equal(summary.querySelectorAll(".stress-segment").length, 4);
      const distribution = JSON.parse(summary.dataset.previewStress);
      equal(distribution.rows.reduce((total, row) => total + row.count, 0), distribution.total);
      if (!distribution.total) assert(distribution.rows.every((row) => row.percent === 0), "Empty distributions show zero shares");
      equal(summary.querySelector(".stress-ratio").textContent, status === "delivering" || status === "in_progress" ? "1/1" : source === "board" && status === "defining" ? "0/1" : "0/0");
    }
  }
  const summary = zone("delivering").querySelector(".column-stress");
  hoverPreview(summary, { clientX: 100, clientY: 20 });
  const tooltip = document.getElementById("check-tooltip");
  equal(tooltip.querySelectorAll(".stress-tooltip-row").length, 4);
  assert(tooltip.textContent.includes("Total: 1"), "Hover shows total tasks");
  const highest = tooltip.querySelector(".stress-tooltip-row.stress-very-high");
  equal(highest.querySelector(".stress-tooltip-count").textContent, "1");
  equal(highest.querySelector(".stress-tooltip-percent").textContent, "100%");
  equal(highest.querySelector(".stress-segment").style.width, "100%");
  assert(!tooltip.textContent.includes("9–10") && !tooltip.textContent.includes("Average"), "Main bar omits score explanations");
  assert(tooltip.style.visibility === "visible", "Top-edge headers keep their tooltip visible");
  tooltips.hide();
  board.render({ project: next, rules, filters: { query: "No match", priority: "" }, showBacklog: true, showArchived: true, mobileStatus: "defining" });
  equal(zone("in_progress").querySelector(".stress-ratio").textContent, "1/1");
  assert(!zone("backlog").querySelector(".column-stress") && !zone("archived").querySelector(".column-stress"), "Only requested stages show stress");
});

test("Subtask shortcuts cover four stages, including Today, without opening details", () => {
  for (const status of ["defining", "in_progress", "blocked", "delivering"]) {
    const task = { id: "parent", title: "Parent", status, checks: {} };
    for (const today of [false, true]) {
      const node = cardView(task, { today, rules });
      const shortcut = node.querySelector('[data-action="add-subtask"]');
      assert(shortcut, `Missing shortcut in ${status}`);
      assert(shortcut.parentElement.classList.contains("card-actions"), "Shortcut shares heading actions");
      assert(shortcut.nextElementSibling.matches(".card-menu"), "Shortcut stays immediately left of menu");
      if (!today) assert(!node.querySelector(".card-footer"), "Shortcut alone adds no footer row");
      equal(shortcut.getAttribute("aria-label"), "Add a subtask");
      assert(!cardView({ ...task, parent_id: "root" }, { today, rules }).querySelector('[data-action="add-subtask"]'), "No second nesting level");
    }
  }
  for (const status of ["backlog", "archived"]) assert(!cardView({ title: "Task", status }, { rules }).querySelector('[data-action="add-subtask"]'), "Unsupported stages have no shortcut");
  render(); opened = []; subtaskActions = [];
  card("b").querySelector('[data-action="add-subtask"]').click();
  equal(subtaskActions, ["b"]); equal(opened, []);
  card("a", "today").querySelector('[data-action="add-subtask"]').click();
  equal(subtaskActions, ["b", "a"]); equal(opened, []);
});

test("Scope notices share one card rule on the board and Today and open the agreement", () => {
  for (const today of [false, true]) {
    const task = { id: "scope-card", title: "Scope card", status: "in_progress", checks: {}, scope_pending: { id: "pending" } };
    const pending = cardView(task, { today, rules });
    equal(pending.querySelectorAll(".card-scope").length, 1);
    equal(pending.querySelector(".card-scope").textContent, "Work agreement · Awaiting alignment");
    assert(pending.querySelector(".card-scope.pending"), "Pending scope is amber");
    const confirmed = cardView({ ...task, scope_pending: null, action_log: [{ field_name: "Scope confirmation", timestamp: "2026-12-12", new_state: "Reviewed" }] }, { today, rules });
    assert(!confirmed.querySelector(".card-scope"), "Confirmed history does not add a card notice");
    const changedAgain = cardView({ ...task, action_log: [{ field_name: "Agreement alignment", new_state: "Reviewed" }] }, { today, rules });
    assert(changedAgain.querySelector(".card-scope.pending"), "New pending changes remain visible after earlier alignment");
  }
  const next = structuredClone(initial);
  next.tasks[0].scope_pending = { id: "pending" };
  render(next); opened = [];
  card("a").querySelector(".card-scope").click();
  assert(opened.at(-1).scope === true && opened.at(-1).id === "a", "Notice targets scope in the existing detail dialog");
});

test("Quick Backlog creation preserves failed drafts and guards duplicate submits", async () => {
  const host = el("div"), today = el("div"), panel = el("div");
  document.querySelector(".main").append(host, today, panel);
  let requests = 0, rejectRequest;
  const localBoard = createBoard({ board: host, todayList: today, todayPanel: panel, onOpen() {}, onMenu() {}, onDrop() {}, onAdd() {}, onError: (error) => equal(error.message, "Save failed"), onQuickAdd: () => {
    requests++;
    return new Promise((resolve, reject) => { rejectRequest = reject; });
  } });
  const view = { project: structuredClone(initial), rules, filters: { query: "", priority: "" }, showBacklog: true, showArchived: false, mobileStatus: "backlog" };
  localBoard.render(view);
  let input = host.querySelector(".quick-task-form input");
  input.value = "Keep my draft"; input.dispatchEvent(new Event("input", { bubbles: true }));
  localBoard.render(view);
  input = host.querySelector(".quick-task-form input"); equal(input.value, "Keep my draft");
  const form = input.form;
  form.requestSubmit(); form.requestSubmit(); equal(requests, 1); assert(input.disabled, "Submitting disables quick entry");
  rejectRequest(new Error("Save failed")); await pause(0);
  input = host.querySelector(".quick-task-form input"); equal(input.value, "Keep my draft"); assert(!input.disabled, "Failure allows retry");
  host.remove(); today.remove(); panel.remove();
});

test("Real UI: Board/Today plus, menus and details explicitly create children in the parent's stage", async () => {
  assert(location.pathname === "/__tests__", "Only use isolated task data");
  const previousProject = localStorage.getItem("proj_kanban_project");
  const request = async (path, method, body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert(response.ok, await response.clone().text());
    return response.json();
  };
  let projectId, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Subtask entry checks" });
    projectId = state.projects.at(-1).id;
    const parents = [];
    for (const status of ["defining", "in_progress", "blocked", "delivering"]) {
      const next = await request("/api/tasks", "POST", { project_id: projectId, title: `Parent ${status}`, status });
      parents.push(next.projects.find((item) => item.id === projectId).tasks.at(-1));
      await request(`/api/tasks/${parents.at(-1).id}/plate`, "POST", { bandwidth: .25 });
      await request("/api/tasks", "POST", { project_id: projectId, title: `Peer ${status}`, status });
    }
    let archivedId;
    for (const title of ["Archived one", "Archived two"]) {
      const next = await request("/api/tasks", "POST", { project_id: projectId, title, status: "delivering" });
      const id = next.projects.find((item) => item.id === projectId).tasks.at(-1).id;
      await request(`/api/tasks/${id}/move?new_status=archived`, "POST", { checks: { verify: "Accepted", fit: "Meets value", next: "No follow-up needed" } });
      archivedId = id;
    }
    localStorage.setItem("proj_kanban_project", projectId);
    frame = el("iframe", { src: "/", title: "Subtask integration", style: "width:1200px;height:800px" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument;
    const creationRequests = [];
    const originalFetch = frame.contentWindow.fetch.bind(frame.contentWindow);
    frame.contentWindow.fetch = (path, options) => {
      if (path === "/api/tasks" && options?.method === "POST") creationRequests.push(JSON.parse(options.body));
      return originalFetch(path, options);
    };
    const wait = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (!predicate()) {
        assert(Date.now() < deadline, `Timed out: ${doc.getElementById("message").textContent}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    await wait(() => doc.querySelector('.card[data-source="today"]'));
    if (doc.getElementById("today-content").hidden) doc.getElementById("fold-today").click();
    for (const parent of parents) {
      const selector = `.card[data-source="board"][data-task-id="${parent.id}"]`;
      await wait(() => doc.querySelector(selector));
      doc.querySelector(`${selector} .card-menu`).click();
      assert(doc.getElementById("context-menu").textContent.includes("Make a subtask"), "Supported childless roots retain conversion");
      const menuItem = [...doc.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes("Add a subtask"));
      assert(menuItem, `Menu entry missing in ${parent.status}`);
      menuItem.click();
      await wait(() => doc.getElementById("create-dialog").open);
      assert(doc.getElementById("create-dialog").open, "Menu opens subtask creation");
      doc.getElementById("create-dialog").close();
      for (const source of ["board", "menu", "today", "details"]) {
        const title = `Child ${parent.status} ${source}`, previousRequests = creationRequests.length;
        if (source === "details") {
          doc.querySelector(selector).click();
          await wait(() => doc.getElementById("task-detail").open);
          const input = doc.querySelector('[name="subtask_title"]');
          input.value = title;
          input.dispatchEvent(new frame.contentWindow.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
          await wait(() => !input.disabled && !input.value);
          doc.getElementById("detail-close").click();
          await wait(() => !doc.getElementById("task-detail").open);
        } else {
          if (source === "menu") {
            doc.querySelector(`${selector} .card-menu`).click();
            [...doc.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes("Add a subtask")).click();
          } else doc.querySelector(`.card[data-source="${source}"][data-task-id="${parent.id}"] [data-action="add-subtask"]`).click();
          await wait(() => doc.getElementById("create-dialog").open);
          assert(doc.getElementById("create-dialog").open, "Shortcut opens creation, not details");
          assert(doc.getElementById("create-note").textContent.includes({ defining: "Defining", in_progress: "In progress", blocked: "Blocked", delivering: "Delivering" }[parent.status]), "Creation note matches the parent stage");
          doc.getElementById("create-name").value = title;
          doc.getElementById("create-form").requestSubmit();
          await wait(() => !doc.getElementById("create-dialog").open);
        }
        equal(creationRequests.length, previousRequests + 1);
        equal(creationRequests.at(-1)?.status, parent.status);
        equal(creationRequests.at(-1)?.parent_id, parent.id);
        const state = await (await fetch("/api/state")).json();
        const tasks = state.projects.find((item) => item.id === projectId).tasks;
        const child = tasks.find((task) => task.parent_id === parent.id && task.title === title);
        assert(child && child.status === parent.status && child.progress === (parent.status === "delivering" ? 100 : 0), "New child inherits the parent stage at creation with independent progress");
        equal(tasks.find((task) => task.id === parent.id).status, parent.status);
        assert(doc.getElementById("message").hidden, "Creation has no errors");
      }
    }
    doc.getElementById("toggle-backlog").click();
    if (!doc.querySelector('.column[data-status="backlog"]')) doc.getElementById("toggle-backlog").click();
    doc.querySelector('.column[data-status="backlog"] [data-action="add"]').click();
    const form = doc.getElementById("create-form");
    doc.getElementById("create-name").value = "Shaped backlog task";
    assert(form.querySelector('[data-check="pain"]').required && form.querySelector('[data-check="value"]').required, "Full creation requires Pain and Value");
    assert(!form.checkValidity(), "Blank Pain/Value prevent full creation");
    form.querySelector('[data-check="pain"]').value = "Manual overhead";
    form.querySelector('[data-check="value"]').value = "Save time";
    form.requestSubmit();
    await wait(() => !doc.getElementById("create-dialog").open);
    state = await (await fetch("/api/state")).json();
    const shaped = state.projects.find((item) => item.id === projectId).tasks.find((task) => task.title === "Shaped backlog task");
    equal(shaped.checks, { pain: "Manual overhead", value: "Save time" });
    const quickForm = doc.querySelector(".quick-task-form");
    assert(quickForm === quickForm.parentElement.lastElementChild, "Quick entry follows the card list");
    quickForm.elements.title.value = "Quick backlog task";
    quickForm.elements.title.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
    quickForm.requestSubmit(); quickForm.requestSubmit();
    await wait(() => !doc.querySelector(".quick-task-form input").disabled && !doc.querySelector(".quick-task-form input").value);
    state = await (await fetch("/api/state")).json();
    const quickTasks = state.projects.find((item) => item.id === projectId).tasks.filter((task) => task.title === "Quick backlog task");
    equal(quickTasks.length, 1); equal(quickTasks[0].status, "backlog"); equal(quickTasks[0].checks, {});
    doc.querySelector(`.card[data-task-id="${shaped.id}"] .card-menu`).click();
    assert(!doc.getElementById("context-menu").textContent.includes("Make a subtask"), "Backlog hides conversion");
    doc.body.click();
    const childCard = doc.querySelector('.card[data-parent-id]:not([data-parent-id=""])');
    childCard.querySelector(".card-menu").click();
    assert(!doc.getElementById("context-menu").textContent.includes("Make a subtask"), "Existing children hide conversion");
    assert(doc.getElementById("context-menu").textContent.includes("Make top-level"), "Children retain detachment");
    doc.body.click();
    doc.getElementById("toggle-archive").click();
    if (!doc.querySelector('.column[data-status="archived"]')) doc.getElementById("toggle-archive").click();
    doc.querySelector(`.card[data-task-id="${archivedId}"] .card-menu`).click();
    assert(!doc.getElementById("context-menu").textContent.includes("Make a subtask"), "Archive hides conversion despite available same-stage roots");
  } finally {
    frame?.remove();
    if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (previousProject == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previousProject);
  }
});

test("With a stale dependency cached, the real app loads and Today drops work", async () => {
  // Only run against browser_server.py's isolated data, never the personal board.
  assert(location.pathname === "/__tests__", "Use the isolated browser test server");
  const stale = await fetch("/static/js/workflow.mjs", { headers: { "x-kanban-stale-regression": "true" } });
  assert((await stale.text()).includes("legacyCachedWorkflow"), "Prime the old dependency cache before loading the app");
  const preferences = ["proj_kanban_project", "proj_kanban_plate", "proj_kanban_status"].map((key) => [key, localStorage.getItem(key)]);
  localStorage.setItem("proj_kanban_project", "browser");
  const frame = el("iframe", { src: "/", title: "Today integration regression", style: "width:1100px;height:700px" });
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  try {
    await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    const wait = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (!predicate()) {
        assert(Date.now() < deadline, `Timed out: ${doc.getElementById("message").textContent}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    await wait(() => doc.querySelector('.card[data-task-id="backlog"]'));
    const drop = (target) => {
      const source = doc.querySelector('.card[data-task-id="backlog"][data-source="board"]');
      const dataTransfer = new win.DataTransfer();
      source.dispatchEvent(new win.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
      for (const type of ["dragover", "drop"]) target.dispatchEvent(new win.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      source.dispatchEvent(new win.DragEvent("dragend", { bubbles: true, dataTransfer }));
    };
    drop(doc.querySelector(".focus-header"));
    await wait(() => doc.getElementById("today-dialog").open);
    assert(doc.getElementById("message").hidden, "Same-status drop must not show a null-DOM error");
    equal(doc.getElementById("today-form").elements.bandwidth.value, "");
    doc.getElementById("today-dialog").close();

    drop(doc.querySelector('[data-drop-zone="today"][data-status="defining"]'));
    await wait(() => doc.getElementById("move-dialog").open);
    equal(doc.getElementById("move-title").textContent, doc.querySelector('.card[data-task-id="backlog"] .card-title').textContent);
    assert(doc.getElementById("move-note").hidden, "A regular move needs no waiting-for-confirmation note");
    doc.getElementById("move-form").requestSubmit();
    await wait(() => doc.getElementById("today-dialog").open);
    assert(doc.getElementById("message").hidden, "Status-change drop must open allocation without errors");
    const form = doc.getElementById("today-form");
    form.elements.bandwidth.value = "1.5";
    form.requestSubmit();
    await wait(() => !doc.getElementById("today-dialog").open);
    const planned = doc.querySelector('.card[data-task-id="backlog"][data-source="today"]');
    assert(planned, "Confirmed task must appear in Today");
    equal(planned.closest("[data-status]").dataset.status, "defining");
    assert(planned.textContent.includes("1.5h"), "Today must show the saved allocation");
    assert(doc.getElementById("message").hidden, "Confirmed drop must not show an error");
  } finally {
    frame.remove();
    // Release the test allocation so subsequent global-capacity checks stay isolated.
    const response = await fetch("/api/tasks/backlog/unplate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ new_status: "backlog" }) });
    for (const [key, value] of preferences) {
      if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value);
    }
    assert(response.ok, "Restore the seed task after the drag regression");
  }
});

test("A module-link failure displays a startup error instead of an empty board", async () => {
  const response = await fetch("/");
  const html = (await response.text())
    .replace(/<script type="importmap">[\s\S]*?<\/script>/, "")
    .replace(/<script type="module" src="[^"]+"><\/script>/, '<script type="module">import { todayBandwidth } from "/static/js/workflow.mjs";</script>');
  const frame = el("iframe", { srcdoc: html, title: "Startup failure regression" });
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  try {
    await loaded;
    const message = frame.contentDocument.getElementById("message");
    assert(!message.hidden, "Module-link failures must be visible");
    assert(message.textContent.includes("The board could not load"), "Startup error explains the failure");
    equal(frame.contentDocument.getElementById("board").getAttribute("aria-busy"), "false");
  } finally { frame.remove(); }
});

test("Enumerated attributes use native true/false values", () => {
  const enabled = el("article", { draggable: true, "aria-pressed": false });
  equal(enabled.getAttribute("draggable"), "true");
  equal(enabled.draggable, true);
  equal(enabled.getAttribute("aria-pressed"), "false");
  equal(el("article", { draggable: false }).getAttribute("draggable"), "false");
  equal(el("button", { disabled: false }).disabled, false);
});

test("Board and Today cards are natively draggable and retain their status", () => {
  render();
  assert(card("a").draggable && card("a", "today").draggable, "Both task views must be draggable");
  equal(todayList.querySelectorAll(".focus-column").length, 4);
  equal(card("a", "today").closest("[data-status]").dataset.status, "in_progress");
  assert(!card("a", "today").querySelector(".priority-mark"), "Priority is expressed only by the border");
  assert(card("a", "today").textContent.includes("Solve"), "Attention metadata must remain visible");
  assert(!card("a", "today").querySelector(".today-mark"), "Today cards do not repeat a Today badge inside the Today tray");
});

test("Card shortcuts toggle Today without opening task details", () => {
  render(); todayActions = []; opened = [];
  card("b").querySelector('[data-action="toggle-today"]').click();
  card("a").querySelector('[data-action="toggle-today"]').click();
  equal(todayActions, [{ id: "b", add: true }, { id: "a", add: false }]);
  equal(opened.length, 0);
  equal(card("a").querySelector('[data-action="toggle-today"]').getAttribute("aria-pressed"), "true");
  assert(!card("a").querySelector(".card-today"), "Planned cards remove the top-left action");
  assert(card("a").querySelector(".today-mark"), "Today membership is shown only in the bottom-right badge");
  assert(card("b").querySelector(".card-today svg"), "Unplanned cards use a sun, not a task-creation plus");
});

test("Completion hugs the card bottom border, with a distinct Today badge and hover details", async () => {
  const next = structuredClone(initial);
  next.tasks[0].progress = 40;
  render(next);
  const taskCard = card("a");
  assert(!taskCard.querySelector(".priority-mark, .priority-dot"), "No duplicate priority metadata");
  assert(!taskCard.textContent.includes("Stress"), "Stress belongs only in details and aggregates");
  equal(taskCard.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "40");
  assert(!taskCard.querySelector(".progress-value"), "Percentage lives in the hover preview, not a separate row");
  equal(taskCard.querySelector(".progress-track").getBoundingClientRect().height, 3);
  const track = taskCard.querySelector(".progress-track").getBoundingClientRect(), bounds = taskCard.getBoundingClientRect();
  assert(Math.abs(track.bottom - bounds.bottom) < 1, "Progress sits on the actual bottom border");
  assert(Math.abs(track.width - bounds.width) < 1, "Progress spans the full card edge");
  const progress = taskCard.querySelector(".card-progress");
  hoverPreview(progress);
  const tooltip = document.getElementById("check-tooltip");
  assert(!tooltip.hidden, "Progress preview appears after resting");
  equal(tooltip.querySelector(".tooltip-question").textContent, "Completion progress");
  equal(tooltip.querySelector(".tooltip-value strong").textContent, "Expected — · Current 40% · Δ —");
  equal(tooltip.children.length, 2);
  equal(getComputedStyle(tooltip).whiteSpace, "nowrap");
  tooltips.hide();
  const badge = taskCard.querySelector(".today-mark");
  assert(taskCard.querySelector(".card-footer").contains(badge), "Today stays at bottom right, above the progress edge");
  assert(getComputedStyle(badge).backgroundColor !== getComputedStyle(taskCard.querySelector(".check-tag")).backgroundColor, "Today is distinct from green check tags");
});

test("Collapsed subtasks remain directly visible in Today with parent context", () => {
  const next = structuredClone(initial);
  next.tasks.push({ id: "kid", title: "A small step", parent_id: "b", status: "defining", priority: 0, progress: 25, checks: {} });
  next.plate.entries.push({ task_id: "kid", active: true });
  render(next);
  assert(card("kid").closest(".children").hidden, "Board children default to collapsed");
  assert(card("b").querySelector(".subtask-toggle").textContent.includes("1 subtask in Today"), "Parent exposes planned child count");
  assert(card("kid", "today").querySelector(".card-parent").textContent.includes("Another task"), "Standalone Today child retains parent context");
  assert(card("kid", "today").querySelector(".card-progress"), "Child uses the same completion component");
  assert(!card("b").querySelector(".today-mark"), "Planning a child does not mark its parent as planned");
});

test("Planning a parent never gives its children inherited Today badges", () => {
  const next = structuredClone(initial);
  next.tasks.push({ id: "kid", title: "Not selected", parent_id: "a", status: "in_progress", priority: 1, checks: {} });
  render(next);
  assert(!card("kid").querySelector(".today-mark"), "Only actual Today entries get the badge");
  assert(card("kid").querySelector(".card-today"), "A child can request replacing the planned parent");
});

test("Hover waits for 100ms of stillness, cancels on leave/click and supports focus", () => {
  render(); tooltips.hide();
  const tag = card("b").querySelector('[data-check-id="scope"]'), tooltip = document.getElementById("check-tooltip");
  const originalSet = window.setTimeout, originalClear = window.clearTimeout, timers = new Map();
  let sequence = 0;
  window.setTimeout = (run, delay) => { const id = ++sequence; timers.set(id, { run, delay }); return id; };
  window.clearTimeout = (id) => timers.delete(id);
  const advance = (ms) => { for (const [id, timer] of [...timers]) { timer.delay -= ms; if (timer.delay <= 0) { timers.delete(id); timer.run(); } } };
  try {
    tag.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: 100, clientY: 200 }));
    advance(60); assert(tooltip.hidden, "No early popup");
    tag.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 110, clientY: 200 }));
    advance(60); assert(tooltip.hidden, "Moving resets the dwell timer");
    advance(40); assert(!tooltip.hidden, "Popup appears after resting");
    tooltips.hide();
    tag.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    tag.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
    advance(550); assert(tooltip.hidden, "Leaving cancels pending popup");
    tag.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); tag.click();
    advance(550); assert(tooltip.hidden, "Click cancels pending popup");
    tag.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    assert(!tooltip.hidden, "Keyboard focus stays immediate"); tooltips.hide();
  } finally { tooltips.hide(); window.setTimeout = originalSet; window.clearTimeout = originalClear; }
});

test("Cards expose every current check and route clicks to that specific editor", async () => {
  render(); opened = [];
  equal(card("b").querySelectorAll(".check-tag").length, 5);
  const scope = card("b").querySelector('[data-check-id="scope"]');
  hoverPreview(scope);
  const tooltip = document.getElementById("check-tooltip");
  assert(!tooltip.hidden && tooltip.textContent.includes("Not answered") && tooltip.textContent.includes(QUESTIONS.defining[1].hint), "Hover visibly includes both explanation and full value");
  equal(tooltip.querySelector(".tooltip-question").textContent, QUESTIONS.defining[1].hint);
  equal(tooltip.children.length, 2);
  equal(getComputedStyle(tooltip.querySelector(".tooltip-question")).fontWeight, "400");
  equal(tooltip.querySelector("strong").textContent, "Not answered");
  scope.click();
  equal(opened.at(-1), { id: "b", checks: true, checkId: "scope" });
  assert(tooltip.hidden, "Click dismisses preview before opening the editor");
});

test("Every card status previews only check explanations and answers, including Attention and subtasks", () => {
  const tooltip = document.getElementById("check-tooltip");
  for (const status of [...Object.keys(QUESTIONS), "archived"]) {
    for (const today of [false, true]) {
      for (const parent_id of [null, "parent"]) {
        for (const filled of [false, true]) {
          const checks = filled ? Object.fromEntries((QUESTIONS[status] || []).map(item => [item.id, item.options?.[0][0] || (item.type === "date" ? "2026-12-15" : "A full answer")])) : {};
          for (const attention of ATTENTION_ACTIONS) {
            const node = cardView({ id: "preview", title: "Preview task", status, parent_id, checks, attention_action: attention.id, attention_note: "Confirm the next action" }, { today, rules });
            document.body.append(node);
            try {
              for (const tag of node.querySelectorAll(".check-tag")) {
                const item = QUESTIONS[status].find(item => item.id === tag.dataset.checkId);
                hoverPreview(tag);
                equal(tooltip.querySelector(".tooltip-question").textContent, item.hint);
                equal(tooltip.querySelector(".tooltip-value").textContent, tag.dataset.previewValue);
                assert(!/Required in|Missing answer from|Saving and closing|not required in|Optional in this stage|Optional while working/.test(tooltip.textContent), "Card hover never adds workflow instructions");
                equal(tag.getAttribute("aria-label"), `${item.label}: ${tag.dataset.previewValue}. ${item.hint}`);
                tag.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
                equal(tooltip.querySelector(".tooltip-question").textContent, item.hint);
              }
              const attentionTag = node.querySelector(".hold-mark");
              if (attention.id === "none") {
                assert(!attentionTag && node.querySelector(".card-note"), "None is quiet while notes keep their shortcut");
                continue;
              }
              equal(attentionTag.dataset.attention, attention.id);
              const palette = {
                normal: ["rgb(98, 107, 97)", "rgb(242, 243, 238)"],
                solve: ["rgb(146, 64, 14)", "rgb(255, 244, 222)"],
                clarify: ["rgb(107, 70, 148)", "rgb(243, 236, 250)"],
                align: ["rgb(40, 94, 145)", "rgb(234, 243, 252)"],
                follow_up: ["rgb(82, 97, 116)", "rgb(237, 241, 245)"],
                at_risk: ["rgb(180, 35, 24)", "rgb(255, 241, 240)"],
              };
              const attentionStyle = getComputedStyle(attentionTag);
              equal([attentionStyle.color, attentionStyle.backgroundColor], palette[attention.id]);
              hoverPreview(attentionTag);
              equal(tooltip.children.length, 2);
              equal(tooltip.querySelector(".tooltip-question").textContent, attention.hint);
              equal(tooltip.querySelector(".tooltip-value strong").textContent, `${attention.label}\nConfirm the next action`);
              equal(getComputedStyle(tooltip.querySelector(".tooltip-question")).fontWeight, "400");
              assert(Number(getComputedStyle(tooltip.querySelector(".tooltip-value strong")).fontWeight) >= 600, "Answer is bold");
              equal(getComputedStyle(tooltip.querySelector(".tooltip-value")).borderTopWidth, "1px");
              assert(!/Required in|Saving and closing|Missing answer from/.test(tooltip.textContent), "Attention hover remains a definition and note in every status");
            } finally { tooltips.hide(); node.remove(); }
          }
        }
      }
    }
  }
});

test("Dragging a child onto any Today column selects the step without changing status", () => {
  const next = structuredClone(initial);
  next.tasks.push({ id: "kid", title: "Independent step", parent_id: "b", status: "defining", checks: {} });
  render(next);
  card("b").querySelector(".subtask-toggle").click();
  const plan = drag(card("kid"), zone("in_progress", "today"));
  equal(plan.addToday, true);
  equal(plan.status, "defining");
  equal(plan.parentId, "b");
  equal(errors.length, 0);
});

test("Check previews support keyboard, long values, viewport bounds and removed cards", async () => {
  render();
  const compactHeight = card("b").getBoundingClientRect().height;
  const next = structuredClone(initial), value = "<b>Literal text</b>\n" + "A long complete answer. ".repeat(200);
  next.tasks[1].checks.scope = value;
  render(next);
  const tag = card("b").querySelector('[data-check-id="scope"]'), tooltip = document.getElementById("check-tooltip");
  assert(card("b").getBoundingClientRect().height <= compactHeight + 22, "Long answers stay in the preview, at most wrapping one compact tag row");
  tag.focus();
  // Background tabs update activeElement without emitting native focus events.
  if (tooltip.hidden) tag.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  assert(!tooltip.hidden && tooltip.textContent.includes(value.trim()), "Focus must expose the entire value, not a truncated title");
  assert(!tooltip.querySelector("b"), "User values must render as text, never HTML");
  equal(tag.getAttribute("aria-describedby"), "check-tooltip");
  const rect = tooltip.getBoundingClientRect();
  assert(rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight, "The tooltip stays inside the viewport");
  assert(rect.bottom <= tag.getBoundingClientRect().top, "Keyboard previews appear above their control");
  tag.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert(tooltip.hidden, "Escape dismisses only the preview");
  tag.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  render(); await Promise.resolve();
  assert(tooltip.hidden, "Re-rendering a card must remove its stale preview");
});

test("Native title hints and progress previews appear above the pointer and follow it", async () => {
  render();
  const tooltip = document.getElementById("check-tooltip");
  const hint = card("a").querySelector(".hold-mark");
  await Promise.resolve();
  assert(!hint.hasAttribute("title") && hint.dataset.previewHint, "Attention uses the shared two-part positioned tooltip");
  hoverPreview(hint, { clientX: 200, clientY: 200 });
  equal(tooltip.querySelector(".tooltip-question").textContent, hint.dataset.previewHint);
  equal(tooltip.querySelector(".tooltip-value strong").textContent, hint.dataset.previewValue);
  assert(tooltip.getBoundingClientRect().bottom <= 194, "Title hint stays above the pointer");
  hint.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 220, clientY: 240 }));
  equal(tooltip.getBoundingClientRect().bottom, 234);
  const progress = card("a").querySelector(".card-progress");
  hoverPreview(progress, { clientX: innerWidth - 10, clientY: 100 });
  const bounds = tooltip.getBoundingClientRect();
  assert(bounds.bottom <= 94 && bounds.right <= innerWidth, "Progress preview stays above the pointer and inside the right edge");
  progress.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 10 }));
  equal(getComputedStyle(tooltip).visibility, "hidden");
  progress.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 100 }));
  equal(getComputedStyle(tooltip).visibility, "visible");
  tooltips.hide();
});

test("Many Input tasks scroll inside their own column without pushing Today away", () => {
  const next = structuredClone(initial);
  for (let i = 0; i < 12; i++) next.tasks.push({ id: `extra-${i}`, title: `Additional Input task ${i}`, status: "defining", priority: 1, checks: {} });
  render(next);
  const cards = zone("defining").querySelector(".cards");
  equal(getComputedStyle(cards).overflowY, "auto");
  assert(cards.scrollHeight > cards.clientHeight, "The column must have its own scroll area");
  assert(todayPanel.getBoundingClientRect().bottom <= innerHeight, "Today must stay in the viewport");
});

test("Re-rendering keeps the current column's scroll position", () => {
  const next = structuredClone(initial);
  for (let i = 0; i < 12; i++) next.tasks.push({ id: `scroll-${i}`, title: `Scroll task ${i}`, status: "defining", checks: {} });
  render(next);
  zone("defining").querySelector(".cards").scrollTop = 120;
  render(next);
  equal(zone("defining").querySelector(".cards").scrollTop, 120);
});

test("Board drag delegates a status move", () => {
  render();
  const plan = drag(card("b"), zone("in_progress"));
  equal(plan.status, "in_progress"); equal(plan.removeToday, false); equal(plan.addToday, false);
});

test("Dropping on the Today header keeps the task's original status", () => {
  render();
  const before = JSON.stringify(project);
  const plan = drag(card("b"), todayPanel.querySelector(".focus-header"));
  equal(plan.addToday, true); equal(plan.status, "defining");
  equal(JSON.stringify(project), before);
});

test("Today-to-Today dragging moves status, not membership", () => {
  render();
  const plan = drag(card("a", "today"), zone("delivering", "today"));
  equal(plan.status, "delivering"); equal(plan.addToday, false); equal(plan.removeToday, false);
});

test("Today-to-board dragging removes the reference", () => {
  render();
  const plan = drag(card("a", "today"), zone("in_progress"));
  equal(plan.status, "in_progress"); equal(plan.removeToday, true);
});

test("Invalid stage skipping never dispatches a mutation", () => {
  render();
  drag(card("b"), zone("delivering"));
  equal(drops.length, 0); equal(errors.length, 0);
  assert(zone("delivering").querySelector('.drop-hint[data-persistent]'), "Skipped stage leaves a dismissible column hint");
});

test("Interactive card controls don't start a task drag", () => {
  render();
  const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
  card("b").querySelector("button").dispatchEvent(event);
  assert(event.defaultPrevented, "Dragging a card button must be cancelled");
});

test("A single click changes a fixed choice and emits one change", () => {
  const form = el("form", {}, [choiceField("Priority", "choice-priority", PRIORITIES, 2)]);
  document.body.append(form);
  let changes = 0; form.addEventListener("change", () => changes++);
  equal(form.elements["choice-priority"].value, "2");
  clickChoice(form, "choice-priority", "1");
  equal(form.elements["choice-priority"].value, "1"); equal(changes, 1);
  assert(!form.querySelector("select"), "A fixed choice must not render a dropdown");
  form.remove();
});

test("Question choices enforce required answers and read only the selected option", () => {
  const form = el("form", {}, [questionField(QUESTIONS.defining[0], "", { required: true })]);
  document.body.append(form);
  assert(!form.checkValidity(), "A required choice starts unanswered");
  clickChoice(form, "check-class", "idea");
  assert(form.checkValidity(), "One click must satisfy the choice");
  equal(readChecks(form), { class: "idea" });
  form.remove();
});

test("Decide has exactly three choices, even when saving a draft", () => {
  const form = el("form", {}, [questionField(QUESTIONS.defining[0], "idea")]);
  document.body.append(form);
  equal(form.querySelectorAll('input[name="check-class"]').length, 3);
  assert(!form.querySelector('input[value=""]'), "Not answered is not a fourth decision");
  clickChoice(form, "check-class", "suggestion");
  equal(readChecks(form), { class: "suggestion" });
  form.remove();
});

let writes = [], failSave = false, histories = [], attentionHistoryRequests = [], milestoneActions = [], stakeholderActions = [], agentHistoryActions = [];
const aiTest = { projection: null, generator: null, planGenerator: null, aliasGenerator: null, previewPrompt: null, promptSettingsCalls: 0, openSettingsCalls: 0, loadSettings: null };
const store = {
  state: { projects: [structuredClone(initial)] }, workflow: rules,
  task(id) { return this.state.projects[0].tasks.find((task) => task.id === id); },
  async mutate(path, { body }) {
    if (failSave) throw new Error("Simulated offline save");
    writes.push(structuredClone(body));
    if (path.endsWith("/subtasks")) {
      const parent = this.task(path.split("/").slice(-2)[0]);
      for (const [index, draft] of (body.subtasks || []).entries()) {
        this.state.projects[0].tasks.push({
          id: `planned-${parent.id}-${index + 1}`, title: draft.title, description: draft.description || "",
          checks: structuredClone(draft.checks || {}), status: parent.status, parent_id: parent.id,
          priority: 2, stress_score: 5, progress: parent.status === "delivering" ? 100 : 0, action_log: [],
        });
      }
      return this.state;
    }
    const { record_log, log_origin, ...fields } = body;
    const task = this.task(path.split("/").at(-1));
    if (record_log) {
      task.action_log ||= [];
      for (const [field_name, new_state] of Object.entries(fields.checks || {})) {
        const origin_state = log_origin.checks[field_name] || "";
        if (origin_state !== new_state) task.action_log.push({ timestamp: "2026-12-11 12:00", field_name, origin_state, new_state });
      }
    }
    Object.assign(task, fields);
    return this.state;
  },
};
const detail = createTaskDetail({ store, onHistory: (id, field) => { histories.push(id); attentionHistoryRequests.push({ id, field }); }, onAgentHistory: (id) => agentHistoryActions.push(id), onMilestone: (projectId, milestoneId) => milestoneActions.push({ projectId, milestoneId }), onManageStakeholders: (projectId) => { stakeholderActions.push(projectId); detailCatalogs.open(projectId, "stakeholders"); }, onManageMeetings: (projectId) => { detailCatalogs.open(projectId, "scenes"); }, onOpenAiSettings: () => { aiTest.openSettingsCalls += 1; }, onOpenPromptSettings: () => { aiTest.promptSettingsCalls += 1; }, aiLoadSettings: (...args) => aiTest.loadSettings ? aiTest.loadSettings(...args) : Promise.resolve(aiTest.projection), aiGenerate: (...args) => aiTest.generator(...args), aiPlanSubtasks: (...args) => aiTest.planGenerator(...args), aiPreviewPrompt: (...args) => aiTest.previewPrompt ? aiTest.previewPrompt(...args) : Promise.resolve({ schema_version: 1, kind: args[0], prompt_version: "task-enrich-v2", prompt_revision: "fallback", system_prompt: "SYSTEM", user_prompt: "USER", endpoint: null, content_language: "English", target_fields: [], warnings: [], prompt_path: "prompts/task-ai-enrichment.json" }), aiGenerateAlias: (...args) => aiTest.aliasGenerator ? aiTest.aliasGenerator(...args) : Promise.resolve({ alias: "" }) });
const detailCatalogs = createCatalogManager({ store, onChange: (projectId) => detail.refreshCollaboration(projectId) });
aiTest.setFailSave = (value) => { failSave = value; };
aiTest.getWrites = () => writes;
registerTaskEnrichTests(test, assert, equal, { detail, store, initial, rules, pause, aiTest, aiWrites: writes });
registerSubtaskPlanTests(test, assert, equal, { detail, store, initial, rules, pause, aiTest, aiWrites: writes });
registerSubtaskPlanScrollTests(test, assert, equal, { detail, store, initial, rules, pause, aiTest, aiWrites: writes });
registerInboxTests(test, assert, equal);

test("Archived subtasks hide completion shortcuts on cards and in details", async () => {
  const original = structuredClone(store.state);
  try {
    const parent = { id: "parent", title: "Parent", status: "in_progress", checks: {} };
    for (const [status, action] of [["in_progress", "deliver"], ["blocked", "deliver"], ["delivering", "reopen"], ["archived", null]]) {
      const child = { id: "child", title: "Child", parent_id: parent.id, status, checks: {} };
      store.state.projects[0].tasks = [parent, child];
      for (const today of [false, true]) {
        const node = cardView(child, { rules, today, parent });
        equal(node.querySelector(".card-complete")?.dataset.action || null, action);
      }
      await detail.open(child.id);
      equal(document.querySelector("#detail-form .detail-heading .child-complete")?.dataset.childAction || null, action);
      await detail.close();
      await detail.open(parent.id);
      equal(document.querySelector("#detail-form .child-complete")?.dataset.childAction || null, action);
      await detail.close();
    }
  } finally {
    await detail.close();
    store.state = original;
  }
});

test("Small muted Stakeholders plus sits at the right edge and overlays management without closing details", async () => {
  const original = structuredClone(store.state);
  stakeholderActions = []; writes = [];
  try {
    await detail.open("a");
    const form = document.getElementById("detail-form"), manage = form.querySelector("[data-manage-stakeholders]");
    equal(manage.querySelector("svg").getAttribute("width"), "14");
    equal(manage.previousElementSibling.textContent, "Stakeholders");
    equal(manage.getAttribute("aria-label"), "Manage project stakeholders");
    assert(manage.getClientRects().length, "Management is available with an empty catalog");
    const headingBounds = manage.parentElement.getBoundingClientRect(), buttonBounds = manage.getBoundingClientRect();
    assert(Math.abs(headingBounds.right - buttonBounds.right) < 1, "Plus sits at the far right of the heading row");
    equal(buttonBounds.width, 24);
    equal(buttonBounds.height, 24);
    const colorProbe = el("span", { style: "color:var(--faint)" }); document.body.append(colorProbe);
    equal(getComputedStyle(manage).color, getComputedStyle(colorProbe).color); colorProbe.remove();
    form.elements.title.value = "Saved before managing stakeholders";
    form.elements.title.dispatchEvent(new Event("input", { bubbles: true }));
    failSave = true;
    manage.click(); await pause(20);
    assert(detail.isOpen && detail.dirty, "Failed saving preserves the draft");
    assert(!document.getElementById("catalog-dialog").open, "Failed saving does not open management");
    equal(stakeholderActions, []);
    failSave = false;
    manage.click(); await pause(20);
    assert(detail.isOpen && document.getElementById("catalog-dialog").open, "Management overlays the still-open task details");
    assert(document.getElementById("catalog-dialog").contains(document.activeElement), "Focus moves into management");
    equal(stakeholderActions, ["test"]);
    equal(store.task("a").title, "Saved before managing stakeholders");
    store.state.projects[0].stakeholders = [{ id: "alice", name: "Alice" }, { id: "bob", name: "Bob" }];
    detail.refreshCollaboration("test"); await pause(20);
    document.getElementById("catalog-dialog").close();
    assert(detail.isOpen && form.elements.title.value === "Saved before managing stakeholders", "Closing management returns to the same task and draft");
    assert(form.querySelector('[data-person-id="alice"]') && form.querySelector("[data-manage-stakeholders]"), "Catalog additions appear without reopening the task");
    form.querySelector('[data-person-id="alice"]').click();
    form.querySelector('[data-person-id="bob"]').click();
    const reason = form.querySelector('[aria-label="Communication with Bob"]');
    reason.value = "Keep this communication draft"; reason.dispatchEvent(new Event("input", { bubbles: true }));
    await pause(20);
    store.state.projects[0].stakeholders = [{ id: "bob", name: "Robert" }];
    store.task("a").stakeholders = store.task("a").stakeholders.filter((link) => link.stakeholder_id !== "alice");
    detail.refreshCollaboration("other-project");
    assert(form.querySelector('[data-person-id="alice"]'), "Unrelated project updates do not change the editor");
    detail.refreshCollaboration("test"); await pause(20);
    assert(!form.querySelector('[data-person-id="alice"]') && !form.querySelector('[data-communication-person="alice"]'), "Deleted people and their associations are removed");
    equal(form.querySelector('[aria-label="Communication with Robert"]').value, "Keep this communication draft");
    equal(store.task("a").stakeholders.map((link) => link.stakeholder_id), ["bob"]);
    assert(await detail.close(), "Task still saves and closes normally after management");
  } finally { document.getElementById("catalog-dialog").close(); failSave = false; await detail.close(); store.state = original; }
});

test("Task milestone links replace deletion below the title and save before navigation", async () => {
  const original = structuredClone(store.state);
  milestoneActions = []; writes = [];
  try {
    store.state.projects[0].milestones = [
      { id: "m1", title: "Milestone 1", task_ids: ["a"], status: "open" },
      { id: "m2", title: "Milestone 2", task_ids: ["a"], status: "achieved", hidden: true },
      { id: "other", title: "Other milestone", task_ids: [] },
    ];
    await detail.open("a");
    const form = document.getElementById("detail-form"), tools = form.querySelector(".detail-tools");
    equal([...tools.querySelectorAll("[data-detail-milestone]")].map((link) => link.textContent), ["Milestone 1", "Milestone 2"]);
    assert(tools.querySelector(".detail-milestones"), "Milestones share the detail tools row below the title");
    assert(![...form.querySelectorAll("button")].some((button) => button.textContent === "Delete task"), "Deletion stays out of task details");
    assert(![...form.querySelectorAll("button")].some((button) => /^(Add to|Remove from) today$/.test(button.textContent.trim())), "Today membership stays out of task details");
    assert(!form.textContent.includes("Milestones:"), "No duplicate milestone paragraph below effort and ticket");
    form.elements.title.value = "Saved before opening milestone";
    form.elements.title.dispatchEvent(new Event("input", { bubbles: true }));
    failSave = true;
    tools.querySelector('[data-detail-milestone="m2"]').click(); await pause(20);
    assert(detail.isOpen && detail.dirty, "Failed saving retains the task draft");
    equal(milestoneActions, []);
    failSave = false;
    tools.querySelector('[data-detail-milestone="m2"]').click(); await pause(20);
    assert(!detail.isOpen, "Successful navigation closes the saved task");
    equal(milestoneActions, [{ projectId: "test", milestoneId: "m2" }]);
    equal(store.task("a").title, "Saved before opening milestone");
    await detail.open("b");
    assert(!form.querySelector(".detail-milestones") && !form.textContent.includes("No milestone associations."), "Unlinked tasks have no empty milestone row");
  } finally { failSave = false; await detail.close(); store.state = original; }
});

test("Meetings plus matches stakeholder styling, preserves details and blocks opening on failed save", async () => {
  const original = structuredClone(store.state);
  try {
    await detail.open("a");
    const form = document.getElementById("detail-form"), manage = form.querySelector("[data-manage-meetings]"), people = form.querySelector("[data-manage-stakeholders]");
    equal(manage.previousElementSibling.textContent, "Meeting types");
    equal(manage.querySelector("svg").getAttribute("width"), "14");
    equal(getComputedStyle(manage).color, getComputedStyle(people).color);
    equal(manage.getBoundingClientRect().width, 24);
    assert(Math.abs(manage.getBoundingClientRect().right - manage.parentElement.getBoundingClientRect().right) < 1, "Meetings plus aligns at the far right");
    form.elements.description.value = "Keep the meeting draft";
    form.elements.description.dispatchEvent(new Event("input", { bubbles: true }));
    failSave = true; manage.click(); await pause(20);
    assert(detail.isOpen && detail.dirty && !document.getElementById("catalog-dialog").open, "Failed save keeps the draft and blocks management");
    failSave = false; manage.click(); await pause(20);
    assert(detail.isOpen && document.getElementById("catalog-dialog").open, "Meetings opens over the same details");
    equal(document.getElementById("catalog-title").textContent, "Manage meetings");
    document.getElementById("catalog-dialog").close();
    equal(form.elements.description.value, "Keep the meeting draft");
  } finally { document.getElementById("catalog-dialog").close(); failSave = false; await detail.close(); store.state = original; }
});

for (const kind of ["stakeholders", "scenes"]) test(`Real UI: ${kind} management overlays details and synchronizes catalogs without losing notes`, async () => {
  const person = kind === "stakeholders", manageSelector = person ? "[data-manage-stakeholders]" : "[data-manage-meetings]", tagAttribute = person ? "data-person-id" : "data-scene-id";
  assert(location.pathname === "/__tests__", "Use the isolated browser test server");
  const previous = localStorage.getItem("proj_kanban_project");
  const previousView = localStorage.getItem("proj_kanban_view");
  let frame, projectId;
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, `Request failed: ${path}`); return response.json();
  };
  try {
    const state = await request("/api/projects", "POST", { name: "Overlay stakeholder checks" });
    projectId = state.projects.at(-1).id;
    const created = await request("/api/tasks", "POST", { project_id: projectId, title: "Keep details open", status: "backlog" });
    const taskId = created.projects.find((item) => item.id === projectId).tasks[0].id;
    localStorage.setItem("proj_kanban_project", projectId);
    localStorage.setItem("proj_kanban_view", "board");
    frame = el("iframe", { src: "/", title: "Stakeholder overlay integration", style: "width:1100px;height:800px" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    const wait = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (!predicate()) { assert(Date.now() < deadline, "Timed out waiting for stakeholder overlay"); await pause(20); }
    };
    await wait(() => doc.querySelector(`#board .card[data-task-id="${taskId}"]`));
    doc.querySelector(`#board .card[data-task-id="${taskId}"]`).click();
    await wait(() => doc.getElementById("task-detail").open);
    const form = doc.getElementById("detail-form"), title = form.elements.title;
    if (!person) {
      equal([...form.querySelectorAll("[data-scene-id]")].map((tag) => tag.textContent), ["Project weekly", "Technical review", "Business alignment", "1:1"]);
      form.querySelector('[data-scene-id="weekly"]').click();
    }
    form.elements.description.value = "Preserve my task notes";
    form.elements.description.dispatchEvent(new win.Event("input", { bubbles: true }));
    form.querySelector(manageSelector).click();
    await wait(() => doc.getElementById("catalog-dialog").open);
    assert(doc.getElementById("task-detail").open && title.isConnected, "Original task detail DOM stays open beneath management");
    equal(doc.getElementById("catalog-title").textContent, person ? "Manage stakeholders" : "Manage meetings");
    const savePerson = async (name) => {
      const input = doc.querySelector('#catalog-form [name="name"]');
      input.value = name; input.dispatchEvent(new win.Event("input", { bubbles: true }));
      doc.getElementById("catalog-submit").click();
      await wait(() => doc.getElementById("catalog-status").textContent === "Saved locally");
    };
    doc.getElementById("catalog-new").click(); await savePerson("Overlay Alice");
    const newTag = () => [...form.querySelectorAll(`[${tagAttribute}]`)].find((tag) => tag.textContent.startsWith("Overlay"));
    await wait(() => newTag()?.textContent === "Overlay Alice");
    const personId = newTag().getAttribute(tagAttribute);
    doc.querySelector('[data-dismiss="catalog-dialog"]').click();
    assert(doc.getElementById("task-detail").open && form.elements.title === title, "Closing management restores the same detail session");
    newTag().click();
    if (person) {
      const reason = form.querySelector(".communication-row textarea");
      reason.value = "Keep this person note"; reason.dispatchEvent(new win.Event("input", { bubbles: true }));
    }
    form.querySelector(manageSelector).click();
    await wait(() => doc.getElementById("catalog-dialog").open);
    doc.querySelector(`[data-catalog-id="${personId}"]`).click();
    await savePerson("Overlay Alicia");
    await wait(() => newTag()?.textContent === "Overlay Alicia");
    if (person) equal(form.querySelector(".communication-row textarea").value, "Keep this person note");
    else equal(newTag().getAttribute("aria-pressed"), "true");
    doc.getElementById("catalog-delete").click(); doc.getElementById("catalog-submit").click();
    await wait(() => doc.getElementById("catalog-status").textContent.startsWith("Deleted"));
    assert(!form.querySelector(`[${tagAttribute}="${personId}"]`) && !form.querySelector(".communication-row"), "Deleting the linked catalog item refreshes the open draft");
    doc.querySelector('[data-dismiss="catalog-dialog"]').click(); doc.getElementById("detail-done").click();
    await wait(() => !doc.getElementById("task-detail").open);
    const saved = (await request("/api/state")).projects.find((item) => item.id === projectId).tasks[0];
    equal(saved.description, "Preserve my task notes"); equal(person ? saved.stakeholders : saved.scene_ids, person ? [] : ["weekly"]);
  } finally {
    frame?.remove(); if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (previous == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previous);
    if (previousView == null) localStorage.removeItem("proj_kanban_view"); else localStorage.setItem("proj_kanban_view", previousView);
  }
});

test("Board and Today At Risk and note buttons locate Attention without dispatching a move", () => {
  const next = structuredClone(initial);
  Object.assign(next.tasks[0], { attention_action: "at_risk", attention_note: "Investigate cause" });
  render(next);
  opened = []; moveActions = []; todayActions = [];
  for (const source of ["board", "today"]) {
    const controls = card("a", source).querySelectorAll('[data-action="attention"]');
    equal(controls.length, 2);
    equal(card("a", source).querySelector(".hold-mark").textContent, "At Risk");
    for (const button of controls) {
      equal(button.tagName, "BUTTON");
      button.click();
      equal(opened.at(-1), { id: "a", checks: false, attention: true });
    }
  }
  equal(moveActions, []); equal(todayActions, []);
  render();
});

test("Real UI: At Risk card shortcuts, single attention filter and grouped history persist through the API", async () => {
  assert(location.pathname === "/__tests__", "Use the isolated browser test server");
  const keys = ["proj_kanban_project", "proj_kanban_view", "proj_kanban_backlog"];
  const previous = keys.map(key => localStorage.getItem(key));
  let frame, projectId;
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, `Request failed: ${path}`); return response.json();
  };
  try {
    const state = await request("/api/projects", "POST", { name: "Attention integration" });
    projectId = state.projects.at(-1).id;
    for (const [title, action] of [["Risky task", "at_risk"], ["Clarify task", "clarify"], ["Follow up task", "follow_up"]]) {
      await request("/api/tasks", "POST", { project_id: projectId, title, attention_action: action, attention_note: "Original note" });
    }
    const tasks = (await request("/api/state")).projects.find(item => item.id === projectId).tasks;
    const target = tasks.find(item => item.title === "Risky task");
    localStorage.setItem(keys[0], projectId); localStorage.setItem(keys[1], "board"); localStorage.setItem(keys[2], "open");
    frame = el("iframe", { src: "/", title: "Attention integration", style: "width:1100px;height:800px" });
    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    const wait = async (predicate) => { const deadline = Date.now() + 8000; while (!predicate()) { assert(Date.now() < deadline, "Attention integration timed out"); await pause(20); } };
    await wait(() => doc.getElementById("board").getAttribute("aria-busy") === "false");
    for (const [id, value] of [["attention-filter", "at_risk"]]) {
      doc.getElementById(id).value = value; doc.getElementById(id).dispatchEvent(new win.Event("change", { bubbles: true }));
    }
    equal([...doc.querySelectorAll('#board .card[data-source="board"]')].map(node => node.dataset.taskId), [target.id]);
    assert(doc.getElementById("active-filters").textContent.includes("At Risk"), "At Risk has a removable attention filter chip");
    assert(!doc.getElementById("delivery_risk-filter"), "There is no second risk filter");
    doc.querySelector(`[data-task-id="${target.id}"] .hold-mark`).click();
    await wait(() => doc.getElementById("task-detail").open);
    const form = doc.getElementById("detail-form");
    equal(doc.activeElement, form.elements.attention_note);
    form.querySelector('[name="attention_action"][value="solve"]').closest("label").click();
    assert(!form.elements.delivery_risk, "There is no risk checkbox");
    form.elements.attention_note.value = "Investigate cause";
    form.elements.attention_note.dispatchEvent(new win.Event("input", { bubbles: true }));
    form.querySelector('[aria-label="Attention history"]').click();
    await wait(() => doc.getElementById("history-dialog").open);
    equal(doc.getElementById("history-title").textContent, "Attention · history");
    const content = doc.getElementById("history-content").textContent;
    assert(content.includes("At Risk") && content.includes("Solve") && content.includes("Investigate cause"), "Group history shows category and note changes with readable labels");
    assert(!form.querySelector('[aria-label="Attention note history"]'), "Note uses the shared history entry");
    const names = [...doc.querySelectorAll("#history-content tbody tr")].map(row => row.children[1].textContent);
    assert(names.includes("Attention") && names.includes("Attention note"), "Shared history contains both fields");
    assert(names.every(name => ["Attention", "Attention note"].includes(name)), "Shared history excludes unrelated fields");
    doc.querySelector('[data-dismiss="history-dialog"]').click();
    doc.getElementById("detail-close").click();
    await wait(() => !doc.getElementById("task-detail").open);
    const saved = (await request("/api/state")).projects.find(item => item.id === projectId).tasks.find(item => item.id === target.id);
    equal(saved.attention_action, "solve"); assert(!("delivery_risk" in saved)); equal(saved.attention_note, "Investigate cause"); equal(saved.status, "backlog");
    assert(!saved.action_log.some(row => ["stress_type", "block_reason"].includes(row.field_name)), "Compatibility mirrors do not duplicate canonical logs");
  } finally {
    frame?.remove();
    if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    keys.forEach((key, index) => previous[index] == null ? localStorage.removeItem(key) : localStorage.setItem(key, previous[index]));
  }
});

test("Task detail resizes its content, keeps actions visible and resets without saving", async () => {
  const dialog = document.getElementById("task-detail");
  try {
    await detail.open("b");
    writes = [];
    const resetSize = document.getElementById("detail-reset-size");
    assert(resetSize.hidden, "Reset size is hidden at the default size");
    const original = dialog.getBoundingClientRect();
    equal(getComputedStyle(dialog).resize, "both");
    assert(original.width <= innerWidth - 24 + 1 && original.height <= innerHeight - 24 + 1, "Default fits viewport");
    if (innerWidth >= 1304) assert(original.width >= 1279, "Wider desktop default");
    if (innerHeight >= 844) assert(original.height >= 819, "Taller desktop default");
    const form = document.getElementById("detail-form"), draft = form.elements.description.value;
    dialog.style.width = "700px";
    dialog.style.height = "450px";
    await pause(0);
    assert(!resetSize.hidden, "Reset size appears after resizing");
    const resized = dialog.getBoundingClientRect();
    const shell = dialog.querySelector(".dialog-shell").getBoundingClientRect();
    assert(Math.abs(shell.height - (resized.height - 2)) < 2, "Shell follows dialog height");
    const footer = dialog.querySelector(".detail-footer").getBoundingClientRect();
    assert(footer.bottom <= resized.bottom && footer.top > resized.top, "Save actions stay visible");
    assert(await detail.close(), "Unchanged task closes");
    await detail.open("b");
    equal(dialog.style.height, "450px");
    equal(dialog.style.width, "700px");
    assert(!resetSize.hidden, "Reset size remains available when reopening a resized dialog");
    document.getElementById("detail-reset-size").click();
    equal(dialog.style.height, ""); equal(dialog.style.width, "");
    assert(resetSize.hidden, "Reset size hides immediately after restoring the default");
    assert(Math.abs(dialog.getBoundingClientRect().height - original.height) < 1, "Reset restores default height");
    equal(form.elements.description.value, draft);
    equal(writes, []);
  } finally {
    dialog.style.removeProperty("width"); dialog.style.removeProperty("height");
    await detail.close();
  }
});

test("Task detail resize releases never close it, but a genuine backdrop click does", async () => {
  const dialog = document.getElementById("task-detail");
  const pointer = (type, x, y, target = dialog) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  const click = (x, y) => dialog.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
  try {
    await detail.open("b");
    writes = [];
    const rect = dialog.getBoundingClientRect(), x = rect.right - 3, y = rect.bottom - 3;
    pointer("pointerdown", x, y);
    pointer("pointerup", x, y); click(x, y);
    await pause(0);
    assert(detail.isOpen, "Click on native resize grip stays open");
    pointer("pointerdown", x, y);
    pointer("pointerup", 2, 2); click(2, 2);
    await pause(0);
    assert(detail.isOpen, "Resize release outside dialog stays open");
    pointer("pointerdown", rect.left + 30, rect.top + 30, dialog.querySelector(".detail-heading"));
    pointer("pointerup", 2, 2); click(2, 2);
    await pause(0);
    assert(detail.isOpen, "Content drag-out stays open");
    pointer("pointerdown", 2, 2);
    pointer("pointercancel", 2, 2); click(2, 2);
    await pause(0);
    assert(detail.isOpen, "Canceled backdrop gesture stays open");
    equal(writes, []);
    pointer("pointerdown", 2, 2);
    pointer("pointerup", 2, 2); click(2, 2);
    await pause(20);
    assert(!detail.isOpen, "Actual backdrop click still closes");
  } finally { await detail.close(); }
});

test("At Risk remains selected and unchanged in every task-detail status", async () => {
  const original = structuredClone(store.state);
  try {
    for (const status of ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]) {
      Object.assign(store.task("b"), { status, attention_action: "at_risk", attention_note: "Missing access" });
      writes = [];
      await detail.open("b", { attention: true });
      const form = document.getElementById("detail-form");
      equal(form.elements.attention_action.value, "at_risk");
      for (const input of form.querySelectorAll("input[placeholder], textarea[placeholder]")) {
        assert(!/\p{Script=Han}/u.test(input.placeholder), `${status}: ${input.name} has an English-only placeholder`);
      }
      assert(!form.elements.delivery_risk, "At Risk is just a category");
      equal(document.activeElement, form.elements.attention_note);
      assert(!form.querySelector(".detail-attention-group").textContent.includes("Action not specified"), "No unspecified category is displayed");
      assert(await detail.close(), "At Risk does not create a validation gate");
      equal(writes.length, 0);
      equal(store.task("b").attention_action, "at_risk");
    }
  } finally { await detail.close(); store.state = original; }
});

test("One shared Attention history commits category and note drafts and refuses failed-save navigation", async () => {
  const original = structuredClone(store.state);
  try {
    Object.assign(store.task("b"), { attention_action: "none", attention_note: "" });
    attentionHistoryRequests = []; writes = [];
    await detail.open("b", { attention: true });
    const form = document.getElementById("detail-form");
    equal(form.querySelectorAll('.detail-attention-group .field-history-button').length, 1);
    const heading = form.querySelector('.detail-attention-group .attention-note-heading');
    equal(heading.querySelector('label').textContent, "Attention note");
    assert(heading.lastElementChild.matches('[aria-label="Attention history"]'), "Shared history is at the end of the note heading");
    assert(!form.querySelector('fieldset[aria-label="Attention"] .field-history-button'), "Category has no separate history entry");
    const choices = [...form.querySelectorAll('.detail-attention-group .choice-option')];
    assert(choices.every(choice => Math.abs(choice.getBoundingClientRect().top - choices[0].getBoundingClientRect().top) < 1), "All six attention categories stay on one row");
    const options = choices[0].parentElement;
    assert(options.scrollWidth <= options.clientWidth + 1, "Compact categories fit without scrolling at the standard dialog width");
    const historyRect = heading.lastElementChild.getBoundingClientRect();
    assert(Math.abs(historyRect.right - heading.getBoundingClientRect().right) < 1, "Shared history aligns to the far right");
    assert(!form.querySelector('[aria-label="Attention note history"]'), "No duplicate note-history entry");
    failSave = true;
    clickChoice(form, "attention_action", "at_risk");
    form.elements.attention_note.value = "Alex provides access";
    form.elements.attention_note.dispatchEvent(new Event("input", { bubbles: true }));
    form.querySelector('[aria-label="Attention history"]').click();
    await pause(0);
    equal(attentionHistoryRequests, []);
    equal(form.elements.attention_note.value, "Alex provides access");
    assert(detail.isOpen && detail.dirty, "Failed history navigation keeps the draft");
    failSave = false;
    form.querySelector('[aria-label="Attention history"]').click();
    await pause(0);
    equal(attentionHistoryRequests.at(-1), { id: "b", field: "attention" });
    const commit = writes.at(-1);
    assert(commit.record_log && commit.attention_action === "at_risk", "History commits the whole attention snapshot");
    equal(commit.log_origin.attention_action, "none");
    assert(!("delivery_risk" in commit), "Retired risk flag is never saved");
    equal(commit.attention_note, "Alex provides access");
    form.querySelector('[aria-label="Attention history"]').click();
    await pause(0);
    equal(attentionHistoryRequests.at(-1), { id: "b", field: "attention" });
    equal(writes.at(-1), commit);
    assert(await detail.close(), "History never changes workflow status");
  } finally { failSave = false; await detail.close(); store.state = original; }
});

test("Attention has English-only category hints and note placeholders", async () => {
  const original = structuredClone(store.state);
  try {
    await detail.open("b");
    const form = document.getElementById("detail-form");
    const group = form.querySelector('fieldset[aria-label="Attention"]');
    equal(group.querySelector("legend").textContent, "Attention");
    equal(form.querySelector("[data-current-status]").textContent, "Defining");
    equal(group.querySelectorAll("input").length, 6);
    for (const item of ATTENTION_ACTIONS) {
      const option = group.querySelector(`input[value="${item.id}"]`).closest("label");
      hoverPreview(option);
      equal(document.getElementById("check-tooltip").querySelector(".tooltip-question").textContent, item.label);
      equal(document.getElementById("check-tooltip").querySelector(".tooltip-value strong").textContent, item.hint);
    }
    clickChoice(form, "attention_action", "clarify");
    const note = form.elements.attention_note;
    equal(note.placeholder, attentionNotePrompt("clarify"));
    note.value = "Confirm acceptance with owner";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    clickChoice(form, "attention_action", "at_risk");
    equal(note.placeholder, attentionNotePrompt("at_risk"));
    equal(note.value, "Confirm acceptance with owner");
    assert(await detail.close(), "At Risk must save and close");
    equal(store.task("b").attention_action, "at_risk");
    equal(store.task("b").status, "defining");
    await detail.open("b");
    assert(form.querySelector('input[name="attention_action"][value="at_risk"]').checked, "At Risk survives reopening");
    clickChoice(form, "attention_action", "clarify");
    equal(form.elements.attention_note.value, "Confirm acceptance with owner");
    clickChoice(form, "attention_action", "at_risk");
    assert(await detail.close(), "At Risk must save and close after switching");
    equal(store.task("b").attention_action, "at_risk");
    equal(store.task("b").status, "defining");
    const taskCard = cardView(store.task("b"), { rules });
    document.body.append(taskCard);
    try {
      const badge = taskCard.querySelector(".hold-mark");
      equal(badge.textContent, "At Risk");
      assert(!taskCard.querySelector(".delivery-risk-mark"), "There is just one attention badge");
      equal(getComputedStyle(badge).color, "rgb(180, 35, 24)");
      hoverPreview(badge);
      const text = document.getElementById("check-tooltip").textContent;
      assert(text.includes("At Risk") && text.includes("acceptance goal") && text.includes("Confirm acceptance with owner"), "Preview combines definition and note");
      badge.focus();
      assert(!document.getElementById("check-tooltip").hidden, "Keyboard focus also previews attention");
    } finally { taskCard.remove(); }
    Object.assign(store.task("b"), { status: "delivering" });
    await detail.open("b");
    equal(form.querySelector("[data-current-status]").textContent, "Delivering");
    assert(!form.textContent.includes("actual value in Fit"), "Delivering guidance does not occupy a paragraph");
    assert(form.querySelector('[data-check-preview="fit"]').dataset.previewHint.includes("actual" ) || form.querySelector('[data-check-preview="fit"]').dataset.previewHint.includes("Value"), "Guidance remains in hover previews");
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Missing current-stage required checks highlight and preview without blocking save or close", async () => {
  const original = structuredClone(store.state);
  try {
    for (const [status, ids] of Object.entries({ backlog: ["pain", "value"], defining: ["scope", "deliverable", "criteria", "class", "who"], in_progress: ["ship", "approach"], blocked: ["stuck", "wait", "when"], delivering: ["verify", "fit", "next"] })) {
      Object.assign(store.task("b"), { status, checks: {}, action_log: [] });
      await detail.open("b");
      const form = document.getElementById("detail-form");
      equal(form.querySelectorAll(".missing-required").length, { backlog: 7, defining: 7, in_progress: 9, blocked: 8, delivering: 10 }[status]);
      assert(form.checkValidity(), "Required stage hints must not affect native validation");
      assert([...form.querySelectorAll(".required-check-hint")].every(node => node.hidden && !node.textContent), "Missing checks do not display workflow-reminder paragraphs");
      const input = form.querySelector(`[data-check="${ids[0]}"]`);
      input.focus();
      input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      assert(!input.hasAttribute("data-tooltip"), "Focus does not open required-stage instructions");
      assert(document.getElementById("check-tooltip").hidden, "Missing input has no required popup");
      const tag = form.querySelector(`[data-check-preview="${ids[0]}"]`);
      const item = Object.values(QUESTIONS).flat().find((question) => question.id === ids[0]);
      hoverPreview(tag);
      equal(document.getElementById("check-tooltip").querySelector(".tooltip-question").textContent, item.hint);
      equal(document.getElementById("check-tooltip").querySelector(".tooltip-value").textContent, "Not answered");
      tooltips.hide();
      input.value = "A short answer";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      assert(!input.closest("label").classList.contains("missing-required"), "Answer removes highlight immediately");
      assert(!input.hasAttribute("data-tooltip"), "Answer removes required popup");
      await Promise.resolve();
      assert(document.getElementById("check-tooltip").hidden, "Answer dismisses the open required popup");
      input.value = "   ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      assert(input.closest("label").classList.contains("missing-required"), "Whitespace restores highlight");
      assert(await detail.close(), "Missing answers still allow saving and closing");
    }
    store.workflow = { ...rules, required_checks: { in_progress: ["risk"] } };
    Object.assign(store.task("b"), { status: "in_progress", checks: {} });
    await detail.open("b");
    equal(document.querySelectorAll(".missing-required").length, 8);
    assert(document.querySelector('[data-check="risk"]').closest("label").classList.contains("missing-required"), "Use authoritative required-check metadata");
    assert(await detail.close(), "Custom required metadata is also non-blocking");
  } finally {
    await detail.close(); store.state = original; store.workflow = rules;
  }
});

test("Detail omits missing-answer boilerplate but retains real validation errors", async () => {
  const original = structuredClone(store.state);
  try {
    Object.assign(store.task("b"), { status: "delivering", checks: {}, action_log: [] });
    await detail.open("b");
    const form = document.getElementById("detail-form");
    form.querySelector('[data-check-preview="find"]').click();
    const find = form.querySelector('[data-check="find"]');
    assert(find.closest("label").classList.contains("missing-required"), "Past checks keep their missing marker");
    assert([...form.querySelectorAll(".required-check-hint")].every(node => node.hidden && !node.textContent), "Expanded past checks do not add reminder text");
    assert(!/Missing answer from|Required in|Saving and closing are not blocked/.test(form.textContent), "Workflow boilerplate never appears in task details");
    assert(await detail.close(), "Missing answers still allow closing a draft");
    Object.assign(store.task("b"), { status: "defining", checks: { class: "invalid-choice" }, action_log: [] });
    await detail.open("b");
    const decision = form.querySelector('[data-check="class"]').closest("fieldset"), error = decision.querySelector(".required-check-hint");
    assert(!error.hidden && error.textContent === "Choose one of the listed answers.", "Invalid values retain their actual error explanation");
    assert(decision.querySelector('[aria-invalid="true"]'), "Invalid values retain accessible error state");
    clickChoice(form, "check-class", "decided");
    assert(error.hidden && !error.textContent, "Correcting the value clears its error text");
    assert(await detail.close(), "Corrected values save normally");
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Defining uses one permanent definition editor without a duplicate summary; Who stays required", async () => {
  const original = structuredClone(store.state);
  try {
    Object.assign(store.task("b"), { status: "defining", checks: { class: "suggestion", scope: "Scope", deliverable: "Export" } });
    await detail.open("b");
    const form = document.getElementById("detail-form"), agreement = form.querySelector(".work-agreement");
    equal([...agreement.querySelectorAll("[data-check-preview]")].map(b => b.dataset.checkPreview), ["scope", "deliverable", "criteria", "who", "class"]);
    equal(form.querySelectorAll('[data-check="class"]').length, 3);
    const who = form.querySelector('[data-check="who"]');
    equal(who.tagName, "INPUT");
    assert(who.closest("label").classList.contains("missing-required"), "Who field keeps its missing marker without tinting the input");
    assert(getComputedStyle(who).borderTopColor !== "rgb(217, 45, 32)", "Missing input is not painted red");
    equal(getComputedStyle(who.closest(".current-check").querySelector(".check-tag")).borderTopColor, "rgb(217, 45, 32)");
    equal(who.getAttribute("aria-required"), "true");
    equal(who.getAttribute("aria-invalid"), "true");
    assert(who.closest(".current-check").querySelector(".required-star"), "Who tag explicitly marks required");
    assert(form.querySelector(".task-definition").contains(agreement), "Work agreement belongs to the permanent definition");
    assert(!form.querySelector(".defining-checks, [data-definition-check]"), "Defining does not repeat the agreement tags");
    assert(![...form.querySelectorAll(".detail-checks > .detail-section > h3")].some(node => node.textContent === "Current checks"), "Defining has no empty current-checks panel");
    who.value = "Alex"; who.dispatchEvent(new Event("input", { bubbles: true }));
    assert(!who.closest("label").classList.contains("missing-required"), "Typing removes the red input state immediately");
    assert(form.querySelector('[data-check-preview="who"]').classList.contains("filled"), "The original tag updates from the same value");
    const node = cardView(store.task("b"), { rules });
    assert(node.querySelector('[data-check-id="class"]').classList.contains("decision-suggestion"), "Decision tag has semantic color");
    assert(!node.textContent.includes("3/5") && !node.textContent.includes("Missing:"), "Cards omit readiness text");
    assert(await detail.close(), "Incomplete drafts still save");
    Object.assign(store.task("b"), { status: "in_progress", checks: {} });
    await detail.open("b");
    assert(!form.querySelector(".defining-checks"), "Other states use ordinary current editors");
    assert(form.querySelector('[data-check="who"]').closest("label").classList.contains("missing-required"), "Agreement gaps remain highlighted in every status");
    assert(!form.querySelector(".agreement-gap") && !form.textContent.includes("Previous agreement incomplete"), "No extra agreement-gap reminder in any status");
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Permanent task definitions are unique in every status and untouched tasks write nothing", async () => {
  const original = structuredClone(store.state);
  try {
    for (const status of ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]) {
      for (const checks of [{ pain: "A concrete difficulty", value: "A useful change" }, {}]) {
        Object.assign(store.task("b"), { status, checks: structuredClone(checks), action_log: [] });
        writes = [];
        await detail.open("b");
        const form = document.getElementById("detail-form"), definition = form.querySelector(".task-definition");
        assert(definition && !definition.hidden, `${status}: task definition is always present`);
        const dialog = document.getElementById("task-detail");
        assert(dialog.scrollWidth <= dialog.clientWidth + 1, "Hidden definition labels do not widen the dialog");
        equal([...definition.querySelectorAll("[data-check-preview]")].map(node => node.dataset.checkPreview), ["pain", "value", "scope", "deliverable", "criteria", "who", "class"]);
        for (const id of ["pain", "value", "scope", "deliverable", "criteria", "who"]) {
          equal(form.querySelectorAll(`[data-check="${id}"]`).length, 1);
          equal(form.querySelectorAll(`[data-check-preview="${id}"]`).length, 1);
          assert(!form.querySelector(`.other-checks [data-check-preview="${id}"]`), `${id} never appears in Other checks`);
        }
        equal(form.querySelector('[data-check="pain"]').value, checks.pain || "");
        equal(form.querySelector('[data-check="value"]').value, checks.value || "");
        assert(!form.querySelector(".defining-checks, [data-definition-check]"), "No duplicate definition summary");
        if (["backlog", "defining"].includes(status)) assert(![...form.querySelectorAll(".detail-checks > .detail-section > h3")].some(node => node.textContent === "Current checks"), "No empty Current checks section");
        assert(await detail.close(), `${status}: unchanged definitions can close`);
        equal(writes.length, 0);
        equal(store.task("b").checks, checks);
      }
    }
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Permanent Pain and Value preserve drafts through history, failed saves and reopening", async () => {
  const original = structuredClone(store.state);
  try {
    Object.assign(store.task("b"), { status: "defining", checks: { pain: "Original pain", value: "Original value", scope: "Focus", deliverable: "Output", criteria: "Evidence", who: "Owner", class: "decided" }, action_log: [] });
    writes = [];
    await detail.open("b", { checkId: "pain" });
    const form = document.getElementById("detail-form"), editor = document.getElementById("check-editor");
    const pain = form.querySelector('[data-check="pain"]'), value = form.querySelector('[data-check="value"]');
    assert(editor.parentElement === pain.closest(".current-check"), "Card navigation locates the original Pain editor");
    assert(!editor.querySelector("[data-check]"), "History never creates a second input");
    failSave = true;
    pain.value = "Observed difficulty"; pain.dispatchEvent(new Event("input", { bubbles: true }));
    value.value = "Expected improvement"; value.dispatchEvent(new Event("input", { bubbles: true }));
    form.querySelector('[data-check-preview="value"]').click();
    assert(editor.parentElement === value.closest(".current-check"), "Value history stays beneath its original input");
    equal(await detail.close(), false);
    assert(detail.isOpen && detail.dirty && !document.getElementById("retry-save").hidden, "Failed save keeps the definition draft and retry");
    equal(pain.value, "Observed difficulty"); equal(value.value, "Expected improvement");
    failSave = false;
    assert(await detail.close(), "The same definition draft can recover");
    equal(store.task("b").checks.pain, "Observed difficulty"); equal(store.task("b").checks.value, "Expected improvement");
    equal(store.task("b").action_log.filter(row => ["pain", "value"].includes(row.field_name)).length, 2);
    equal(store.task("b").status, "defining");
    Object.assign(store.task("b"), { status: "in_progress" });
    await detail.open("b", { checkId: "value" });
    equal(form.querySelector('[data-check="pain"]').value, "Observed difficulty");
    equal(form.querySelector('[data-check="value"]').value, "Expected improvement");
    assert(!editor.querySelector("[data-check]"), "Reopening preserves one editor per definition field");
    assert(await detail.close(), "A later status retains the same definition");
  } finally { failSave = false; await detail.close(); store.state = original; tooltips.hide(); }
});

test("All statuses use left definition tags and short input placeholders without changing shared forms", async () => {
  const original = structuredClone(store.state);
  let expectedLayout = null;
  try {
    for (const status of ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]) {
      Object.assign(store.task("b"), { status, checks: { pain: "Original pain", value: "Original value", scope: "Focus", deliverable: "Output", criteria: "Evidence", who: "Owner", class: "decided" }, action_log: [] });
      await detail.open("b");
      const form = document.getElementById("detail-form"), definition = form.querySelector(".task-definition");
      const rows = [...definition.querySelectorAll(".definition-check > .current-check-row")];
      equal(rows.length, 7);
      assert(!definition.querySelector(".definition-question, .definition-prompt, .definition-separator"), "Questions do not occupy a separate row");
      const layout = [];
      for (const row of rows) {
        const tag = row.querySelector("[data-check-preview]"), id = tag.dataset.checkPreview;
        const item = Object.values(QUESTIONS).flat().find(item => item.id === id);
        assert(row.children[0] === tag && tag.querySelector("svg"), "The tag and history icon sit on the left");
        equal(tag.dataset.previewHint, item.hint);
        const input = definition.querySelector(`[data-check="${id}"]`);
        assert(tag.getBoundingClientRect().right <= input.getBoundingClientRect().left, "The original input sits to the right of its tag");
        if (input.type !== "radio") {
          equal(input.placeholder, item.prompt);
          equal(input.getAttribute("aria-label"), `${item.label}: ${item.prompt}`);
        } else assert(!input.hasAttribute("placeholder"), "Decide remains a fixed choice, not a text input");
        if (input.tagName === "TEXTAREA") equal(input.rows, 1);
        layout.push([id, input.placeholder || "", getComputedStyle(row).gridTemplateColumns.split(" ")[0], input.tagName]);
      }
      if (expectedLayout) equal(layout, expectedLayout); else expectedLayout = layout;
      if (status === "defining") {
        const pain = definition.querySelector('[data-check="pain"]');
        pain.value = ""; pain.dispatchEvent(new Event("input", { bubbles: true }));
        assert(pain.getAttribute("aria-invalid") === "true", "Existing past-check feedback remains intact");
        equal(pain.placeholder, QUESTIONS.backlog[0].prompt);
        assert(pain.getAttribute("aria-label").includes(QUESTIONS.backlog[0].prompt), "The short question remains accessible after validation refresh");
        assert(pain.matches(":placeholder-shown"), "An empty answer shows the short question, not a stored answer");
        pain.value = "Original pain"; pain.dispatchEvent(new Event("input", { bubbles: true }));
        assert(!pain.matches(":placeholder-shown"), "An existing answer hides the placeholder without changing the answer");
      }
      assert(!form.querySelector(".other-checks [data-definition-question]"), "Guidance does not leak into other-stage editors");
      assert(!cardView(store.task("b"), { rules }).querySelector("[data-definition-question]"), "Cards retain compact tags");
      assert(await detail.close(), "Guidance does not introduce a save gate");
    }
    const compact = questionField(QUESTIONS.defining.find(item => item.id === "scope"), "", { required: true, compact: true });
    assert(compact.querySelector(".field-hint").hidden && !compact.querySelector("[data-definition-question]"), "Move confirmations keep compact shared rendering");
    const creation = questionField(QUESTIONS.backlog[0], "", { required: true });
    assert(creation.querySelector("[data-check]").required && !creation.querySelector("[data-definition-question]"), "Creation retains its existing shared rendering and validation");
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("All statuses show field-specific placeholders in Current and Other check editors", async () => {
  const original = structuredClone(store.state);
  try {
    for (const status of ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]) {
      Object.assign(store.task("b"), { status, checks: {}, action_log: [] });
      writes = [];
      await detail.open("b");
      const form = document.getElementById("detail-form");
      const checkPlaceholder = (input, item) => {
        if (item.type === "date") {
          equal(input.type, "date");
          assert(!input.hasAttribute("placeholder"), "Dates retain the native date input");
        } else {
          equal(input.placeholder, item.prompt);
          equal(input.getAttribute("aria-label"), `${item.label}: ${item.prompt}`);
          assert(input.matches(":placeholder-shown"), `${status}: ${item.id} shows guidance when empty`);
        }
        equal(input.value, "");
        assert(!input.required, "Guidance never adds a native save gate");
      };
      for (const item of QUESTIONS[status] || []) {
        if (["pain", "value", "class", "who", "scope", "deliverable", "criteria"].includes(item.id)) continue;
        checkPlaceholder(form.querySelector(`[data-check="${item.id}"]`), item);
      }
      for (const tag of form.querySelectorAll('.other-checks [data-check-preview]')) {
        const item = Object.values(QUESTIONS).flat().find(item => item.id === tag.dataset.checkPreview);
        tag.click();
        const editor = document.getElementById("check-editor");
        const input = editor.querySelector(`[data-check="${item.id}"]`);
        checkPlaceholder(input, item);
        if (item.type !== "date") {
          // Change only the DOM to verify placeholder visibility without saving an answer.
          input.value = "Existing answer";
          assert(!input.matches(":placeholder-shown"), "Filled answers hide the guidance");
          equal(input.placeholder, item.prompt);
          input.value = "";
        }
        tag.click();
      }
      assert(await detail.close(), "Empty checks still allow saving and closing");
      equal(writes.length, 0);
      equal(store.task("b").checks, {});
    }
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Real UI: definition input placeholders fit narrow and short viewports", async () => {
  const previousProject = localStorage.getItem("proj_kanban_project"), previousView = localStorage.getItem("proj_kanban_view");
  localStorage.setItem("proj_kanban_project", "browser"); localStorage.setItem("proj_kanban_view", "board");
  try {
    for (const [width, height, taskId] of [[320, 640, "defining"], [320, 640, "in_progress"], [360, 640, "defining"], [360, 640, "in_progress"], [1000, 600, "defining"], [1000, 600, "in_progress"]]) {
      const frame = el("iframe", { src: "/", width, height, style: "position:fixed;left:-2000px;top:0;border:0", title: `Definition responsive check: ${taskId} at ${width}` });
      const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
      document.body.append(frame);
      try {
        await loaded;
        const doc = frame.contentDocument, win = frame.contentWindow;
        const wait = async (check) => { const deadline = Date.now() + 8000; while (!check()) { assert(Date.now() < deadline, "Definition UI timed out"); await pause(20); } };
        await wait(() => doc.getElementById("board").getAttribute("aria-busy") === "false");
        const card = doc.querySelector(`.card[data-task-id="${taskId}"][data-source="board"]`);
        assert(card, "Seeded task remains available in both statuses");
        card.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        const dialog = doc.getElementById("task-detail");
        await wait(() => dialog.open);
        const form = doc.getElementById("detail-form"), rows = [...form.querySelectorAll(".task-definition .definition-check > .current-check-row")];
        equal(rows.length, 7);
        for (const row of rows) {
          const bounds = row.getBoundingClientRect(), input = row.querySelector("[data-check]"), rect = input.getBoundingClientRect();
          assert(rect.width > 0 && rect.right <= bounds.right + 1, "Answers stay within the same field width");
          assert(row.querySelector("[data-check-preview]").getBoundingClientRect().right <= rect.left, "Tags remain left of the input in both statuses");
          if (input.type !== "radio") {
            const item = Object.values(QUESTIONS).flat().find(item => item.id === input.dataset.check);
            equal(input.placeholder, item.prompt);
            assert(input.getAttribute("aria-label").includes(item.prompt), "The complete English template remains accessible even in a narrow single-line input");
            const answer = input.value;
            input.value = "";
            try {
              assert(input.matches(":placeholder-shown"), "Empty inputs show the English template");
              assert(input.scrollWidth <= input.clientWidth + 1, "Longer templates wrap inside textareas without horizontal overflow");
            } finally { input.value = answer; }
            equal(win.getComputedStyle(input, "::placeholder").opacity, "0.65");
          }
        }
        const footer = dialog.querySelector(".detail-footer").getBoundingClientRect();
        assert(dialog.scrollWidth <= dialog.clientWidth + 1, "Guidance and hidden choice labels do not introduce horizontal scrolling");
        assert(footer.top >= 0 && footer.bottom <= height && footer.height <= 44, "Save controls remain visible and compact");
        assert(form.scrollHeight <= form.clientHeight + 1, "Only the existing detail scroll region grows");
        doc.getElementById("detail-close").click();
        await wait(() => !dialog.open);
      } finally { frame.remove(); }
    }
  } finally {
    if (previousProject == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previousProject);
    if (previousView == null) localStorage.removeItem("proj_kanban_view"); else localStorage.setItem("proj_kanban_view", previousView);
  }
});

test("Detail marks past checks and universal agreement gaps; cards stay current-only", async () => {
  const original = structuredClone(store.state);
  try {
    for (const status of ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]) {
      Object.assign(store.task("b"), { status, checks: {}, action_log: status === "blocked" ? [{ field_name: "status", origin_state: "defining", new_state: "blocked" }] : [] });
      await detail.open("b");
      const form = document.getElementById("detail-form");
      equal([...form.querySelectorAll(".agreement-fields [data-check-preview]")].map(node => node.dataset.checkPreview), ["scope", "deliverable", "criteria", "who", "class"]);
      for (const button of form.querySelectorAll(".work-agreement [data-check-preview]")) {
        assert(button.classList.contains("check-attention"), `${status}: agreement gap is red`);
        assert(!button.querySelector(".required-star").hidden, `${status}: agreement gap has a star`);
      }
      const pain = form.querySelector('[data-check-preview="pain"]');
      equal(pain.classList.contains("check-attention"), true);
      const find = form.querySelector('[data-check-preview="find"]');
      equal(find.classList.contains("check-attention"), ["delivering", "archived"].includes(status));
      const stuck = form.querySelector('[data-check-preview="stuck"]');
      equal(stuck.classList.contains("check-attention"), status === "blocked");
      const taskCard = cardView(store.task("b"), { rules });
      equal([...taskCard.querySelectorAll("[data-check-id]")].map((node) => node.dataset.checkId), (QUESTIONS[status] || []).map((item) => item.id));
      assert(await detail.close(), "Missing checks never block closing");
    }
    Object.assign(store.task("b"), { status: "delivering", checks: {}, action_log: [] });
    await detail.open("b");
    const form = document.getElementById("detail-form");
    const past = form.querySelector('[data-check-preview="pain"]');
    past.click();
    const input = form.querySelector('[data-check="pain"]');
    assert(input.closest("label").classList.contains("missing-required"), "Past-check editor is red too");
    input.value = "Manual work"; input.dispatchEvent(new Event("input", { bubbles: true }));
    assert(!past.classList.contains("check-attention") && past.querySelector(".required-star").hidden, "Filling a past check clears red and star immediately");
    const who = form.querySelector('[data-check="who"]');
    who.value = "Alex"; who.dispatchEvent(new Event("input", { bubbles: true }));
    const whoTag = form.querySelector('[data-check-preview="who"]');
    assert(!whoTag.classList.contains("check-attention") && whoTag.querySelector(".required-star").hidden, "Universal agreement highlight clears immediately");
    assert(await detail.close(), "Other missing checks do not block saving");
    await detail.open("b");
    assert(!form.querySelector('[data-check-preview="pain"]').classList.contains("check-attention"), "Filled past checks survive reopening");
  } finally { await detail.close(); store.state = original; tooltips.hide(); }
});

test("Untouched legacy scope drafts can be recorded as alignment without editing again", async () => {
  const original = structuredClone(store.state), mutate = store.mutate;
  let migrations = 0, confirmations = 0;
  try {
    Object.assign(store.task("b"), { checks: { scope: "Expanded", deliverable: "Export", criteria: "Pass" }, scope_reference: "Original",
      scope_pending: { id: "legacy", before: "Original", after: "Expanded", kind: "actual", change: "Expand", resolution: "Owner agrees" } });
    store.mutate = async function(path, options) {
      const task = this.task("b");
      if (path.endsWith("/agreement")) {
        equal(options.body.pending_id, "migrated");
        equal(options.body.expected_agreement, { class: "", who: "", scope: "Expanded", deliverable: "Export", criteria: "Pass" });
        equal(options.body.operation, "align"); equal(options.body.note, "Expand\nOwner agrees");
        confirmations++;
        task.agreement_reference = { ...task.checks };
        delete task.agreement_pending; delete task.scope_pending;
        task.agreement_note = "";
        return this.state;
      }
      migrations++;
      task.agreement_pending = { id: "migrated", before: { ...task.checks, scope: "Original" }, after: { ...task.checks } };
      return this.state;
    };
    await detail.open("b");
    assert(document.querySelector(".agreement-alignment").hidden, "Alignment does not auto-expand");
    document.querySelector(".agreement-realign-button").click();
    equal(document.querySelectorAll(".agreement-alignment textarea").length, 1);
    document.querySelector(".agreement-alignment .button.primary").click();
    const end = Date.now() + 3000;
    while (!document.querySelector(".agreement-alignment").hidden) { assert(Date.now() < end, "Legacy alignment timed out"); await pause(10); }
    equal(migrations, 1); equal(confirmations, 1);
    assert(document.querySelector(".scope-management").hidden, "No empty management block remains after confirmation");
  } finally { await detail.close(); store.state = original; store.mutate = mutate; }
});

test("Task detail shows only its current status and saves a one-click choice", async () => {
  writes = [];
  await detail.open("b");
  const form = document.getElementById("detail-form");
  equal([...form.querySelectorAll("select")].filter((node) => !node.closest(".collaboration-editor")).length, 0);
  equal(form.querySelectorAll("button[data-status]").length, 0);
  equal(form.querySelector("[data-current-status]").dataset.currentStatus, "defining");
  assert(form.querySelector(".detail-heading").contains(form.querySelector("[data-current-status]")), "Status belongs alongside the title");
  clickChoice(form, "priority", "1");
  clickChoice(form, "attention_action", "align");
  form.querySelector('[data-check-preview="class"]').click();
  clickChoice(form, "check-class", "idea");
  assert(await detail.close(), "The changed detail must save and close");
  equal(writes.at(-1).priority, 1); equal(writes.at(-1).attention_action, "align"); equal(writes.at(-1).checks.class, "idea");
  assert(writes.some((body) => !body.record_log), "Choice changes must save immediately");
  assert(writes.at(-1).record_log, "Closing still records the net-change log");
  assert(writes.every((body) => !("status" in body)), "Autosave must never change status");
});

test("A reverted agreement edit can be recorded without a missing-pending UI error", async () => {
  const original = structuredClone(store.state), mutate = store.mutate;
  let recorded = 0;
  try {
    const checks = { scope: "Original", deliverable: "Export", criteria: "Pass" };
    Object.assign(store.task("b"), { checks: { ...checks, scope: "Expanded" }, agreement_reference: checks,
      agreement_pending: { id: "pending", before: checks, after: { ...checks, scope: "Expanded" } } });
    store.mutate = async function(path, options) {
      if (path.endsWith("/agreement")) { equal(options.body.pending_id, ""); equal(options.body.operation, "align"); recorded++; return this.state; }
      Object.assign(this.task("b"), options.body);
      delete this.task("b").agreement_pending;
      return this.state;
    };
    await detail.open("b");
    document.querySelector(".agreement-realign-button").click();
    const scope = document.querySelector('[data-check="scope"]');
    scope.value = "Original"; scope.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".agreement-alignment .button.primary").click();
    const end = Date.now() + 3000;
    while (!document.querySelector(".agreement-alignment").hidden) { assert(Date.now() < end, "Reverted alignment timed out"); await pause(10); }
    equal(recorded, 1);
    assert(document.querySelector(".agreement-alignment .field-error").hidden, "No missing-pending error is displayed");
  } finally { await detail.close(); store.state = original; store.mutate = mutate; }
});

test("Detail groups attention, pairs task properties and keeps the save footer compact", async () => {
  await detail.open("b");
  const form = document.getElementById("detail-form");
  const grid = form.querySelector(".detail-grid");
  const actions = form.elements.attention_action[0].closest("fieldset");
  const note = form.elements.attention_note.closest(".detail-wide-field");
  equal(note.querySelector("label").textContent, "Attention note");
  assert(!form.elements.delivery_risk, "Attention does not have a separate risk checkbox");
  const heading = note.querySelector(".attention-note-heading"), history = heading.querySelector('[aria-label="Attention history"]');
  assert(history.getBoundingClientRect().top >= heading.getBoundingClientRect().top && history.getBoundingClientRect().bottom <= heading.getBoundingClientRect().bottom + 1, "Attention history stays on the note heading line");
  const attention = form.querySelector(".detail-attention-group");
  assert(note.parentElement === attention && attention.parentElement === grid, "Attention and its note share a group inside task properties");
  equal(getComputedStyle(attention).gridColumn, "1 / -1");
  equal(getComputedStyle(attention).borderTopColor, "rgb(203, 215, 197)");
  const stress = form.querySelector(".stress-field").getBoundingClientRect();
  const progress = form.querySelector(".completion-field").getBoundingClientRect();
  const effort = form.elements.estimate_hours.closest("label").getBoundingClientRect();
  const ticket = form.elements.ticket_url.closest("label").getBoundingClientRect();
  equal(stress.top, progress.top);
  equal(effort.top, ticket.top);
  assert(stress.left < progress.left && effort.left < ticket.left && effort.top > stress.top, "Property pairs follow the requested order");
  assert(!form.querySelector("#effort-hint"), "Effort explanation no longer consumes form space");
  const effortTitle = form.elements.estimate_hours.closest("label").querySelector("[data-tooltip]");
  assert(effortTitle.textContent === "Estimated effort (hours)" && effortTitle.dataset.tooltip.includes("not calendar duration"), "Only the effort title carries the hint");
  const titleBounds = effortTitle.getBoundingClientRect();
  hoverPreview(effortTitle, { clientX: titleBounds.left + 10, clientY: titleBounds.top + 5 });
  const tooltip = document.getElementById("check-tooltip");
  equal(tooltip.querySelector(".tooltip-question").textContent, "Estimated effort (hours)");
  equal(tooltip.querySelector(".tooltip-value strong").textContent, "Total work hours, not calendar duration or today's allocation.");
  assert(tooltip.matches(":popover-open"), "Effort hint escapes the modal clipping");
  assert(tooltip.getBoundingClientRect().bottom < form.elements.estimate_hours.getBoundingClientRect().top, "Effort hint does not cover the hours input");
  tooltips.hide();
  const stressTitle = form.querySelector(".stress-field > [data-tooltip]");
  hoverPreview(stressTitle);
  assert(tooltip.textContent.includes("Low: 0–3") && tooltip.textContent.includes("Very high: 9–10"), "Stress label explains score bands in task details");
  assert(!tooltip.classList.contains("stress-tooltip"), "Score hint does not inherit the distribution layout");
  tooltips.hide();
  assert(document.querySelector(".detail-footer").getBoundingClientRect().height <= 44, "Save footer remains slim");
  assert(await detail.close(), "Inspecting layout closes normally");
});

test("Detail priority colors match card borders and both progress fields persist", async () => {
  writes = [];
  await detail.open("b");
  const form = document.getElementById("detail-form");
  equal(form.querySelectorAll('input[name="priority"]').length, 4);
  assert(!form.querySelector(".completion-field").textContent.includes("0–100%"), "Completion heading omits its range");
  assert(!form.querySelector(".stress-field").textContent.includes("0–10"), "Stress heading omits its range");
  assert(!form.querySelector(".completion-field .field-hint, .stress-field .field-hint"), "Progress and stress fields have no explanatory text");
  for (const priority of PRIORITIES) {
    const next = structuredClone(initial); next.tasks[1].priority = priority.id;
    render(next);
    const option = form.querySelector(`input[name="priority"][value="${priority.id}"]`);
    option.checked = true;
    equal(getComputedStyle(option.nextElementSibling).borderTopColor, getComputedStyle(card("b")).borderLeftColor);
  }
  const progress = form.elements.progress;
  assert(progress.getBoundingClientRect().width <= 60, "Completion number stays compact beside its slider");
  assert(form.querySelector('input[aria-label="Completion progress"]').getBoundingClientRect().width >= 50, "Completion slider retains usable width");
  progress.value = "65"; progress.dispatchEvent(new Event("input", { bubbles: true }));
  equal(form.querySelector('input[aria-label="Completion progress"]').value, "65");
  const stress = form.elements.stress_score;
  stress.value = "9"; stress.dispatchEvent(new Event("input", { bubbles: true }));
  equal(form.querySelector(".stress-field").dataset.level, "very-high");
  assert(form.querySelector(".stress-field output").textContent.includes("Very high"), "Stress exposes its band");
  assert(await detail.close(), "The fields must save and close");
  equal(writes.at(-1).progress, 65);
  equal(writes.at(-1).stress_score, 9);
  equal(writes.at(-1).priority, 3);
});

test("Current checks are directly editable while Other checks remain collapsed", async () => {
  writes = [];
  await detail.open("a");
  const form = document.getElementById("detail-form");
  equal(form.querySelectorAll("[data-check-preview]").length, Object.values(QUESTIONS).flat().length);
  assert(document.getElementById("check-editor").hidden, "Opening details must not open an editor or history");
  const editableChecks = [...QUESTIONS.backlog, ...QUESTIONS.defining, ...QUESTIONS.in_progress];
  equal(form.querySelectorAll("[data-check]").length, editableChecks.reduce((count, question) => count + (question.options?.length || 1), 0));
  assert(form.querySelector(".work-agreement").matches("section"), "Work agreement is always expanded, not collapsible");
  equal([...form.querySelector(".detail-checks").children].filter((node) => node.matches(".detail-section")).map((node) => node.querySelector("h3").textContent), ["Task definition", "Current checks", "Other checks", "Subtasks"]);
  assert(!form.querySelector(".agreement-preview, .scope-reference, .subtask-create button:not(.subtask-plan-button)"), "Redundant summaries and Add button are absent");
  assert(form.querySelector(".detail-subtasks .detail-section-heading .subtask-plan-button"), "AI subtask planning entry sits in the Subtasks heading");
  assert([...form.querySelectorAll(".required-check-hint")].every(node => node.hidden === (!node.textContent || !node.parentElement.classList.contains("missing-required"))), "Only meaningful validation hints are shown");
  assert(!form.textContent.includes("Required in Work agreement in every status. Saving and closing are not blocked."), "Agreement fields do not repeat required-field instructions");
  for (const field of form.querySelectorAll(".work-agreement .missing-required")) {
    assert(field.querySelector('[aria-required="true"][aria-invalid="true"]'), "Missing agreement fields retain accessible red-highlight feedback");
    assert(field.querySelector(".required-check-hint").hidden, "Missing agreement instructions stay hidden");
  }
  assert(getComputedStyle(form.querySelector(".work-agreement")).borderTopWidth === "2px", "Agreement has a distinct border");
  equal(form.querySelector('[data-check-preview="ship"]').dataset.requirement, "required");
  equal(form.querySelector('[data-check-preview="find"]').dataset.requirement, "review");
  for (const id of ["scope", "deliverable", "criteria"]) equal(form.querySelectorAll(`[data-check="${id}"]`).length, 1);
  equal(form.querySelector('[data-check="ship"]').value, "Keep this note");
  assert(form.querySelector('.task-definition [data-check="pain"]'), "Pain stays directly editable in the definition");
  assert(!form.querySelector('[data-check="stuck"]'), "Other inputs stay hidden until clicked");
  assert(form.querySelector('[data-check-preview="ship"]').hasAttribute("data-preview-label"), "The whole Current tag supports the same immediate preview");
  assert(!form.querySelector('[data-check-preview="ship"]').hasAttribute("title"), "No delayed native tooltip competes with the question preview");
  const pain = form.querySelector('[data-check-preview="pain"]');
  hoverPreview(pain);
  const tooltip = document.getElementById("check-tooltip");
  assert(!tooltip.hidden && tooltip.textContent.includes("Not answered") && tooltip.textContent.includes(QUESTIONS.backlog[0].hint), "Hover must explain empty checks above the modal");
  equal(tooltip.querySelector(".tooltip-question").textContent, QUESTIONS.backlog[0].hint);
  for (const tag of form.querySelectorAll("[data-check-preview]")) {
    const item = Object.values(QUESTIONS).flat().find((question) => question.id === tag.dataset.checkPreview);
    hoverPreview(tag);
    equal(tooltip.querySelector(".tooltip-question").textContent, item.hint);
    assert(!tooltip.textContent.includes("Saving and closing are not blocked."), "Hover omits workflow instructions");
  }
  const ship = form.querySelector('[data-check="ship"]');
  ship.value = "";
  ship.dispatchEvent(new Event("input", { bubbles: true }));
  assert(ship.getAttribute("aria-invalid") === "true", "Missing required checks retain accessible feedback");
  assert(!ship.hasAttribute("data-tooltip"), "Missing inputs do not show required-stage hover instructions");
  hoverPreview(form.querySelector('[data-check-preview="ship"]'));
  equal(tooltip.querySelector(".tooltip-question").textContent, QUESTIONS.in_progress[0].hint);
  equal(tooltip.querySelector(".tooltip-value").textContent, "Not answered");
  ship.value = "Keep this note";
  ship.dispatchEvent(new Event("input", { bubbles: true }));
  equal(tooltip.children.length, 2);
  assert(tooltip.matches(":popover-open"), "The preview must be in the top layer, not behind task details");
  assert(document.getElementById("check-editor").hidden, "Hover must never open history or editing");
  pain.click();
  form.querySelector('[data-check-preview="value"]').click();
  assert(await detail.close(), "Viewing must close without changes");
  equal(writes.length, 0);
});

test("Current tag text, history icon and keyboard show question plus the live answer", async () => {
  writes = [];
  await detail.open("a");
  const form = document.getElementById("detail-form"), tag = form.querySelector('[data-check-preview="ship"]');
  const tooltip = document.getElementById("check-tooltip");
  hoverPreview(tag);
  assert(!tooltip.hidden, "Hovering the tag text shows the question after resting");
  equal(tooltip.querySelector(".tooltip-question").textContent, QUESTIONS.in_progress[0].hint);
  equal(tooltip.querySelector(".tooltip-value").textContent, "Keep this note");
  tag.querySelector("svg").dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  equal(tooltip.children.length, 2);
  equal(tooltip.querySelector(".tooltip-question").textContent, QUESTIONS.in_progress[0].hint);
  equal(writes.length, 0);
  tooltips.hide();
  tag.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  assert(!tooltip.hidden, "Keyboard focus also previews the question");
  const input = form.querySelector('[data-check="ship"]');
  input.value = "Live draft answer";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await Promise.resolve();
  equal(tooltip.querySelector(".tooltip-value").textContent, "Live draft answer");
  input.value = "Keep this note";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  assert(await detail.close(), "Previewing keeps normal save and history behavior intact");
});

test("Tags expand four-column history in place and preserve drafts when switching", async () => {
  store.task("a").action_log = [
    { field_name: "ship", timestamp: "2026-12-11 10:00", origin_state: "Earlier", new_state: "Keep this note" },
    { field_name: "risk", timestamp: "2026-12-11 09:00", origin_state: "", new_state: "Unrelated history" },
  ];
  await detail.open("a", { checkId: "ship" });
  const form = document.getElementById("detail-form"), editor = document.getElementById("check-editor");
  assert(!editor.hidden && editor.textContent.includes("Earlier"), "Click must reveal the editor and its history");
  assert(editor.closest(".current-check"), "Current history belongs directly beneath its input");
  assert(!editor.querySelector("h3, h4, .check-editor-head, button"), "Current expansion shows only the table, without duplicate headings or close controls");
  equal(editor.querySelector(".check-history").children.length, 1);
  equal([...editor.querySelectorAll("th")].map((node) => node.textContent), ["Timestamp", "Field name", "Agent run", "Original state", "New state"]);
  equal(editor.querySelectorAll('[data-check="ship"]').length, 0);
  equal([...editor.querySelectorAll("tbody tr:first-child td")].map((node) => node.textContent), ["2026-12-11 10:00", "Ship", "—", "Earlier", "Keep this note"]);
  assert(!editor.textContent.includes("Unrelated history"), "History must be filtered to the selected tag");
  const ship = form.querySelector('[data-check="ship"]');
  ship.value = "New draft"; ship.dispatchEvent(new Event("input", { bubbles: true }));
  form.querySelector('[data-check-preview="stuck"]').click();
  assert(editor.parentElement === form.querySelector('[data-check-preview="stuck"]').closest(".check-stage"), "Other editing belongs beneath the entire selected stage row");
  assert(!editor.querySelector("h3, h4, .check-editor-head"), "Other expansion has no redundant edit or history titles");
  assert(!editor.textContent.includes("Saved history") && !editor.textContent.includes("edit & history"), "Other expansion contains only its field and history table");
  const stuck = form.querySelector('[data-check="stuck"]');
  stuck.value = "Dependency context"; stuck.dispatchEvent(new Event("input", { bubbles: true }));
  form.querySelector('[data-check-preview="ship"]').click();
  equal(form.querySelector('[data-check="ship"]').value, "New draft");
  form.querySelector('[data-check-preview="ship"]').click();
  assert(editor.hidden, "Clicking the selected tag again collapses history");
  equal(form.querySelector('[data-check="ship"]').value, "New draft");
  assert(await detail.close(), "Switching editors must preserve both drafts");
  equal(store.task("a").checks.ship, "New draft"); equal(store.task("a").checks.stuck, "Dependency context");
});

test("Other panels span the whole stage without rearranging any sibling tags", async () => {
  await detail.open("a");
  const form = document.getElementById("detail-form"), editor = document.getElementById("check-editor");
  const positions = (tags) => {
    const origin = tags.getBoundingClientRect();
    return [...tags.querySelectorAll(".check-tag")].map((tag) => {
      const rect = tag.getBoundingClientRect();
      return [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height];
    });
  };
  for (const stage of form.querySelectorAll(".check-stage")) {
    const tags = stage.querySelector(".check-tags"), before = positions(tags);
    for (const tag of tags.querySelectorAll(".check-tag")) {
      tag.click();
      equal(positions(tags), before);
      assert(editor.parentElement === stage, "Panel must be a sibling of the tag row, not inside it");
      equal(getComputedStyle(editor).gridColumn, "1 / -1");
      const panelRect = editor.getBoundingClientRect(), stageRect = stage.getBoundingClientRect();
      assert(Math.abs(panelRect.width - stageRect.width) < 1, "Panel must span the full checks width, including the stage label column");
      assert(panelRect.top >= tags.getBoundingClientRect().bottom, "Panel must appear below all tags in that stage");
      tag.click();
      assert(editor.hidden, "The same tag collapses the panel");
      equal(positions(tags), before);
    }
  }
  assert(await detail.close(), "Inspecting panels must close cleanly");
});

test("Parent-directed status history identifies the parent without changing stage values", () => {
  const row = { timestamp: "2026-12-21 12:00", field_name: "status", origin_state: "backlog", new_state: "delivering", followed_parent_id: "parent", followed_parent_title: "<b>Parent</b>" };
  const table = historyTable([row]);
  const cells = [...table.querySelectorAll("tbody td")].map(cell => cell.textContent);
  equal(cells, [row.timestamp, 'Status · Followed parent “<b>Parent</b>”', "—", "backlog", "delivering"]);
  assert(!table.querySelector("b"), "Parent titles remain literal text, not markup");
});
test("History tables handle empty, cleared and literal multiline states", () => {
  const empty = historyTable([]);
  equal(empty.querySelectorAll("th").length, 5);
  equal(empty.querySelector("tbody td").colSpan, 5);
  const table = historyTable([{ timestamp: "2026-12-11 12:00", field_name: "scope", origin_state: "<b>Literal</b>\nSecond line", new_state: "" }]);
  equal(table.querySelectorAll("tbody td")[3].textContent, "<b>Literal</b>\nSecond line");
  equal(table.querySelectorAll("tbody td")[4].textContent, "—");
  assert(!table.querySelector("b"), "History must not interpret user text as HTML");
});
test("Adopted field evidence is visible in history tables, not only a tooltip", () => {
  const table = historyTable([{
    timestamp: "2026-12-29T10:00:00Z", field_name: "scope", origin_state: "", new_state: "Scope",
    agent_run_id: "run-9", agent_template_label: "Define task", human_action: "adopt_result",
    evidence: ["a.py:12", "commit abc123"],
  }]);
  const evidenceCodes = [...table.querySelectorAll(".history-evidence")].map((node) => node.textContent);
  equal(evidenceCodes, ["a.py:12", "commit abc123"]);
  assert(table.querySelector(".history-agent-run")?.textContent === "run-9", "agent run link should stay intact beside evidence");
});

test("Opening Current history commits and refreshes the latest saved change", async () => {
  await detail.open("a");
  const form = document.getElementById("detail-form"), ship = form.querySelector('[data-check="ship"]');
  const previous = ship.value;
  ship.value = "Latest saved answer"; ship.dispatchEvent(new Event("input", { bubbles: true }));
  const editor = document.getElementById("check-editor");
  const refreshed = new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (editor.querySelector("tbody")?.textContent.includes("Latest saved answer")) { observer.disconnect(); resolve(); }
    });
    observer.observe(editor, { childList: true, subtree: true });
  });
  form.querySelector('[data-check-preview="ship"]').click();
  await refreshed;
  assert(detail.isOpen, "Saved history must refresh without closing task details");
  assert(await detail.close(), "Save must finish successfully");
  const log = store.task("a").action_log.filter((row) => row.field_name === "ship");
  equal(log.at(-1).origin_state, previous);
  equal(log.at(-1).new_state, "Latest saved answer");
  await detail.open("a", { checkId: "ship" });
  assert(document.getElementById("check-editor").textContent.includes("Latest saved answer"), "New saved history must be rendered");
  assert(await detail.close(), "Viewing without edits must close");
});

test("Agreement choices and other date inputs preserve Current edits", async () => {
  await detail.open("a");
  const form = document.getElementById("detail-form");
  const ship = form.querySelector('[data-check="ship"]');
  ship.value = "Current deliverable"; ship.dispatchEvent(new Event("input", { bubbles: true }));
  form.querySelector('[data-check-preview="class"]').click();
  clickChoice(form, "check-class", "idea");
  form.querySelector('[data-check-preview="when"]').click();
  const date = form.querySelector('[data-check="when"]');
  equal(date.type, "date");
  date.value = "2026-12-12"; date.dispatchEvent(new Event("change", { bubbles: true }));
  form.querySelector('[data-check-preview="class"]').click();
  equal(readChecks(form).class, "idea");
  clickChoice(form, "check-class", "suggestion");
  assert(await detail.close(), "All edits save together");
  equal(store.task("a").checks.ship, "Current deliverable");
  equal(store.task("a").checks.class, "suggestion");
  equal(store.task("a").checks.when, "2026-12-12");
});

test("Task history is in the top-right, while Save & close stays in the footer", async () => {
  histories = [];
  await detail.open("b");
  const history = document.getElementById("detail-history");
  assert(history.closest(".dialog-header"), "History belongs in the top-right header");
  assert(document.getElementById("detail-done").closest(".detail-footer"), "Save & close belongs in the footer");
  history.click();
  await Promise.resolve(); await Promise.resolve();
  assert(detail.isOpen, "Viewing history must not close task details");
  assert(await detail.close(), "Close still commits the editing session");
  equal(histories, ["b"]);
});

test("A failed choice save preserves the draft and can be retried", async () => {
  await detail.open("b");
  failSave = true;
  clickChoice(document.getElementById("detail-form"), "priority", "0");
  equal(await detail.close(), false);
  assert(detail.isOpen && detail.dirty, "Failure must keep the editor and draft open");
  equal(document.getElementById("detail-form").elements.priority.value, "0");
  assert(!document.getElementById("retry-save").hidden, "Retry must be visible");
  failSave = false;
  assert(await detail.close(), "The same draft must recover after retry");
  equal(store.task("b").priority, 0);
});

test("Today stays accessible on mobile and short desktop windows", async () => {
  const old = localStorage.getItem("proj_kanban_plate");
  localStorage.setItem("proj_kanban_plate", "closed");
  try {
    for (const [width, height] of [[390, 620], [992, 500]]) {
      const frame = el("iframe", { src: "/", width, height, style: "position:fixed;left:-2000px;top:0;border:0", title: "Responsive regression" });
      const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      document.body.append(frame);
      try {
        await loaded;
        const doc = frame.contentDocument;
        if (doc.getElementById("board").getAttribute("aria-busy") === "true") await new Promise((resolve) => {
          const observer = new MutationObserver(() => { if (doc.getElementById("board").getAttribute("aria-busy") === "false") { observer.disconnect(); resolve(); } });
          observer.observe(doc.getElementById("board"), { attributes: true });
        });
        const panel = doc.getElementById("today-panel");
        assert(!panel.hidden && panel.getBoundingClientRect().bottom <= height, `Today must be visible at ${width}×${height}`);
        assert(doc.getElementById("today-content").hidden, "The tray defaults to the compact state");
        assert(!doc.querySelector(".workspace-header, #new-task-button"), "No extra app header or toolbar creation plus");
        assert(doc.getElementById("open-settings").closest(".project-nav"), "Settings shares the project row");
        assert(doc.getElementById("project-summary").closest(".board-toolbar"), "Statistics share the filter row");
        assert(doc.querySelector('.column[data-status="backlog"] [data-action="add"]'), "Backlog retains its creation button");
        const task = doc.querySelector(".card");
        task.dispatchEvent(new frame.contentWindow.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new frame.contentWindow.DataTransfer() }));
        assert(!doc.getElementById("today-content").hidden, "Starting a card drag automatically expands the tray");
        task.dispatchEvent(new frame.contentWindow.DragEvent("dragend", { bubbles: true }));
        doc.getElementById("fold-today").click();
        doc.getElementById("fold-today").click();
        assert(!doc.getElementById("today-content").hidden && panel.getBoundingClientRect().bottom <= height, "Expanded Today also stays in the viewport");
        if (width > 760) {
          doc.querySelector('.card[data-task-id="defining"]').dispatchEvent(new frame.contentWindow.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
          assert(doc.getElementById("task-detail").open, "The responsive task detail opens");
          const form = doc.getElementById("detail-form"), checks = form.querySelector(".detail-checks");
          equal(form.querySelectorAll("[data-check-preview]").length, Object.values(QUESTIONS).flat().length);
          equal(getComputedStyle(checks).overflowY, "auto");
          assert(checks.clientHeight > 0, "Direct inputs remain in a locally scrollable checks section");
          assert(form.scrollHeight <= form.clientHeight + 1, "The overall detail form does not scroll");
        }
        localStorage.setItem("proj_kanban_plate", "closed");
      } finally { frame.remove(); }
    }
  } finally { if (old == null) localStorage.removeItem("proj_kanban_plate"); else localStorage.setItem("proj_kanban_plate", old); }
});

test("Real API: child Today replacement, editing, pressure statistics and priority filtering", async () => {
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, `${method} ${path} failed: ${response.status}`);
    return response.json();
  };
  const waitFor = async (doc, check) => {
    if (check()) return;
    await new Promise((resolve) => {
      const observer = new MutationObserver(() => { if (check()) { observer.disconnect(); resolve(); } });
      observer.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
    });
  };
  const old = localStorage.getItem("proj_kanban_project"), oldToday = localStorage.getItem("proj_kanban_plate"), oldView = localStorage.getItem("proj_kanban_view");
  let projectId = null, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Isolated end-to-end check" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Parent work", status: "defining" });
    const parentId = state.projects.find((item) => item.id === projectId).tasks[0].id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Today's small step", parent_id: parentId, stress_score: 9 });
    const childId = state.projects.find((item) => item.id === projectId).tasks[1].id;
    await request(`/api/tasks/${parentId}/plate`, "POST", { bandwidth: 1.5 });
    localStorage.setItem("proj_kanban_project", projectId);
    localStorage.setItem("proj_kanban_plate", "open");
    frame = el("iframe", { src: "/", width: 1000, height: 700, style: "position:fixed;left:-2000px;top:0;border:0", title: "Real API regression" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    await waitFor(doc, () => doc.getElementById("board").getAttribute("aria-busy") === "false");
    const childCard = () => doc.querySelector(`.card[data-task-id="${childId}"][data-source="board"]`);
    doc.querySelector(`.card[data-task-id="${parentId}"] .subtask-toggle`).click();
    childCard().querySelector(".card-today").click();
    await waitFor(doc, () => doc.getElementById("today-dialog").open);
    assert(!doc.getElementById("replace-related-label").hidden, "Related parent requires a visible replacement confirmation");
    const entryForm = doc.getElementById("today-form");
    assert(entryForm.elements.replace_related.required, "Replacement cannot be implicit");
    doc.getElementById("today-dialog").close();
    state = await request("/api/state");
    equal(state.projects.find((item) => item.id === projectId).plate.entries.filter((entry) => entry.active).map((entry) => entry.task_id), [parentId]);
    childCard().querySelector(".card-today").click();
    await waitFor(doc, () => doc.getElementById("today-dialog").open);
    entryForm.elements.replace_related.checked = true;
    entryForm.elements.bandwidth.value = "1.5";
    entryForm.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("today-dialog").open && Boolean(doc.querySelector(`.card[data-task-id="${childId}"][data-source="today"]`)));
    equal(doc.getElementById("today-count").textContent, "1");
    assert(doc.getElementById("today-stress").textContent.includes("High stress 1/1 · 100%"), "Pressure counts only the selected child");
    assert(doc.getElementById("today-bandwidth").textContent.includes("1.5/6h · 25%"), "Bandwidth is separate from stress");
    doc.querySelector(`.card[data-task-id="${childId}"][data-source="today"] [data-action="bandwidth"]`).click();
    await waitFor(doc, () => doc.getElementById("today-dialog").open);
    equal(entryForm.elements.bandwidth.value, "1.5");
    entryForm.elements.bandwidth.value = "2.25";
    entryForm.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("today-dialog").open);
    assert(doc.getElementById("today-bandwidth").textContent.includes("2.25/6h"), "Editing updates the live allocation");
    assert(doc.querySelector(`.card[data-task-id="${childId}"][data-source="today"] .card-parent`).textContent.includes("Parent work"), "Child retains its parent context");
    const beforeLocate = await request("/api/state");
    doc.getElementById("view-gantt").click();
    assert(doc.getElementById("board-workspace").hidden, "Start parent navigation with Board hidden");
    doc.querySelector(`.card[data-task-id="${childId}"][data-source="today"] .card-parent`).click();
    const locatedParent = doc.querySelector(`#board .card[data-task-id="${parentId}"]`);
    assert(locatedParent.classList.contains("is-parent-highlight"), "Real app routes the badge to the Board parent");
    assert(!doc.getElementById("board-workspace").hidden, "Today navigation from Gantt reveals Board");
    assert(!doc.getElementById("task-detail").open, "Locate does not open details");
    assert(doc.activeElement === locatedParent, `Locate focuses the parent; active element: ${doc.activeElement?.outerHTML.slice(0, 200)}`);
    equal(doc.getElementById("mobile-status").value, "defining");
    equal(await request("/api/state"), beforeLocate);
    childCard().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(doc, () => doc.getElementById("task-detail").open);
    const form = doc.getElementById("detail-form");
    form.elements.progress.value = "65";
    form.elements.progress.dispatchEvent(new win.Event("input", { bubbles: true }));
    form.querySelector('input[name="priority"][value="0"]').closest("label").click();
    form.querySelector('input[name="attention_action"][value="clarify"]').closest("label").click();
    doc.getElementById("detail-done").click();
    await waitFor(doc, () => !doc.getElementById("task-detail").open);
    state = await request("/api/state");
    const savedChild = state.projects.find((item) => item.id === projectId).tasks.find((item) => item.id === childId);
    equal([savedChild.progress, savedChild.priority, savedChild.parent_id], [65, 0, parentId]);
    equal(savedChild.attention_action, "clarify");
    assert(savedChild.action_log.some((row) => row.field_name === "progress" && row.new_state === "65"), "Progress persists in session history");
    equal(childCard().querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "65");
    doc.getElementById("priority-filter").value = "0";
    doc.getElementById("priority-filter").dispatchEvent(new win.Event("change", { bubbles: true }));
    assert(childCard() && !childCard().closest(".children").hidden, "Very high filtering expands matching child context");
    const selectFilter = (id, value) => {
      doc.getElementById(id).value = value;
      doc.getElementById(id).dispatchEvent(new win.Event("change", { bubbles: true }));
    };
    selectFilter("stress-filter", "high-plus");
    selectFilter("attention-filter", "unclear");
    assert(!doc.getElementById("status-filter"), "Status is not a global filter");
    assert(childCard() && !childCard().closest(".children").hidden, "Combined filters retain the matching child");
    equal(doc.querySelectorAll('#today-list .card').length, 1);
    selectFilter("attention-filter", "align");
    equal(doc.querySelectorAll('#board .card, #today-list .card').length, 0);
    assert(doc.getElementById("today-stress").textContent.includes("High stress 1/1"), "Filters do not disguise the full stress workload");
    assert(!doc.getElementById("clear-filters").hidden, "Active filters expose a reset button");
    selectFilter("attention-filter", "unclear");
    selectFilter("scope-filter", "pending");
    equal(doc.querySelectorAll('#board .card, #today-list .card').length, 0);
    selectFilter("scope-filter", "none");
    assert(childCard(), "Scope state combines with the other filters");
    equal(doc.querySelectorAll('#today-list .card').length, 1);
    doc.getElementById("clear-filters").click();
    for (const id of ["priority-filter", "stress-filter", "attention-filter", "scope-filter", "search"]) equal(doc.getElementById(id).value, "");
    assert(doc.getElementById("clear-filters").hidden, "Reset hides the button");
    assert(childCard(), "Reset restores task visibility");
  } finally {
    frame?.remove();
    if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (old == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", old);
    if (oldToday == null) localStorage.removeItem("proj_kanban_plate"); else localStorage.setItem("proj_kanban_plate", oldToday);
    if (oldView == null) localStorage.removeItem("proj_kanban_view"); else localStorage.setItem("proj_kanban_view", oldView);
  }
});

test("Real UI: bandwidth stays mandatory, settings persist, delivery references definitions", async () => {
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, `${method} ${path}: ${response.status}`);
    return response.json();
  };
  const waitFor = async (doc, check) => {
    if (check()) return;
    await new Promise((resolve) => {
      const observer = new MutationObserver(() => { if (check()) { observer.disconnect(); resolve(); } });
      observer.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
    });
  };
  const oldProject = localStorage.getItem("proj_kanban_project"), oldToday = localStorage.getItem("proj_kanban_plate");
  const originalSettings = (await request("/api/state")).settings;
  let projectId, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Definition and bandwidth UI" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Deliver against criteria", status: "in_progress" });
    const taskId = state.projects.find((p) => p.id === projectId).tasks[0].id;
    await request(`/api/tasks/${taskId}`, "PATCH", { checks: { scope: "Only feature A", deliverable: "Working feature A", criteria: "Regression checks pass", pain: "Manual work", value: "Less manual work" } });
    localStorage.setItem("proj_kanban_project", projectId);
    localStorage.setItem("proj_kanban_plate", "closed");
    frame = el("iframe", { src: "/", width: 1100, height: 750, style: "position:fixed;left:-2000px;top:0;border:0", title: "Bandwidth UI regression" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    await waitFor(doc, () => doc.getElementById("board").getAttribute("aria-busy") === "false");
    const header = doc.querySelector(".focus-header"), content = doc.getElementById("today-content");
    header.click(); assert(!content.hidden, "Clicking header blank space expands Today");
    header.click(); assert(content.hidden, "Clicking header blank space collapses Today");
    doc.getElementById("fold-today").querySelector("svg").dispatchEvent(new win.MouseEvent("click", { bubbles: true, composed: true }));
    assert(!content.hidden, "Arrow descendants toggle once, even when the icon is replaced");
    doc.getElementById("open-settings").click();
    const settings = doc.getElementById("settings-form");
    settings.elements.daily_bandwidth.value = "4.5";
    settings.elements.plate_check.checked = false;
    settings.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("settings-dialog").open);
    assert(doc.getElementById("today-bandwidth").textContent.includes("/4.5h"), "Settings update the denominator immediately");
    doc.querySelector(`.card[data-task-id="${taskId}"] .card-today`).click();
    await waitFor(doc, () => doc.getElementById("today-dialog").open);
    const entry = doc.getElementById("today-form");
    assert(entry.elements.bandwidth.required && !entry.checkValidity(), "Hours are mandatory even without capacity enforcement");
    assert(!entry.elements.start && !entry.elements.fit && !entry.elements.conflict, "Old entry questions no longer block allocation");
    entry.elements.bandwidth.value = "1.5"; entry.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("today-dialog").open);
    assert(doc.querySelector(`.card[data-task-id="${taskId}"][data-source="today"] [data-action="bandwidth"]`).textContent.includes("1.5h"), "The entry shows its hours");
    doc.querySelector(`.card[data-task-id="${taskId}"][data-source="board"] [data-action="menu"]`).click();
    [...doc.querySelectorAll("#context-menu button")].find((button) => button.textContent.includes("Move to Deliver")).click();
    await waitFor(doc, () => doc.getElementById("move-dialog").open);
    assert(doc.getElementById("move-context").textContent.includes("Regression checks pass"), "Delivery shows the existing Criteria");
    assert(!doc.querySelector("#move-context .move-reference").open, "Delivery reference starts collapsed");
    assert([...doc.querySelectorAll("#move-fields .question-head .field-hint")].every(hint => hint.hidden), "Move checks show labels without long explanations");
    const move = doc.getElementById("move-form");
    for (const key of ["find", "risk"]) assert(move.querySelector(`[data-check="${key}"]`).required, `${key} is required on execution exit`);
    for (const key of ["verify", "fit", "next"]) assert(!move.querySelector(`[data-check="${key}"]`), `${key} is deferred to archive`);
    doc.getElementById("move-dialog").close();
    state = await request("/api/state");
    equal(state.projects.find((p) => p.id === projectId).tasks[0].status, "in_progress");
    doc.querySelector(`.card[data-task-id="${taskId}"][data-source="board"] [data-action="menu"]`).click();
    [...doc.querySelectorAll("#context-menu button")].find((button) => button.textContent.includes("Move to Deliver")).click();
    await waitFor(doc, () => doc.getElementById("move-dialog").open);
    for (const [key, value] of Object.entries({ find: "No new findings", risk: "No known risks" })) move.querySelector(`[data-check="${key}"]`).value = value;
    move.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("move-dialog").open);
    state = await request("/api/state");
    const p = state.projects.find((p) => p.id === projectId);
    equal(p.tasks[0].status, "delivering");
    equal(p.plate.entries.find((e) => e.active).bandwidth, 1.5);
    equal(p.tasks[0].progress, 100);
    assert(!p.tasks[0].checks.verify, "Execution finishes before acceptance reflection");
    doc.querySelector(`.card[data-task-id="${taskId}"][data-source="board"] [data-action="menu"]`).click();
    [...doc.querySelectorAll("#context-menu button")].find((button) => button.textContent.includes("Move to Archived")).click();
    await waitFor(doc, () => doc.getElementById("move-dialog").open);
    assert(doc.getElementById("move-context").textContent.includes("Regression checks pass"), "Archive retains acceptance definitions");
    for (const [key, value] of Object.entries({ verify: "Criteria passed, accepted by owner", fit: "Original issue resolved", next: "No follow-up needed" })) {
      const input = move.querySelector(`[data-check="${key}"]`);
      assert(input.required, `${key} is required before archive`);
      input.value = value;
    }
    move.requestSubmit();
    await waitFor(doc, () => !doc.getElementById("move-dialog").open);
    state = await request("/api/state");
    const closed = state.projects.find((p) => p.id === projectId);
    equal(closed.tasks[0].status, "archived");
    assert(!closed.plate.entries.some(e => e.active), "Archive releases Today allocation");
  } finally {
    frame?.remove();
    if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    await request("/api/settings", "PATCH", originalSettings);
    if (oldProject == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", oldProject);
    if (oldToday == null) localStorage.removeItem("proj_kanban_plate"); else localStorage.setItem("proj_kanban_plate", oldToday);
  }
});

test("Real UI: agreement reflection, deferral, persistent history and shared subtasks", async () => {
  const previousProject = localStorage.getItem("proj_kanban_project");
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, await response.clone().text()); return response.json();
  };
  let projectId, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Scope integration" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Scope parent", status: "defining", checks: { scope: "Original", deliverable: "Export", criteria: "Pass" } });
    const id = state.projects.find((p) => p.id === projectId).tasks[0].id;
    localStorage.setItem("proj_kanban_project", projectId);
    frame = el("iframe", { src: "/", title: "Scope integration", style: "width:1200px;height:900px" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument;
    const wait = async (predicate) => {
      const end = Date.now() + 7000;
      while (!predicate()) { assert(Date.now() < end, `Timed out: ${doc.getElementById("save-status").textContent}`); await pause(25); }
    };
    const edit = (selector, value) => { const input = doc.querySelector(selector); input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
    const clickText = (selector, text) => { const button = [...doc.querySelectorAll(selector)].find((node) => node.textContent.includes(text)); assert(button, `Missing ${text}`); button.click(); };
    const parentCard = () => doc.querySelector(`.card[data-task-id="${id}"][data-source="board"]`);
    await wait(parentCard); parentCard().click();
    await wait(() => doc.getElementById("task-detail").open);
    for (const field of ["scope", "deliverable", "criteria"]) equal(doc.querySelectorAll(`[data-check="${field}"]`).length, 1);
    assert(doc.querySelector(".work-agreement").matches("section"), "Work agreement is always visible");
    edit('[data-check="scope"]', "Expanded");
    edit('[data-check="deliverable"]', "Batch export");
    edit('[data-check="criteria"]', "All regressions pass");
    doc.querySelector('[data-check="criteria"]').dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => !doc.querySelector(".agreement-realign-button").hidden);
    assert(doc.querySelector(".agreement-alignment").hidden, "Saved change offers an entry without interrupting typing");
    assert(!doc.querySelector('[name="scope_explanation"], [name="scope_resolution"], .scope-change'), "Old confirmation UI is removed");
    doc.querySelector(".agreement-realign-button").click();
    assert(!doc.querySelector(".alignment-prompts, .scope-before"), "Prompts and change summary no longer sit above the note");
    equal(doc.querySelectorAll(".agreement-alignment textarea").length, 1);
    const alignmentInput = doc.querySelector('[name="agreement_note"]');
    equal(alignmentInput.placeholder.split("\n").length, 4);
    assert(alignmentInput.matches(":placeholder-shown"), "Empty note shows shadow prompts even after Re-align focuses it");
    alignmentInput.click();
    equal(alignmentInput.value, "Goal-changed: \nCost-changed: \nConsensus-aligned: \nNext Actions: ");
    equal(alignmentInput.selectionStart, "Goal-changed: ".length);
    alignmentInput.click();
    equal(alignmentInput.value.split("\n").length, 4);
    edit('[name="agreement_note"]', "");
    assert(alignmentInput.matches(":placeholder-shown"), "Clearing the note restores shadow prompts without reinserting the template");
    alignmentInput.click();
    equal(alignmentInput.value.split("\n").length, 4);
    const note = "Goal: batch exports\nCost: one day\nConsensus: owner still reviewing\nNext: ask owner";
    edit('[name="agreement_note"]', note);
    alignmentInput.click();
    equal(alignmentInput.value, note);
    clickText(".scope-controls button", "Later");
    assert(doc.querySelector(".agreement-alignment").hidden, "Later keeps reflection collapsed");
    doc.getElementById("detail-done").click();
    await wait(() => !doc.getElementById("task-detail").open);
    assert(parentCard().querySelector(".card-scope.pending"), "Incomplete draft leaves card amber");
    state = await request("/api/state");
    let saved = state.projects.find((p) => p.id === projectId).tasks[0];
    equal(saved.action_log.filter((row) => row.field_name === "Agreement alignment").length, 0); equal(saved.agreement_note, note);
    assert(saved.agreement_pending, "Deferral keeps the pending alignment marker");
    parentCard().querySelector(".card-scope").click();
    await wait(() => doc.getElementById("task-detail").open);
    equal(doc.querySelector('[name="agreement_note"]').value, note);
    const originalFetch = frame.contentWindow.fetch;
    frame.contentWindow.fetch = (path, options) => path.endsWith("/agreement") && options?.method === "POST" ? Promise.reject(new Error("Simulated alignment failure")) : originalFetch(path, options);
    clickText(".scope-controls button", "Record alignment");
    await wait(() => !doc.querySelector(".agreement-alignment .field-error").hidden);
    equal(doc.querySelector('[name="agreement_note"]').value, note);
    frame.contentWindow.fetch = originalFetch;
    clickText(".scope-controls button", "Record alignment");
    clickText(".scope-controls button", "Record alignment");
    await wait(() => doc.querySelector(".agreement-alignment").hidden);
    assert(doc.querySelector(".scope-history").hidden, "Agreement history starts collapsed");
    doc.querySelector(".agreement-history-button").click();
    await wait(() => !doc.querySelector(".scope-history").hidden);
    assert(doc.querySelector(".agreement-header").contains(doc.querySelector(".agreement-history-button")), "History sits beside the agreement title");
    const history = doc.querySelector(".scope-history");
    assert(history.textContent.includes(note), "Reflection remains in history even with unresolved consensus");
    equal(history.querySelectorAll(".history-table").length, 1);
    assert(!history.querySelector(".scope-history-row, .alignment-related"), "History is one filtered action-log table, not duplicate lists");
    const fieldTable = history.querySelector('.history-table[aria-label="Work agreement history"]');
    equal([...fieldTable.querySelectorAll("tbody tr")].filter((row) => row.textContent.includes(note)).length, 1);
    assert(!fieldTable.textContent.includes("Scope parent"), "Unrelated title changes stay out of agreement history");
    for (const [before, after] of [["Original", "Expanded"], ["Export", "Batch export"], ["Pass", "All regressions pass"]])
      assert([...fieldTable.querySelectorAll("tbody tr")].some((row) => row.textContent.includes(before) && row.textContent.includes(after)), "History uses action-log before/after rows");
    state = await request("/api/state");
    equal(state.projects.find((p) => p.id === projectId).tasks[0].action_log.filter((row) => row.field_name === "Agreement alignment").length, 1);
    edit('[name="subtask_title"]', "Confirm acceptance criteria");
    frame.contentWindow.fetch = (path, options) => path === "/api/tasks" && options?.method === "POST" ? Promise.reject(new Error("Simulated subtask failure")) : originalFetch(path, options);
    const enterChild = () => doc.querySelector('[name="subtask_title"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert(!doc.querySelector(".subtask-create button:not(.subtask-plan-button)"), "Enter-only subtask creation has no Add button");
    enterChild();
    await wait(() => !doc.querySelector(".detail-subtasks .field-error").hidden);
    equal(doc.querySelector('[name="subtask_title"]').value, "Confirm acceptance criteria");
    assert(doc.getElementById("task-detail").open, "Failed child creation preserves the parent detail and title");
    frame.contentWindow.fetch = originalFetch;
    enterChild();
    enterChild();
    await wait(() => doc.querySelector(".detail-child"));
    equal(doc.querySelectorAll(".detail-child").length, 1);
    state = await request("/api/state");
    const tasks = state.projects.find((p) => p.id === projectId).tasks;
    saved = tasks.find((task) => task.id === id);
    const child = tasks.find((task) => task.parent_id === id);
    assert(child && !child.scope_change_id, "New action is an ordinary subtask without scope linkage");
    equal(child.status, saved.status);
    equal(saved.action_log.filter((row) => row.field_name === "Agreement alignment").length, 1); assert(!saved.agreement_pending, "Subtask does not reopen agreement alignment");
    doc.querySelector(".detail-child").click();
    await wait(() => doc.querySelector(".detail-parent"));
    equal(doc.querySelector('.detail-title-input').value, child.title);
    doc.querySelector(".detail-parent").click();
    await wait(() => doc.querySelector('.detail-title-input').value === "Scope parent");
    edit('[data-check="scope"]', "Expanded, clearer wording");
    doc.querySelector('[data-check="scope"]').dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => !doc.querySelector(".agreement-realign-button").hidden);
    doc.querySelector(".agreement-realign-button").click();
    equal(doc.querySelector('[name="agreement_note"]').value, "");
    doc.querySelector('[name="agreement_note"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert(doc.querySelector('[name="agreement_note"]').value.startsWith("Goal-changed:"), "Keyboard users can insert the same template");
    clickText(".scope-controls button", "Record alignment");
    await wait(() => doc.querySelector(".agreement-alignment").hidden);
    doc.querySelector(".agreement-history-button").click();
    await wait(() => !doc.querySelector(".scope-history").hidden);
    assert(doc.querySelector(".scope-history").textContent.includes(note), "Reopening retains the earlier reflection");
    assert(doc.querySelector(".scope-history").textContent.includes("Reviewed without a note."), "An optional empty note records alignment");
    doc.getElementById("detail-done").click(); await wait(() => !doc.getElementById("task-detail").open);
    assert(!parentCard().querySelector(".card-scope"), "Confirmed history stays off the card even with unfinished child");
    state = await request("/api/state"); saved = state.projects.find((p) => p.id === projectId).tasks.find((task) => task.id === id);
    equal(saved.action_log.filter((row) => row.field_name === "Agreement alignment").length, 2);
    assert(!("agreement_shifts" in saved) && !("scope_shifts" in saved), "New history is stored only in action_log");
    equal(saved.scope_initial, "Original");
    await request(`/api/tasks/${id}/move?new_status=in_progress`, "POST", { checks: { class: "decided", who: "Alex", ship: "Export", approach: "Validate the export first" } });
    await request(`/api/tasks/${id}`, "PATCH", { checks: { scope: "Another scope update", find: "Reviewed findings", risk: "Reviewed risks" } });
    const reloaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    frame.contentWindow.location.reload(); await reloaded;
    const deliveryDoc = frame.contentDocument;
    const deliveryCard = () => deliveryDoc.querySelector(`.card[data-task-id="${id}"][data-source="board"]`);
    await wait(deliveryCard);
    deliveryCard().querySelector(".card-menu").click();
    const move = [...deliveryDoc.querySelectorAll('[role="menuitem"]')].find((button) => button.textContent.includes("Move to Delivering"));
    assert(move, "Normal delivery remains available"); move.click();
    await wait(() => deliveryDoc.getElementById("move-dialog").open);
    const context = deliveryDoc.getElementById("move-context");
    assert(context.textContent.includes("Alignment pending"), "Delivery briefly shows the pending alignment reminder");
    assert(context.textContent.includes(child.title), "Delivery shows unfinished child titles");
    for (const input of deliveryDoc.getElementById("move-form").querySelectorAll("[data-check]")) input.value = "Reviewed; follow-up recorded";
    deliveryDoc.getElementById("move-form").requestSubmit();
    await wait(() => !deliveryDoc.getElementById("move-dialog").open);
    state = await request("/api/state"); saved = state.projects.find((p) => p.id === projectId).tasks.find((task) => task.id === id);
    equal(saved.status, "delivering"); assert(saved.scope_pending, "Delivery does not auto-confirm scope or add a scope gate");
  } finally {
    frame?.remove(); if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (previousProject == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previousProject);
  }
});

test("Mixed-stage subtasks stay as muted family references with actual cards in their own columns", () => {
  const next = structuredClone(initial);
  next.tasks.push({ id: "mixed-done", title: "Delivered step", parent_id: "a", status: "delivering", progress: 100, checks: {} });
  next.tasks.push({ id: "mixed-open", title: "Pending step", parent_id: "a", status: "blocked", progress: 100, checks: {} });
  render(next);
  const parent = card("a");
  equal(parent.querySelector("[data-subtask-progress]").textContent, "1/2 completed");
  parent.querySelector(".subtask-toggle").click();
  const nested = parent.closest(".task-group").querySelector('.children [data-target-task-id="mixed-done"]');
  assert(nested && nested.classList.contains("subtask-reference"), "Delivered child remains as a muted family reference");
  equal(nested.querySelector(".status-label").textContent, "Delivering");
  const reference = zone("delivering").querySelector('[data-task-id="mixed-done"]');
  assert(reference && reference.querySelector(".card-parent").textContent.includes("A task"), "Own-column reference names parent");
  equal(zone("delivering").querySelector(".small-count").textContent, "1");
  equal(next.tasks[0].status, "in_progress");
  next.tasks.find(task => task.id === "mixed-open").status = "delivering";
  render(next);
  assert(card("a").querySelector(".subtask-ready"), "All children delivered offers overall review");
  equal(next.tasks[0].status, "in_progress");
});

test("Subtask completion shortcuts reuse moves and cross-column drops preserve ownership", async () => {
  const next = structuredClone(initial);
  next.tasks.push({ id: "move-child", title: "Independent child", parent_id: "a", status: "in_progress", checks: {} });
  render(next); moveActions = [];
  card("a").querySelector(".subtask-toggle").click();
  card("move-child").querySelector('[data-action="deliver"]').click();
  equal(moveActions, [{ id: "move-child", status: "delivering" }]);
  const plan = drag(card("move-child"), zone("delivering"));
  equal(plan.parentId, "a"); equal(plan.status, "delivering");
  equal(project.tasks[0].status, "in_progress");
  await pause(180); // Let native drag click suppression expire before later tests.
});

test("Real UI: parent drag offers an optional atomic subtask update", async () => {
  const previousProject = localStorage.getItem("proj_kanban_project"), previousView = localStorage.getItem("proj_kanban_view");
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, await response.clone().text()); return response.json();
  };
  let projectId, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Optional family moves" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Family parent", status: "in_progress" });
    const parentId = state.projects.find(p => p.id === projectId).tasks.at(-1).id;
    for (const [title, status] of [["First child", "in_progress"], ["Second child", "backlog"]]) await request("/api/tasks", "POST", { project_id: projectId, title, status, parent_id: parentId });
    localStorage.setItem("proj_kanban_project", projectId); localStorage.setItem("proj_kanban_view", "board");
    frame = el("iframe", { src: "/", title: "Optional family moves", style: "width:1200px;height:900px" });
    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument;
    const wait = async (predicate) => {
      const end = Date.now() + 7000;
      while (!predicate()) { assert(Date.now() < end, `Family move timed out: ${doc.getElementById("move-error").textContent}`); await pause(20); }
    };
    const move = async (source, target) => {
      const card = doc.querySelector(`[data-source="board"][data-task-id="${parentId}"]`);
      equal(card.dataset.status || source, source);
      const zone = doc.querySelector(`[data-drop-zone="board"][data-status="${target}"]`);
      const dataTransfer = new DataTransfer();
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
      zone.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
      zone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
      card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
      await wait(() => doc.getElementById("move-dialog").open);
    };
    await wait(() => doc.querySelector(`[data-task-id="${parentId}"]`));
    await move("in_progress", "blocked");
    assert(!doc.querySelector('[name="update_subtasks"]').checked, "Drag defaults to parent-only");
    for (const input of doc.getElementById("move-fields").querySelectorAll("[data-check]")) input.value = input.type === "date" ? "2026-12-21" : "Parent reviewed";
    doc.getElementById("move-form").requestSubmit();
    await wait(() => !doc.getElementById("move-dialog").open);
    state = await request("/api/state");
    let tasks = state.projects.find(p => p.id === projectId).tasks;
    equal(tasks.find(t => t.id === parentId).status, "blocked");
    equal(tasks.filter(t => t.parent_id === parentId).map(t => t.status), ["in_progress", "backlog"]);
    await move("blocked", "delivering");
    doc.querySelector('[name="update_subtasks"]').click();
    doc.querySelector('[data-dismiss="move-dialog"]').click();
    await wait(() => !doc.getElementById("move-dialog").open);
    equal((await request("/api/state")).projects.find(p => p.id === projectId).tasks, tasks);
    await move("blocked", "delivering");
    const toggle = doc.querySelector('[name="update_subtasks"]');
    assert(!toggle.checked, "Canceled selection does not become the next default");
    toggle.click();
    equal(doc.querySelectorAll("[data-subtask-move-id]").length, 2);
    assert(!doc.querySelector("[data-subtask-checks]"), "No child checks are required, even when skipping stages");
    const childChecks = tasks.filter(t => t.parent_id === parentId).map(t => t.checks);
    const originalFetch = frame.contentWindow.fetch;
    frame.contentWindow.fetch = (path, options) => path.includes("/move?") ? Promise.reject(new Error("Simulated family move failure")) : originalFetch(path, options);
    doc.getElementById("move-form").requestSubmit();
    await wait(() => !doc.getElementById("move-error").hidden);
    assert(toggle.checked, "Failed family move retains the selection");
    equal((await request("/api/state")).projects.find(p => p.id === projectId).tasks, tasks);
    frame.contentWindow.fetch = originalFetch;
    doc.getElementById("move-form").requestSubmit();
    await wait(() => !doc.getElementById("move-dialog").open);
    state = await request("/api/state"); tasks = state.projects.find(p => p.id === projectId).tasks;
    assert(tasks.every(t => t.status === "delivering" && t.progress === 100), "Selected family move updates every task");
    equal(tasks.filter(t => t.parent_id === parentId).map(t => t.checks), childChecks);
    for (const child of tasks.filter(t => t.parent_id === parentId)) assert(child.action_log.some(row => row.field_name === "status" && row.followed_parent_id === parentId), "Child status history identifies parent-directed moves");
    equal(tasks.find(t => t.id === parentId).checks.risk, "Parent reviewed");
  } finally {
    frame?.remove();
    if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (previousProject === null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previousProject);
    if (previousView === null) localStorage.removeItem("proj_kanban_view"); else localStorage.setItem("proj_kanban_view", previousView);
  }
});

test("Real UI: deliver and reopen a subtask without cascading, then explicitly detach", async () => {
  const previousProject = localStorage.getItem("proj_kanban_project");
  const previousView = localStorage.getItem("proj_kanban_view");
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, await response.clone().text()); return response.json();
  };
  let projectId, frame;
  try {
    let state = await request("/api/projects", "POST", { name: "Independent subtask stages" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Overall delivery", status: "in_progress" });
    const parentId = state.projects.find(p => p.id === projectId).tasks.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "One delivered step", parent_id: parentId, status: "in_progress" });
    const childId = state.projects.find(p => p.id === projectId).tasks.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Still waiting", parent_id: parentId, status: "blocked" });
    const siblingId = state.projects.find(p => p.id === projectId).tasks.at(-1).id;
    localStorage.setItem("proj_kanban_project", projectId); localStorage.setItem("proj_kanban_view", "board");
    frame = el("iframe", { src: "/", title: "Independent subtask stages", style: "width:1200px;height:900px" });
    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const doc = frame.contentDocument;
    const wait = async (predicate) => {
      const end = Date.now() + 7000;
      while (!predicate()) { assert(Date.now() < end, "Independent subtask UI timed out"); await pause(20); }
    };
    const rootCard = (id, stage) => doc.querySelector(`[data-drop-zone="board"][data-status="${stage}"] > .cards > .task-group > .card[data-task-id="${id}"]`);
    const confirm = async () => {
      for (const input of doc.getElementById("move-fields").querySelectorAll("[data-check]")) input.value = "Reviewed; no remaining risks";
      doc.getElementById("move-form").requestSubmit();
      await wait(() => !doc.getElementById("move-dialog").open);
    };
    await wait(() => rootCard(parentId, "in_progress"));
    rootCard(parentId, "in_progress").querySelector(".subtask-toggle").click();
    doc.querySelector(`.children [data-task-id="${childId}"] [data-action="deliver"]`).click();
    await wait(() => doc.getElementById("move-dialog").open);
    assert(doc.getElementById("move-note").textContent.includes("preserved"), "Completion preserves ownership");
    await confirm();
    state = await request("/api/state");
    let tasks = state.projects.find(p => p.id === projectId).tasks;
    equal(tasks.find(t => t.id === childId).parent_id, parentId);
    equal(tasks.find(t => t.id === childId).progress, 100);
    equal(tasks.find(t => t.id === parentId).status, "in_progress");
    equal(tasks.find(t => t.id === siblingId).status, "blocked");
    equal(rootCard(parentId, "in_progress").querySelector("[data-subtask-progress]").textContent, "1/2 completed");
    assert(rootCard(childId, "delivering").querySelector(".card-parent").textContent.includes("Overall delivery"), "Completion creates a contextual column reference");

    rootCard(parentId, "in_progress").querySelector(".card-menu").click();
    [...doc.querySelectorAll('[role="menuitem"]')].find(button => button.textContent.includes("Move to Delivering")).click();
    await wait(() => doc.getElementById("move-dialog").open);
    assert(doc.getElementById("move-context").textContent.includes("1 unfinished"), "Parent delivery briefly warns about unfinished children");
    await confirm();
    state = await request("/api/state"); tasks = state.projects.find(p => p.id === projectId).tasks;
    equal(tasks.find(t => t.id === siblingId).status, "blocked");
    rootCard(parentId, "delivering").closest(".task-group").querySelector(`.children [data-task-id="${childId}"] [data-action="reopen"]`).click();
    await wait(() => doc.getElementById("move-dialog").open);
    assert(doc.getElementById("move-context").textContent.includes("Review its status"), "Reopening warns about completed parent");
    await confirm();
    state = await request("/api/state"); tasks = state.projects.find(p => p.id === projectId).tasks;
    equal(tasks.find(t => t.id === parentId).status, "delivering");
    equal(tasks.find(t => t.id === childId).status, "in_progress");
    equal(tasks.find(t => t.id === childId).parent_id, parentId);
    rootCard(parentId, "delivering").click();
    await wait(() => doc.getElementById("task-detail").open);
    equal(doc.querySelector('#detail-form [data-subtask-progress]').textContent, "0/2 completed");
    doc.querySelector(`#detail-form [data-child-action="deliver"][data-child-id="${childId}"]`).click();
    await wait(() => doc.getElementById("move-dialog").open);
    assert(!doc.getElementById("task-detail").open, "Details save and close before the move confirmation");
    await confirm();
    state = await request("/api/state"); tasks = state.projects.find(p => p.id === projectId).tasks;
    equal(tasks.find(t => t.id === childId).status, "delivering");
    equal(tasks.find(t => t.id === siblingId).status, "blocked");
    rootCard(parentId, "delivering").closest(".task-group").querySelector(`.children [data-task-id="${childId}"] .card-menu`).click();
    [...doc.querySelectorAll('[role="menuitem"]')].find(button => button.textContent.includes("Make top-level task")).click();
    await wait(() => rootCard(childId, "delivering")?.dataset.parentId === "");
    state = await request("/api/state");
    equal(state.projects.find(p => p.id === projectId).tasks.find(t => t.id === childId).parent_id, null);
  } finally {
    frame?.remove(); if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
    if (previousProject == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previousProject);
    if (previousView == null) localStorage.removeItem("proj_kanban_view"); else localStorage.setItem("proj_kanban_view", previousView);
  }
});

test("Task detail loads adopted artifacts from the run endpoint and artifact popover actions/source run", async () => {
  const originalTasks = structuredClone(store.state.projects[0].tasks);
  try {
    const task = store.state.projects[0].tasks.find((item) => item.id === "a");
    delete task.artifacts;
    store.artifacts = async (taskId) => taskId !== "a" ? [] : [
      { id: "artifact_run-9_0", kind: "benchmark", subtype: "failure_rate", label: "Benchmark run",
        location: "https://example.com/bench.json", summary: "Failure rate dropped", metrics: [{ name: "failure_rate", value: 0, unit: "ratio" }],
        tags: ["nightly"], attrs: { env: "test" }, raw_kind: null, run_id: "run-9", template_id: "start-development",
        adopted_at: "2026-12-29T10:00:00Z", source: "agent_result" },
      { id: "artifact_run-9_1", kind: "other", subtype: "", label: "Mystery artifact",
        location: "4a91c2e", summary: "", metrics: [], tags: [], attrs: {}, raw_kind: "screenshot", run_id: "run-9",
        template_id: "start-development", adopted_at: "2026-12-29T10:00:00Z", source: "agent_result" },
    ];
    store.history = async () => [{
      entity_id: "a", sequence: 1, event_type: "field_changed", time_text: "2026-12-29T10:00:00Z",
      payload: { field: "description", before: "Old", after: "New" },
      metadata: { agent_run_id: "run-9", agent_template_label: "Start development", human_action: "adopt_result", evidence: ["a.py:12"] },
    }];
    agentHistoryActions = [];
    await detail.open("a");
    const section = document.querySelector(".detail-artifacts");
    assert(section && section.textContent.includes("Artifacts / Evidence (2)"), "Task detail artifacts section/count missing");
    const evidenceRow = section.querySelector('[data-evidence-field="description"]');
    assert(evidenceRow && evidenceRow.textContent.includes("a.py:12") && evidenceRow.textContent.includes("run-9"), "task detail should show adopted field evidence with its source run");
    const leftColumn = section.closest(".detail-properties");
    const description = leftColumn?.querySelector(".detail-description-field");
    assert(leftColumn && description && description.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING, "artifacts section should scroll in the left column after description");
    assert(section.textContent.includes("benchmark / failure_rate") && section.textContent.includes("Benchmark run") && section.textContent.includes("failure_rate = 0 ratio"), "artifact card content missing");
    assert(section.textContent.includes("run: run-9") && section.textContent.includes("source: agent_result"), "artifact card provenance missing");
    const historyEntry = section.querySelector('[data-agent-history="true"]');
    assert(historyEntry && historyEntry.textContent.includes("Agent run history"), "task artifact header should expose the agent run history entry");
    agentHistoryActions = [];
    historyEntry.click();
    await pause(60);
    equal(agentHistoryActions, ["a"]);
    assert(!document.getElementById("task-detail").open, "agent run history entry should close and save task detail first");
    await detail.open("a");
    const reopenedSection = document.querySelector(".detail-artifacts");
    const originalClipboard = navigator.clipboard;
    let copied = null;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value) => { copied = value; } } });
    try {
      reopenedSection.querySelector('[data-artifact-id="artifact_run-9_0"]').click();
      const pop = document.querySelector("dialog.artifact-popover");
      assert(pop && pop.open, "artifact detail popover did not open");
      for (const value of ["benchmark / failure_rate", "Benchmark run", "Failure rate dropped", "https://example.com/bench.json", "failure_rate = 0 ratio", "run-9", "start-development", "agent_result"]) {
        assert(pop.textContent.includes(value), `artifact popover missing: ${value}`);
      }
      assert(pop.querySelector("[data-artifact-open-link]"), "https location should show Open link");
      pop.querySelector("[data-artifact-copy]").click();
      await pause(30);
      assert(copied === "https://example.com/bench.json", "Copy location did not copy the location text");
      assert(pop.querySelector("[data-artifact-copy]").textContent === "Copied", "Copy location feedback missing");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      assert(!document.querySelector("dialog.artifact-popover"), "Escape should close artifact popover");
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
    }
    reopenedSection.querySelector('[data-artifact-id="artifact_run-9_1"]').click();
    const popover = document.querySelector("dialog.artifact-popover");
    assert(popover.textContent.includes("other") && popover.textContent.includes("raw: screenshot"), "raw_kind provenance missing for other artifact");
    assert(!popover.querySelector("[data-artifact-open-link]"), "non-URL location must not show Open link");
    let opened = null;
    const listener = (event) => { opened = event.detail; };
    document.addEventListener("kanban:open-agent-run", listener, { once: true });
    popover.querySelector("[data-artifact-open-run]").click();
    await pause(60);
    assert(opened && opened.runId === "run-9" && opened.focusArtifact === "artifact_run-9_1" && opened.view === "review", "Open source run event wrong");
    assert(!document.querySelector("dialog.artifact-popover"), "popover should close after Open source run");
    // Direct card run link also opens source run review.
    let linked = null;
    document.addEventListener("kanban:open-agent-run", (event) => { linked = event.detail; }, { once: true });
    reopenedSection.querySelector('[data-artifact-id="artifact_run-9_1"] [data-artifact-run]').click();
    await pause(60);
    assert(linked && linked.runId === "run-9" && linked.focusArtifact === "artifact_run-9_1", "card run link wrong");
  } finally {
    delete store.artifacts;
    delete store.history;
    store.state.projects[0].tasks = originalTasks;
    await detail.close();
  }
});

test("Recent Agent Run history filters by date presets and jumps to Run detail", async () => {
  const now = new Date();
  const at = (daysAgo) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 10, 0, 0);
    return date.toISOString();
  };
  const dateKey = (daysAgo) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
  };
  const makeRun = (id, taskId, title, projectId, daysAgo, extra = {}) => ({
    id, task_id: taskId, task_title: title, project_id: projectId, template_id: "start-development",
    template_label: "Start development", template_stage: "in_progress", state: "launched", live_state: "done",
    created_at: at(daysAgo), updated_at: at(daysAgo), result_collected_at: at(daysAgo),
    decision_status: "pending", result_parsed: true, result_schema: "kanban.result.v2",
    fields_total: 2, artifacts_total: 1, artifact_kinds: ["commit"], ...extra,
  });
  const runs = [
    makeRun("run-today", "t1", "Task One", "p1", 0, { decision: { status: "pending", fields: {}, artifacts: {} } }),
    makeRun("run-yesterday", "t1", "Task One", "p1", 1, { decision_status: "adopted",
      decision: { status: "adopted", fields: { scope: { status: "adopted" } }, artifacts: { "0": { status: "adopted" } } } }),
    makeRun("run-two", "t2", "Task Two", "p2", 2, { decision_status: "partially_adopted",
      decision: { status: "partially_adopted", fields: { scope: { status: "conflict" } }, artifacts: {} } }),
    makeRun("run-four", "t1", "Task One", "p1", 4, { decision_status: "dismissed",
      decision: { status: "dismissed", fields: {}, artifacts: {} } }),
    makeRun("run-six", "t3", "Task Three", "p2", 6, { result_collected_at: at(0), updated_at: at(0) }),
    makeRun("run-old", "t4", "Old Task", "p1", 8),
  ];
  const request = async (path) => {
    assert(path === "/api/dispatch/runs", `Unexpected recent runs request: ${path}`);
    return { runs: structuredClone(runs) };
  };
  const store = { state: { projects: [
    { id: "p1", name: "Project One", tasks: [] },
    { id: "p2", name: "Project Two", tasks: [] },
  ] } };
  const opened = [];
  const recent = createRecentRuns({ store, request, onOpenRun: (id) => opened.push(id) });
  const dialog = document.getElementById("agent-runs-dialog");
  const range = document.getElementById("agent-runs-range");
  const dateInput = document.getElementById("agent-runs-date");
  const list = document.getElementById("agent-runs-list");
  const summary = document.getElementById("agent-runs-summary");
  try {
    recent.open();
    for (let i = 0; i < 100 && !(dialog.open && summary.textContent.includes("Today")); i += 1) await pause(20);
    assert(dialog.open && summary.textContent.includes("Today"), "Recent Agent Run history dialog did not open");
    assert([...range.options].map((option) => option.value).join(",") === "today,1d,3d,5d,7d,date", "Time range options missing");
    assert(range.value === "today", "Default range should be today");
    equal(summary.textContent, "1 task · 1 run · Today");
    equal([...list.querySelectorAll(".recent-run-row")].map((row) => row.dataset.runId), ["run-today"]);
    // Switching to 7d updates immediately without refetch.
    range.value = "7d"; range.dispatchEvent(new Event("change", { bubbles: true }));
    equal(summary.textContent, "3 tasks · 5 runs · 7 days");
    equal(list.querySelectorAll(".recent-task-group").length, 3);
    const firstGroup = list.querySelector(".recent-task-group");
    assert(firstGroup.textContent.includes("Task One") && firstGroup.textContent.includes("Project One"), "Task group heading/project missing");
    equal([...firstGroup.querySelectorAll(".recent-run-row")].map((row) => row.dataset.runId), ["run-today", "run-yesterday", "run-four"]);
    assert(firstGroup.textContent.includes("Start development") && firstGroup.textContent.includes("Awaiting review") && firstGroup.textContent.includes("Adopted"), "Run row status/template missing");
    assert(firstGroup.textContent.includes("1/1 fields · 0/0 artifacts") || firstGroup.textContent.includes("artifacts"), "Run row counts missing");
    // Preset filters update immediately without refetch.
    range.value = "1d"; range.dispatchEvent(new Event("change", { bubbles: true }));
    equal(summary.textContent, "1 task · 1 run · 1 day");
    range.value = "3d"; range.dispatchEvent(new Event("change", { bubbles: true }));
    equal(summary.textContent, "2 tasks · 3 runs · 3 days");
    range.value = "5d"; range.dispatchEvent(new Event("change", { bubbles: true }));
    equal(summary.textContent, "2 tasks · 4 runs · 5 days");
    // Specific date input switches mode to date and filters exactly.
    dateInput.value = dateKey(2);
    dateInput.dispatchEvent(new Event("change", { bubbles: true }));
    equal(range.value, "date");
    equal(summary.textContent, `1 task · 1 run · ${dateKey(2)}`);
    equal([...list.querySelectorAll(".recent-run-row")].map((row) => row.dataset.runId), ["run-two"]);
    dateInput.value = dateKey(20);
    dateInput.dispatchEvent(new Event("change", { bubbles: true }));
    assert(list.textContent.includes("No Agent runs in this time range"), "Empty date state missing");
    // Back to 7d and click a run -> closes dialog and opens Run detail.
    range.value = "7d"; range.dispatchEvent(new Event("change", { bubbles: true }));
    list.querySelector('[data-run-id="run-today"]').click();
    equal(opened, ["run-today"]);
    assert(!dialog.open, "Recent runs dialog should close before opening Run detail");
  } finally {
    if (dialog.open) dialog.close();
  }
});

registerGanttTests(test, assert, equal);

async function run() {
  const results = [];
  if (innerWidth < 1280 || innerHeight < 900) {
    results.push({
      name: "Browser regression viewport",
      passed: false,
      error: `Desktop layout assertions require at least a 1280x900 viewport (1440x1100 recommended); current viewport is ${innerWidth}x${innerHeight}. Resize the browser window and reload /__tests__.`,
    });
  } else {
    for (const { name, run } of tests) {
      try { await run(); results.push({ name, passed: true }); }
      catch (error) { results.push({ name, passed: false, error: error.message, stack: error.stack }); }
    }
  }
  tooltips.hide();
  const summary = { passed: results.filter((result) => result.passed).length, total: results.length, results };
  document.body.append(el("pre", { id: "browser-test-results", role: "status" }, [JSON.stringify(summary, null, 2)]));
  document.title = `${summary.passed}/${summary.total} browser regressions`;
  return summary;
}
test("Real UI: project tab order persists across reload without switching projects", async () => {
  assert(location.pathname === "/__tests__", "Use the isolated browser test server");
  const previous = localStorage.getItem("proj_kanban_project"), created = [];
  let frame;
  const request = async (path, method = "GET", body) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert(response.ok, `Request failed: ${path}`);
    return response.json();
  };
  try {
    for (const name of ["Sortable A", "Sortable B"]) {
      const state = await request("/api/projects", "POST", { name });
      created.push(state.projects.at(-1).id);
    }
    localStorage.setItem("proj_kanban_project", "browser");
    frame = el("iframe", { src: "/", title: "Project ordering integration", style: "width:1100px;height:700px" });
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.append(frame); await loaded;
    const wait = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (!predicate()) { assert(Date.now() < deadline, "Timed out waiting for project tabs"); await pause(20); }
    };
    const tabs = () => frame.contentDocument.getElementById("project-tabs");
    await wait(() => tabs().children.length >= 3);
    const win = frame.contentWindow, source = tabs().querySelector(`[data-project-id="${created[1]}"]`), target = tabs().querySelector('[data-project-id="browser"]');
    assert(source.draggable, "Project tabs are natively draggable");
    const transfer = new win.DataTransfer(), rect = target.getBoundingClientRect();
    source.dispatchEvent(new win.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new win.DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 1 }));
    target.dispatchEvent(new win.DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    source.dispatchEvent(new win.DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
    await wait(() => tabs().firstElementChild.dataset.projectId === created[1] && tabs().getAttribute("aria-busy") === "false");
    equal(tabs().querySelector('[aria-current="page"]').dataset.projectId, "browser");
    equal((await request("/api/state")).projects[0].id, created[1]);
    const reloaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    frame.contentWindow.location.reload(); await reloaded;
    await wait(() => tabs().children.length >= 3);
    equal(tabs().firstElementChild.dataset.projectId, created[1]);
    equal(tabs().querySelector('[aria-current="page"]').dataset.projectId, "browser");
    assert(frame.contentDocument.getElementById("message").hidden, "Reordering shows no errors");
  } finally {
    frame?.remove();
    for (const id of created) await request(`/api/projects/${id}`, "DELETE");
    if (previous == null) localStorage.removeItem("proj_kanban_project"); else localStorage.setItem("proj_kanban_project", previous);
  }
});

window.browserTestsDone = run();
