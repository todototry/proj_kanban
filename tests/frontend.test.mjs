import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../static/js/api.mjs";
import { createSaveSession } from "../static/js/task-detail.mjs";
import { detailCheckState, detailStage, transitionHint } from "../static/js/workflow.mjs";
import { AGREEMENT_FIELDS } from "../static/js/scope.mjs";
import { historyRows, historyValue } from "../static/js/history.mjs";
import { dropIntent, todayGroups } from "../static/js/board.mjs";
import { COLUMNS, stageName, fieldName, PRIORITIES, priorityOf, progressState, progressSummary, progressOf, stressLevel, stressSummary, todayStress, todayRelated, moveQuestions, transitionAllowed, transitionTargets, visibleTaskIds, todayTaskIds, sortTasks, overdue, QUESTIONS, REQUIRED_CHECKS, questionsFor, checkPreview, checkValueState, checkState, readChecks } from "../static/js/workflow.mjs";
import { ATTENTION_ACTIONS, attentionActionOf, attentionState } from "../static/js/attention.mjs";

test("attention choices include At Risk and preserve legacy concerns", () => {
  assert.deepEqual(ATTENTION_ACTIONS.map((item) => item.id), ["none", "clarify", "align", "solve", "follow_up", "at_risk"]);
  assert.ok(ATTENTION_ACTIONS.every((item) => item.hint.split("\n").length === 2));
  assert.equal(attentionActionOf("at-risk"), "at_risk");
  assert.equal(attentionActionOf("unclear"), "clarify");
  assert.equal(attentionActionOf("hindrance"), "follow_up");
  assert.equal(attentionActionOf("挑战性"), "solve");
  assert.deepEqual(attentionState({ stress_type: "at-risk", block_reason: "Missing access" }), { attention_action: "at_risk", attention_note: "Missing access" });
  assert.equal(fieldName("attention_action"), "Attention");
  assert.equal(stageName("defining"), "Defining");
  assert.equal(stageName("delivering"), "Delivering");
});

test("stage stress counts all four bands, including delivered tasks and legacy scores", () => {
  const tasks = [0, 3, 4, 5, 6, 8, 9, 10].map((stress_score) => ({ stress_score, status: "delivering" }));
  const before = structuredClone(tasks);
  assert.deepEqual(stressSummary(tasks), { total: 8, high: 4, counts: [2, 2, 2, 2], percent: 50, average: "5.6" });
  assert.deepEqual(tasks, before);
  assert.deepEqual(stressSummary(), { total: 0, high: 0, counts: [0, 0, 0, 0], percent: null, average: null });
  assert.equal(stressSummary([{ control_score: 2 }, {}]).high, 1);
});

const rules = {
  normal_flow: ["backlog", "defining", "in_progress", "delivering", "archived"],
  transitions: { backlog: ["defining"], defining: ["backlog", "in_progress", "blocked"], in_progress: ["defining", "blocked", "delivering"], blocked: ["backlog", "defining", "in_progress", "delivering"], delivering: ["in_progress", "blocked", "archived"], archived: ["delivering", "blocked"] },
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([stage, items]) => [stage, items.map((item) => item.id)])),
};
const draft = (title = "Original") => ({ title, description: "", checks: { ship: "First" } });

test("history filters by field, sorts newest first and leaves stored logs untouched", () => {
  const log = [
    { field_name: "ship", timestamp: "2026-12-11 09:00", origin_state: "", new_state: "First" },
    { field_name: "risk", timestamp: "2026-12-11 11:00" },
    { field_name: "ship", timestamp: "2026-12-11 10:00", origin_state: "First", new_state: "Next" },
  ];
  const before = structuredClone(log);
  assert.deepEqual(historyRows(log, "ship").map((row) => row.new_state), ["Next", "First"]);
  assert.equal(historyRows(log)[0].field_name, "risk");
  assert.deepEqual(log, before);
  assert.deepEqual(historyRows(undefined, "ship"), []);
});

test("check previews contain explanations and complete values, not history", () => {
  const text = "Full scope\n" + "A long answer. ".repeat(100);
  const preview = checkPreview(QUESTIONS.defining[1], text);
  assert.equal(preview.filled, true);
  assert.equal(preview.value, text.trim());
  assert.ok(preview.tooltip.includes(text.trim()));
  assert.ok(preview.tooltip.includes(QUESTIONS.defining[1].hint));
  assert.equal(checkPreview(QUESTIONS.defining[0], "decided").value, "Decided work");
  assert.equal(checkPreview(QUESTIONS.defining[1], "  ").filled, false);
  assert.equal(checkPreview(QUESTIONS.defining[1], "").value, "Not answered");
});

test("definition check hints provide concise English and Chinese templates", () => {
  const prompts = [
    ["backlog", "pain", "Pain", "When [who]", "当[谁]处于[情境]时，需要[完成什么事]，但受阻于[障碍]，导致[负面影响]。"],
    ["backlog", "value", "Value", "Help [who]", "帮助[谁]实现[期望变化]，带来[具体收益]。"],
    ["defining", "scope", "Scope", "Address [main pain]", "本轮解决[主要痛点]，实现[关键价值]；不包括[范围外事项]。"],
    ["defining", "deliverable", "Deliverable", "Provide [usable output]", "交付[可用成果]，供[谁]用于[具体用途]。"],
    ["defining", "criteria", "Criteria", "Accept when", "当[可观察的证据]达到[约定标准]时，通过验收。"],
  ];
  for (const [stage, id, label, englishPrefix, chinese] of prompts) {
    const item = QUESTIONS[stage].find((item) => item.id === id);
    const lines = item.hint.split("\n");
    assert.equal(item.label, label);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith(englishPrefix));
    assert.equal(lines[1], chinese);
    const preview = checkPreview(item, "Existing answer");
    assert.ok(lines.every((line) => preview.tooltip.includes(line)));
    assert.equal(preview.value, "Existing answer");
  }
});

test("definition prompts use concise English templates matching their hints", () => {
  const prompts = { pain: "When [who] is in [situation], they need to [get a job done], but [barrier], resulting in [negative impact].", value: "Help [who] achieve [desired change], creating [benefit].", scope: "Address [main pain] for [key value]; exclude [out of scope].", deliverable: "Provide [usable output] for [who] to [use].", criteria: "Accept when [observable evidence] meets [agreed standard].", who: "[owner] is responsible; [support] helps with [contribution].", class: "Idea, suggestion, or decided work?" };
  for (const [id, prompt] of Object.entries(prompts)) {
    const item = Object.values(QUESTIONS).flat().find(item => item.id === id);
    assert.equal(item.prompt, prompt);
    assert.ok(prompt.length <= 120 && !prompt.includes("\n"));
    assert.doesNotMatch(prompt, /\p{Script=Han}/u);
    assert.ok(item.hint.length > prompt.length);
    assert.ok(checkPreview(item, "Original answer").tooltip.includes(item.hint));
    assert.equal(checkPreview(item, "Original answer").value, "Original answer");
  }
});

test("every check tag has a short bilingual hint without changing field types or choices", () => {
  const items = Object.values(QUESTIONS).flat();
  assert.equal(items.length, 17);
  for (const item of items) {
    const lines = item.hint.split("\n");
    assert.equal(lines.length, 2, item.id);
    assert.equal(lines[0], item.prompt, item.id);
    assert.ok(lines[0].length <= 120, item.id);
    assert.doesNotMatch(lines[0], /\p{Script=Han}/u);
    assert.match(lines[1], /\p{Script=Han}/u);
    assert.ok(lines[1].length <= 70, item.id);
    assert.ok(checkPreview(item, "Saved answer").tooltip.includes(item.hint));
  }
  assert.equal(QUESTIONS.blocked.find(item => item.id === "when").type, "date");
  assert.deepEqual(QUESTIONS.defining.find(item => item.id === "class").options, [["idea", "Idea"], ["suggestion", "Suggestion"], ["decided", "Decided work"]]);
});

test("normal delivery does not require a Blocked detour", () => {
  assert.equal(transitionAllowed("in_progress", "delivering", rules), true);
  assert.equal(transitionAllowed("defining", "delivering", rules), false);
  assert.deepEqual(moveQuestions({ status: "in_progress", checks: {} }, "delivering", rules).map((item) => item.id), ["find", "risk"]);
});

test("Approach belongs only to In progress and is required there, not agreement", () => {
  const item = QUESTIONS.in_progress.find(item => item.id === "approach");
  assert.ok(item);
  for (const [stage, items] of Object.entries(QUESTIONS)) {
    assert.equal(items.some(item => item.id === "approach"), stage === "in_progress");
  }
  assert.equal(AGREEMENT_FIELDS.includes("approach"), false);
  assert.equal(checkState(item, "  ", "in_progress", rules).missing, true);
  assert.equal(checkState(item, "Validate a prototype first", "in_progress", rules).missing, false);
  assert.equal(checkState(item, "", "defining", rules).missing, false);
  assert.equal(fieldName("approach"), "Approach");
});

test("resuming from Blocked does not require new answers", () => {
  assert.deepEqual(moveQuestions({ status: "blocked", checks: {} }, "in_progress", rules), []);
  assert.deepEqual(moveQuestions({ status: "blocked", checks: {} }, "defining", rules), []);
  assert.deepEqual(moveQuestions({ status: "blocked", checks: {} }, "delivering", rules), []);
});

test("menus put the normal next step and blocked resumption first", () => {
  assert.equal(transitionTargets("in_progress", rules)[0].id, "delivering");
  assert.equal(transitionTargets("blocked", rules)[0].id, "in_progress");
});

test("leaving Backlog asks both its own and Define's missing required questions", () => {
  const missing = moveQuestions({ status: "backlog", checks: { pain: "Existing", scope: "Existing" } }, "defining", rules);
  assert.deepEqual(missing.map((item) => item.id), ["value", "class", "deliverable", "criteria", "who"]);
});

test("all stages share required, optional and invalid check detection", () => {
  for (const [status, ids] of Object.entries(REQUIRED_CHECKS)) {
    for (const item of QUESTIONS[status]) {
      const state = checkState(item, "  ", status);
      assert.equal(state.attention, ids.includes(item.id), `${status}/${item.id}`);
      assert.equal(state.missing, ids.includes(item.id));
      assert.equal(checkState(item, item.options?.[0][0] || (item.type === "date" ? "2026-12-13" : "Defined"), status).attention, false);
    }
  }
  assert.equal(checkState(QUESTIONS.defining[4], "", "in_progress").attention, false);
  assert.equal(checkState(QUESTIONS.defining[4], "", "archived").attention, false);
  assert.equal(checkState(QUESTIONS.in_progress.find(item => item.id === "find"), "", "in_progress").requirement.kind, "review");
});

test("checks reject unknown decisions and impossible dates, not honest no-risk answers", () => {
  assert.equal(checkValueState(QUESTIONS.defining[0], "unknown").filled, false);
  assert.equal(checkPreview(QUESTIONS.defining[0], "unknown").filled, false);
  const followup = QUESTIONS.blocked[2];
  for (const value of ["2026-02-30", "2026-13-01", "0000-01-01", "tomorrow"]) assert.equal(checkValueState(followup, value).valid, false);
  assert.equal(checkValueState(followup, "2028-02-29").filled, true);
  assert.equal(checkState(QUESTIONS.in_progress.find(item => item.id === "risk"), "No known risks", "in_progress").filled, true);
});

test("detail always checks all five agreement fields without changing card rules", () => {
  for (const { id: status } of COLUMNS) {
    for (const id of AGREEMENT_FIELDS) {
      const item = QUESTIONS.defining.find((item) => item.id === id);
      assert.equal(detailCheckState(item, "  ", { status }, rules).attention, true, `${status}/${id}`);
      assert.equal(detailCheckState(item, id === "class" ? "decided" : "Filled", { status }, rules).attention, false);
      assert.equal(checkState(item, "", status, rules).attention, status === "defining");
    }
  }
});

test("detail accumulates all earlier normal checks, not future or Blocked checks", () => {
  const stages = ["backlog", "defining", "in_progress", "delivering"];
  for (const [rank, status] of stages.entries()) {
    for (const [ownerRank, owner] of stages.entries()) {
      for (const item of QUESTIONS[owner]) {
        const expected = AGREEMENT_FIELDS.includes(item.id) || ownerRank < rank || owner === status && REQUIRED_CHECKS[status].includes(item.id);
        assert.equal(detailCheckState(item, "", { status }, rules).attention, expected, `${status}/${item.id}`);
      }
    }
    for (const item of QUESTIONS.blocked) assert.equal(detailCheckState(item, "", { status }, rules).attention, false);
  }
  assert.equal(detailCheckState(QUESTIONS.in_progress.find(item => item.id === "find"), "No new findings", { status: "delivering" }, rules).attention, false);
});

test("special detail stages follow the latest history chain and tolerate legacy tasks", () => {
  const row = (origin_state, new_state) => ({ field_name: "status", origin_state, new_state });
  const blocked = { status: "blocked", action_log: [row("defining", "blocked"), row("in_progress", "defining"), row("defining", "in_progress")] };
  assert.equal(detailStage(blocked, rules), "defining");
  assert.equal(detailCheckState(QUESTIONS.backlog[0], "", blocked, rules).attention, true);
  assert.equal(detailCheckState(QUESTIONS.in_progress[0], "", blocked, rules).attention, false);
  assert.equal(detailCheckState(QUESTIONS.blocked[0], "", blocked, rules).attention, true);
  const nested = { status: "blocked", action_log: [row("archived", "blocked"), row("delivering", "archived")] };
  assert.equal(detailStage(nested, rules), "delivering");
  const archived = { status: "archived", action_log: [row("defining", "archived")] };
  assert.equal(detailStage(archived, rules), "defining");
  assert.equal(detailCheckState(QUESTIONS.in_progress[0], "", archived, rules).attention, false);
  assert.equal(detailStage({ status: "blocked" }, rules), null);
  assert.equal(detailCheckState(QUESTIONS.backlog[0], "", { status: "blocked" }, rules).attention, false);
  assert.equal(detailStage({ status: "archived" }, rules), "delivering");
  assert.equal(detailCheckState(QUESTIONS.delivering[0], "", { status: "archived" }, rules).attention, true);
});

test("Backlog cannot enter Blocked until defining a goal; other statuses retain their moves", () => {
  for (const { id } of COLUMNS) assert.equal(transitionAllowed(id, "blocked", rules), id !== "backlog");
  assert.deepEqual(transitionTargets("backlog", rules).map((column) => column.id), ["defining"]);
  for (const target of ["in_progress", "blocked", "delivering"]) {
    assert.equal(transitionHint("backlog", target), "Move to Defining first to clarify the goal and Work agreement.");
  }
  assert.equal(transitionHint("defining", "blocked"), null);
  for (const destination of ["board", "today"]) {
    assert.equal(dropIntent({ id: "a", status: "backlog" }, { source: "board", destination, status: "blocked" }, { tasks: [], plate: {} }, rules).valid, false);
  }
  assert.equal(transitionAllowed("blocked", "backlog", rules), true);
  assert.deepEqual(moveQuestions({ status: "blocked" }, "backlog", rules), []);
});

test("Defining cannot advance with missing agreement fields; Blocked requires Dependency", () => {
  assert.deepEqual(moveQuestions({ status: "defining", checks: { class: "invalid", scope: "Scope", deliverable: "Output", criteria: "Pass", ship: "Ship" } }, "in_progress", rules).map(x => x.id), ["class", "who", "approach"]);
  assert.deepEqual(moveQuestions({ status: "in_progress", checks: { stuck: "Stuck", when: "2026-12-13" } }, "blocked", rules).map(x => x.id), ["find", "risk", "wait"]);
});

test("optional stage guidance does not change allowed transitions", () => {
  assert.deepEqual(moveQuestions({ status: "in_progress", checks: {} }, "delivering", rules, { gate_mode: "hover" }), []);
  assert.equal(transitionAllowed("backlog", "delivering", rules), false);
});

test("question rendering follows server-approved field IDs", () => {
  assert.deepEqual(questionsFor("in_progress", { check_fields: { in_progress: ["risk"] } }).map((item) => item.id), ["risk"]);
});

test("searching for a child retains its parent as context", () => {
  const tasks = [{ id: "parent", title: "Release" }, { id: "child", parent_id: "parent", title: "Fix permissions" }, { id: "other", title: "Other" }];
  assert.deepEqual([...visibleTaskIds(tasks, { query: "permissions" })].sort(), ["child", "parent"]);
});

test("search includes notes and combines with priority filtering", () => {
  const tasks = [{ id: "a", title: "One", description: "Access", priority: 1 }, { id: "b", title: "Two", description: "Access", priority: 3 }];
  assert.deepEqual([...visibleTaskIds(tasks, { query: "ACCESS", priority: "1" })], ["a"]);
});

test("global filters combine stress, attention, priority and search across statuses", () => {
  const tasks = [
    { id: "a", title: "Clarify access", priority: 0, stress_score: 8, stress_type: "unclear", status: "defining" },
    { id: "b", title: "Clarify access", priority: 0, stress_score: 9, stress_type: "unclear", status: "in_progress" },
    { id: "c", title: "Clarify access", priority: 0, stress_score: 5, stress_type: "align", status: "defining" },
  ];
  const before = structuredClone(tasks);
  assert.deepEqual([...visibleTaskIds(tasks, { query: "ACCESS", priority: "0", stress: "high-plus", attention: "unclear" })], ["a", "b"]);
  assert.deepEqual([...visibleTaskIds(tasks, { stress: "very-high" })], ["b"]);
  assert.deepEqual([...visibleTaskIds(tasks, { stress: "high" })], ["a"]);
  assert.deepEqual([...visibleTaskIds(tasks, { attention: "wait" })], []);
  assert.deepEqual([...visibleTaskIds(tasks)], ["a", "b", "c"]);
  assert.deepEqual(tasks, before);
});

test("stress filters use the existing bands, legacy values and parent context", () => {
  const tasks = [0, 3, 4, 5, 6, 8, 9, 10].map((stress_score) => ({ id: String(stress_score), stress_score }));
  for (const [stress, ids] of [["low", ["0", "3"]], ["medium", ["4", "5"]], ["high", ["6", "8"]], ["very-high", ["9", "10"]], ["high-plus", ["6", "8", "9", "10"]]]) {
    assert.deepEqual([...visibleTaskIds(tasks, { stress })], ids);
  }
  const family = [{ id: "parent", stress_score: 1 }, { id: "child", parent_id: "parent", control_score: 2, stress_type: "unclear" }, { id: "legacy", stress_type: "hindrance" }, { id: "default" }];
  assert.deepEqual([...visibleTaskIds(family, { stress: "high-plus", attention: "unclear" })].sort(), ["child", "parent"]);
  assert.deepEqual([...visibleTaskIds(family, { attention: "wait" })], ["legacy"]);
  assert.deepEqual([...visibleTaskIds(family, { stress: "medium", attention: "normal" })], ["default"]);
});

test("Today shows one reference per valid root and ignores archived/orphan entries", () => {
  const project = { tasks: [{ id: "root", status: "in_progress" }, { id: "kid", parent_id: "root", status: "in_progress" }, { id: "old", status: "archived" }], plate: { entries: ["root", "root", "kid", "old", "missing"].map((task_id) => ({ task_id, active: true })) } };
  assert.deepEqual([...todayTaskIds(project)], ["root"]);
});

const plannedProject = (tasks, ids = []) => ({ tasks, plate: { closed: false, entries: ids.map((task_id) => ({ task_id, active: true })) } });

test("Today retains status columns, including empty ones, without changing task data", () => {
  const project = plannedProject([{ id: "a", status: "in_progress", checks: { ship: "Keep" } }, { id: "b", status: "blocked" }], ["a", "b"]);
  const before = structuredClone(project);
  const groups = todayGroups(project);
  assert.deepEqual(groups.map((group) => group.id), ["backlog", "defining", "in_progress", "blocked", "delivering"]);
  assert.deepEqual(groups.find((group) => group.id === "in_progress").tasks, [project.tasks[0]]);
  assert.equal(groups.find((group) => group.id === "defining").tasks.length, 0);
  assert.deepEqual(project, before);
});

test("Today preserves entry order within each status and retains hidden-column references", () => {
  const project = plannedProject([{ id: "a", status: "in_progress" }, { id: "b", status: "backlog" }, { id: "c", status: "in_progress" }], ["c", "b", "a", "c"]);
  const groups = todayGroups(project, COLUMNS.filter((column) => !["backlog", "archived"].includes(column.id)));
  assert.deepEqual(groups.find((group) => group.id === "in_progress").tasks.map((task) => task.id), ["c", "a"]);
  assert.deepEqual(groups.find((group) => group.id === "backlog").tasks.map((task) => task.id), ["b"]);
  assert.equal(groups.flatMap((group) => group.tasks).length, 3);
});

test("a board drop into Today keeps the original status by default", () => {
  const task = { id: "a", status: "in_progress" }, project = plannedProject([task]);
  const plan = dropIntent(task, { source: "board", destination: "today" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, true);
  assert.equal(plan.status, "in_progress");
  assert.equal(plan.removeToday, false);
});

test("moving inside Today changes status without ending or recreating membership", () => {
  const task = { id: "a", status: "in_progress" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "today", destination: "today", status: "delivering" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.status, "delivering");
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("an unplanned task can enter a different Today column as one confirmed action", () => {
  const task = { id: "a", status: "defining" }, project = plannedProject([task]);
  const plan = dropIntent(task, { source: "board", destination: "today", status: "in_progress" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, true);
  assert.equal(plan.status, "in_progress");
});

test("dropping a planned board task back into Today does not add another entry", () => {
  const task = { id: "a", status: "in_progress" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "board", destination: "today" }, project, rules);
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("moving a board task between statuses preserves Today membership", () => {
  const task = { id: "a", status: "in_progress" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "board", destination: "board", status: "blocked" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("dropping a Today reference on the board removes it, with an optional status move", () => {
  const task = { id: "a", status: "in_progress" }, project = plannedProject([task], ["a"]);
  for (const status of ["in_progress", "delivering"]) {
    const plan = dropIntent(task, { source: "today", destination: "board", status }, project, rules);
    assert.equal(plan.valid, true);
    assert.equal(plan.removeToday, true);
    assert.equal(plan.status, status);
  }
});

test("Today still refuses archived tasks, closed entries and skipped stages", () => {
  for (const [task, closed, status] of [
    [{ id: "a", status: "archived" }, false, "delivering"],
    [{ id: "a", status: "in_progress" }, true, "in_progress"],
    [{ id: "a", status: "defining" }, false, "delivering"],
  ]) {
    const project = plannedProject([task]); project.plate.closed = closed;
    assert.equal(dropIntent(task, { source: "board", destination: "today", status }, project, rules).valid, false);
  }
});

test("all four priorities preserve old values, filter and sort including zero", () => {
  assert.deepEqual(PRIORITIES.map((item) => item.label), ["Very high", "High", "Medium", "Low"]);
  assert.equal(priorityOf({ priority: 1 }).label, "High");
  assert.equal(priorityOf({}).label, "Medium");
  const tasks = [1, 3, 0, 2].map((priority) => ({ id: String(priority), priority }));
  assert.deepEqual([...visibleTaskIds(tasks, { priority: "0" })], ["0"]);
  assert.deepEqual(sortTasks(tasks, "defining").map((task) => task.priority), [0, 1, 2, 3]);
  assert.equal(historyValue("priority", "0"), "Very high");
  assert.equal(historyValue("priority", "2"), "Medium");
  assert.equal(historyValue("progress", "40"), "40%");
});

test("progress pace compares calendar dates, with tolerance and neutral missing dates", () => {
  const task = { started_at: "2026-12-01", deadline: "2026-12-11", progress: 40 };
  assert.equal(progressState(task, "2026-12-06").expected, 50);
  assert.equal(progressState(task, "2026-12-06").state, "behind");
  assert.equal(progressState({ ...task, progress: 45 }, "2026-12-06").state, "on-track");
  assert.equal(progressState({ ...task, progress: 70 }, "2026-12-06").state, "on-track");
  assert.equal(progressState(task, "2026-11-30").expected, 0);
  assert.equal(progressState({ ...task, progress: 99 }, "2026-12-12").state, "behind");
  assert.equal(progressState({ ...task, progress: 100 }, "2026-12-12").state, "on-track");
  for (const dates of [{}, { started_at: "2026-12-11", deadline: "2026-12-11" }, { started_at: "2026-12-12", deadline: "2026-12-11" }, { started_at: "2026-02-30", deadline: "2026-12-11" }]) {
    assert.equal(progressState({ progress: 40, ...dates }).state, "neutral");
  }
  assert.equal(progressOf({ status: "delivering" }), 100);
  assert.equal(progressOf({}), 0);
  assert.equal(progressOf({ progress: 120 }), 100);
});

test("Today accepts a subtask but never detaches it or changes its parent's status", () => {
  const task = { id: "kid", parent_id: "parent", status: "in_progress" }, project = plannedProject([task]);
  const enter = dropIntent(task, { source: "board", destination: "today" }, project, rules);
  assert.equal(enter.valid, true);
  assert.equal(enter.parentId, "parent");
  const otherColumn = dropIntent(task, { source: "board", destination: "today", status: "delivering" }, project, rules);
  assert.equal(otherColumn.valid, true);
  assert.equal(otherColumn.status, "in_progress");
  assert.equal(dropIntent(task, { source: "today", destination: "board" }, project, rules).parentId, "parent");
});

test("progress hover quantifies ahead, behind and unavailable schedule", () => {
  const dates = { started_at: "2026-12-01", deadline: "2026-12-11" };
  const ahead = progressState({ ...dates, progress: 70 }, "2026-12-06");
  assert.equal(ahead.difference, 20);
  assert.equal(ahead.hint, "Current progress: 70%\nExpected progress: 50%\nAhead by 20 percentage points");
  assert.match(progressState({ ...dates, progress: 40 }, "2026-12-06").hint, /Behind by 10 percentage points/);
  assert.match(progressState({ ...dates, progress: 50 }, "2026-12-06").hint, /On schedule · 0 percentage points/);
  assert.equal(progressState({ ...dates, progress: 100 }, "2026-12-06").expected, 50);
  assert.match(progressState({ progress: 70 }).hint, /Expected progress: Not available/);
});

test("progress summary is one line, with a signed percentage-point difference", () => {
  assert.equal(progressSummary({ actual: 60, expected: 50, difference: 10 }), "Expected 50% · Current 60% · Δ +10pp");
  assert.equal(progressSummary({ actual: 40, expected: 50, difference: -10 }), "Expected 50% · Current 40% · Δ -10pp");
  assert.equal(progressSummary({ actual: 50, expected: 50, difference: 0 }), "Expected 50% · Current 50% · Δ 0pp");
  assert.equal(progressSummary({ actual: 70, expected: null, difference: null }), "Expected — · Current 70% · Δ —");
});

test("Today shows standalone collapsed subtasks and prevents parent/child double counting", () => {
  const tasks = [{ id: "parent", status: "in_progress" }, { id: "kid", parent_id: "parent", status: "in_progress" }, { id: "sibling", parent_id: "parent", status: "in_progress" }];
  const project = plannedProject(tasks, ["kid", "parent", "sibling", "kid"]);
  assert.deepEqual([...todayTaskIds(project)], ["kid", "sibling"]);
  assert.deepEqual(todayGroups(project).find((group) => group.id === "in_progress").tasks.map((task) => task.id), ["kid", "sibling"]);
  assert.deepEqual(todayRelated(project, tasks[0]).map((task) => task.id), ["kid", "sibling"]);
});

test("four stress bands and Today statistics count pending entries only", () => {
  assert.deepEqual([0, 3, 4, 5, 6, 8, 9, 10].map((score) => stressLevel(score).id), ["low", "low", "medium", "medium", "high", "high", "very-high", "very-high"]);
  const tasks = [3, 5, 8, 9, 10].map((stress_score, i) => ({ id: String(i), stress_score, status: i === 4 ? "delivering" : "in_progress" }));
  const stats = todayStress(plannedProject(tasks, tasks.map((task) => task.id)));
  assert.deepEqual(stats.counts, [1, 1, 1, 1]);
  assert.equal(stats.total, 4);
  assert.equal(stats.high, 2);
  assert.equal(stats.percent, 50);
  assert.equal(stats.average, "6.3");
  assert.equal(todayStress(plannedProject(tasks)).percent, null);
});

test("the optional Archived column is outside Today membership", () => {
  const task = { id: "a", status: "delivering" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "today", destination: "today", status: "archived" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.destination, "board");
  assert.equal(plan.removeToday, true);
  assert.equal(plan.addToday, false);
});

test("reading fixed-choice answers ignores unchecked radios, including an optional blank", () => {
  const inputs = [
    { dataset: { check: "class" }, type: "radio", value: "idea", checked: true },
    { dataset: { check: "class" }, type: "radio", value: "suggestion", checked: false },
    { dataset: { check: "class" }, type: "radio", value: "decided", checked: false },
    { dataset: { check: "check" }, type: "radio", value: "yes", checked: false },
    { dataset: { check: "check" }, type: "radio", value: "", checked: true },
    { dataset: { check: "ship" }, type: "textarea", value: " Keep the note " },
  ];
  assert.deepEqual(readChecks({ querySelectorAll: () => inputs }), { class: "idea", check: "", ship: "Keep the note" });
});

test("manual order takes precedence over priority", () => {
  const tasks = [{ id: "a", sort_order: 1, priority: 1 }, { id: "b", sort_order: 0, priority: 3 }, { id: "c", priority: 1 }];
  assert.deepEqual(sortTasks(tasks, "defining").map((task) => task.id), ["b", "a", "c"]);
});

test("finished tasks are not marked overdue", () => {
  assert.equal(overdue({ deadline: "2026-12-10", status: "in_progress" }, "2026-12-11"), true);
  assert.equal(overdue({ deadline: "2026-12-10", status: "delivering" }, "2026-12-11"), false);
});

test("queued saves use their captured draft, not a newer editor value", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("First"), { autosave: false });
  const first = session.save();
  session.update(draft("Second"), { autosave: false });
  const second = session.save();
  await Promise.all([first, second]);
  assert.deepEqual(sent.map((payload) => payload.title), ["First", "Second"]);
  assert.equal(session.dirty, true); // Data saved; its session log is not committed yet.
  session.dispose();
});

test("autosave never submits status or resumes a pending move", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update({ ...draft(), checks: { ship: "Complete", find: "Learned", risk: "None" } }, { autosave: false });
  await session.save();
  assert.equal(sent.length, 1);
  assert.equal("status" in sent[0], false);
  assert.equal(sent[0].record_log, false);
  session.dispose();
});

test("commit logs against the opening snapshot, not intermediate autosaves", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("Intermediate"), { autosave: false });
  await session.save();
  session.update(draft("Final"), { autosave: false });
  await session.save();
  await session.save({ recordLog: true });
  assert.equal(sent.at(-1).log_origin.title, "Original");
  assert.equal(sent.at(-1).title, "Final");
  assert.equal(sent.at(-1).record_log, true);
  assert.equal(session.dirty, false);
  session.dispose();
});

test("failed save keeps a dirty draft and exposes retry; a later commit recovers", async () => {
  let fail = true;
  const statuses = [];
  const session = createSaveSession({ initial: draft(), persist: async () => { if (fail) throw new Error("Offline"); }, onStatus: (status) => statuses.push(status) });
  session.update(draft("Keep me"), { autosave: false });
  await assert.rejects(session.save({ recordLog: true }), /Offline/);
  assert.equal(session.draft.title, "Keep me");
  assert.equal(session.dirty, true);
  assert.equal(statuses.at(-1), "error");
  fail = false;
  await session.save({ recordLog: true });
  assert.equal(session.dirty, false);
  assert.equal(statuses.at(-1), "saved");
  session.dispose();
});

test("saving an unchanged session sends no request or duplicate log", async () => {
  let count = 0;
  const session = createSaveSession({ initial: draft(), persist: async () => count++ });
  await session.save(); await session.save({ recordLog: true });
  assert.equal(count, 0);
  session.dispose();
});

test("reverting an autosaved edit saves the original without inventing a net change", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("Temporary"), { autosave: false }); await session.save();
  session.update(draft(), { autosave: false }); await session.save({ recordLog: true });
  assert.deepEqual(sent.at(-1).log_origin, draft());
  assert.equal(session.dirty, false);
  session.dispose();
});

test("disposing an editor cancels its scheduled autosave", () => {
  let scheduled = null;
  const session = createSaveSession({ initial: draft(), persist: async () => assert.fail("Unexpected write"), schedule: (callback) => { scheduled = callback; return 1; }, cancel: (id) => { if (id === 1) scheduled = null; } });
  session.update(draft("Later"));
  assert.equal(typeof scheduled, "function");
  session.dispose();
  assert.equal(scheduled, null);
});

test("all store mutations serialize and snapshot their request bodies", async () => {
  let release, started;
  const ready = new Promise((resolve) => { started = resolve; });
  const firstResponse = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const store = createStore(async (path, options) => { calls.push([path, options]); if (path === "/first") { started(); return firstResponse; } return { projects: [{ id: "final" }] }; });
  const body = { title: "Captured" };
  const first = store.mutate("/first", { method: "PATCH", body });
  const second = store.mutate("/second", { method: "POST" });
  body.title = "Changed later";
  await ready;
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].body.title, "Captured");
  release({ projects: [{ id: "first" }] });
  await Promise.all([first, second]);
  assert.deepEqual(calls.map(([path]) => path), ["/first", "/second"]);
  assert.equal(store.state.projects[0].id, "final");
});

test("a failed store mutation does not poison later writes", async () => {
  const store = createStore(async (path) => { if (path === "/fail") throw new Error("Failed"); return { projects: [{ id: "ok" }] }; });
  const first = assert.rejects(store.mutate("/fail", { method: "POST" }), /Failed/);
  const second = store.mutate("/recover", { method: "POST" });
  await Promise.all([first, second]);
  assert.equal(store.state.projects[0].id, "ok");
});
