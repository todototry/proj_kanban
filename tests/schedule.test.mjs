import test from "node:test";
import assert from "node:assert/strict";
import { dayNumber, dayString, shiftDay, scheduleOf, taskSchedule, planningOrder, associations, planningGroups, taskWarnings, milestoneWarnings, gestureDates, addReference, timingRisks, planningExtent } from "../static/js/schedule.mjs";
import { progressState } from "../static/js/workflow.mjs";
import { taskPayload } from "../static/js/task-detail.mjs";

const task = { id: "a", title: "A", status: "in_progress", started_at: "2026-12-10", deadline: "2026-12-15", progress: 40 };
const project = { id: "p", tasks: [task, { id: "b", status: "defining" }, { id: "c", status: "archived", started_at: "2026-12-10", deadline: "2026-12-10" }, { ...task, id: "d" }], milestones: [
  { id: "m1", title: "First", status: "open", target_date: "2026-12-14", criteria: "Verified", task_ids: ["a", "b", "c"] },
  { id: "m2", title: "Second", status: "open", task_ids: ["a"] },
] };

test("timing risks distinguish overdue, pace, target overruns and dependency overlaps without mutation", () => {
  const predecessor = { id: "p", title: "Prepare", deadline: "2026-12-10" };
  const successor = { ...task, predecessor_ids: ["p"] }, p = { tasks: [predecessor, successor] }, before = structuredClone(p);
  assert.deepEqual(timingRisks(successor, null, p, "2026-12-16"), ["Overdue", "Dependency overlap: Prepare"]);
  assert.deepEqual(timingRisks({ ...successor, progress: 100 }, null, p, "2026-12-16"), ["Dependency overlap: Prepare"]);
  assert.ok(timingRisks(task, project.milestones[0], project, "2026-12-14").includes("Behind plan"));
  assert.ok(timingRisks(task, project.milestones[0], project, "2026-12-14").includes("After milestone target"));
  assert.deepEqual(timingRisks({}, null, p, "2026-12-16"), []);
  assert.deepEqual(p, before);
});
test("fit extent includes off-window task endpoints and milestone targets but no invented placeholder dates", () => {
  const groups = [{ tasks: [{ started_at: "2027-02-01", deadline: "2027-03-01" }, {}], milestone: { target_date: "2027-04-01" } }];
  const extent = planningExtent(groups, "2026-12-13");
  assert.equal(dayString(extent.start), "2027-01-30");
  assert.equal(dayString(extent.start + extent.days - 1), "2027-04-03");
  assert.equal(planningExtent([], "2026-12-13").days, 5);
});

test("calendar dates round-trip without DST or years 0-99 conversion", () => {
  for (const day of ["2026-03-08", "2026-11-01", "2024-02-29", "0099-01-01", "0001-01-01"]) assert.equal(dayString(dayNumber(day)), day);
  for (const day of ["2026-02-29", "2026-02-30", "2026-13-01", "0000-01-01", "", null]) assert.equal(dayNumber(day), null);
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
});
test("schedules require two valid dates; same-day tasks are valid", () => {
  assert.equal(scheduleOf(task).complete, true);
  assert.equal(scheduleOf({ started_at: "2026-12-10", deadline: "2026-12-10" }).complete, true);
  for (const t of [{}, { deadline: "2026-12-10" }, { started_at: "2026-12-11", deadline: "2026-12-10" }]) assert.equal(scheduleOf(t).complete, false);
});
test("projection keeps shared references, incomplete plans, archived filter and independent work", () => {
  const before = structuredClone(project), groups = planningGroups(project);
  assert.equal(associations(project, "a").length, 2);
  assert.deepEqual(groups[0].tasks.map((t) => t.id), ["b", "a"]);
  assert.deepEqual(groups[1].tasks.map((t) => t.id), ["a"]);
  assert.equal(groups[0].tasks[1], groups[1].tasks[0]);
  assert.deepEqual(groups[2].tasks.map((t) => t.id), ["d"]);
  assert.equal(groups[0].hidden, 1);
  assert.equal(planningGroups(project, new Set(["b"]))[0].hidden, 2);
  assert.equal(planningGroups(project, null, true)[0].tasks.length, 3);
  assert.deepEqual(project, before);
});
test("planning sorts status then start date, keeping families adjacent and source untouched", () => {
  const tasks = [
    { id: "late", status: "in_progress", started_at: "2026-12-20" },
    { id: "child-late", parent_id: "parent", status: "in_progress", started_at: "2026-12-18", deadline: "2026-12-22" },
    { id: "unknown", status: "defining" },
    { id: "parent", status: "in_progress", started_at: "2026-12-25", deadline: "2026-12-26" },
    { id: "child-early", parent_id: "parent", status: "in_progress", started_at: "2026-12-10", deadline: "2026-12-12" },
    { id: "first", status: "backlog" },
    { id: "defined", status: "defining", started_at: "2026-12-12" },
  ];
  const p = { tasks }, before = structuredClone(p);
  assert.deepEqual(planningOrder(tasks, p).map((t) => t.id), ["first", "defined", "unknown", "parent", "child-early", "child-late", "late"]);
  assert.equal(taskSchedule(tasks[3], p).started_at, "2026-12-10");
  assert.equal(taskSchedule(tasks[3], p).deadline, "2026-12-22");
  assert.deepEqual(p, before);
  assert.deepEqual(planningOrder(tasks.filter((t) => t.id !== "parent"), p).map((t) => t.id), ["first", "defined", "unknown", "child-early", "child-late", "late"]);
});
test("parent envelopes include filtered or separately associated children without inventing missing dates", () => {
  const parent = { id: "parent", status: "in_progress" }, child = { id: "child", parent_id: "parent", deadline: "2026-12-20" };
  const p = { tasks: [parent, child] };
  assert.deepEqual(taskSchedule(parent, p), { ...parent, started_at: null, deadline: "2026-12-20" });
  assert.equal(taskSchedule(child, p), child);
  assert.equal(taskSchedule(parent, { tasks: [parent, { ...child, deadline: null }] }), parent);
});
test("independent schedule retains undated unassociated tasks after reference removal", () => {
  const p = { tasks: [{ id: "undated", status: "backlog" }], milestones: [] };
  assert.deepEqual(planningGroups(p).at(-1).tasks.map((task) => task.id), ["undated"]);
  assert.equal(scheduleOf(p.tasks[0]).placeholder, true);
});
test("late plans, parent overruns and overlapping parent associations are advisory", () => {
  assert.deepEqual(taskWarnings(task, project.milestones[0]), ["After milestone target"]);
  const p = { tasks: [{ id: "parent", started_at: "2026-12-11", deadline: "2026-12-12" }] };
  assert.ok(taskWarnings({ ...task, parent_id: "parent" }, { task_ids: ["parent", "a"] }, p).includes("Outside parent dates"));
  assert.ok(taskWarnings({ ...task, parent_id: "parent" }, { task_ids: ["parent", "a"] }, p).some((w) => w.includes("double-count")));
  const warnings = milestoneWarnings(project.milestones[0], project, "2026-12-16");
  assert.ok(warnings.some((w) => w.includes("not yet achieved")));
  assert.ok(warnings.some((w) => w.includes("incomplete dates")));
});
test("100 percent never implies milestone achievement", () => {
  const p = { tasks: [{ ...task, progress: 100 }] };
  const m = { status: "open", task_ids: ["a"], criteria: "Verified", target_date: "2026-12-20" };
  assert.ok(milestoneWarnings(m, p, "2026-12-13").some((w) => w.includes("confirm milestone")));
  assert.equal(m.status, "open");
});
test("bar move and edge resizing never alter source task or unrelated dates", () => {
  assert.deepEqual(gestureDates(task, "move", 2), { started_at: "2026-12-12", deadline: "2026-12-17" });
  assert.deepEqual(gestureDates(task, "start", 2), { started_at: "2026-12-12", deadline: "2026-12-15" });
  assert.deepEqual(gestureDates(task, "end", -5), { started_at: "2026-12-10", deadline: "2026-12-10" });
  assert.throws(() => gestureDates(task, "start", 6));
  assert.throws(() => gestureDates({ started_at: "2026-12-15", deadline: "2026-12-10" }, "move", 1));
  assert.equal(task.deadline, "2026-12-15");
});
test("reference addition/reordering is unique within a milestone, not exclusive across milestones", () => {
  const ids = ["a", "b", "c"];
  assert.deepEqual(addReference(ids, "d", "b"), ["a", "d", "b", "c"]);
  assert.deepEqual(addReference(ids, "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(addReference(ids, "a", "a"), ids);
  assert.deepEqual(addReference(["a"], "a"), ["a"]);
  assert.deepEqual(ids, ["a", "b", "c"]);
});
test("board and timeline share the original task dates and payload schema", () => {
  assert.equal(progressState(task, "2026-12-10").expected, 0);
  assert.equal(progressState({ started_at: "2026-12-10", deadline: "2026-12-20", progress: 50 }, "2026-12-15").expected, 50);
  assert.equal(progressState({ started_at: "2026-12-10" }, "2026-12-15").expected, null);
  assert.equal(taskPayload(task).started_at, task.started_at);
  assert.equal(taskPayload(task).deadline, task.deadline);
  assert.ok(!("planned_start" in taskPayload(task)) && !("planned_end" in taskPayload(task)));
});
test("missing dates use honest display-only placeholders at today or the known date", () => {
  const empty = { id: "empty" }, before = structuredClone(empty);
  const range = scheduleOf(empty, "2026-12-13");
  assert.equal(dayString(range.displayStart), "2026-12-13");
  assert.equal(range.displayStart, range.displayEnd); assert.equal(range.placeholder, true);
  assert.equal(dayString(scheduleOf({ deadline: "2026-12-20" }, "2026-12-13").displayStart), "2026-12-20");
  assert.equal(dayString(scheduleOf({ started_at: "2026-12-10" }, "2026-12-13").displayStart), "2026-12-10");
  assert.deepEqual(empty, before);
  assert.deepEqual(gestureDates(empty, "move", 1, "2026-12-13"), { started_at: "2026-12-14", deadline: "2026-12-14" });
  assert.deepEqual(empty, before);
});
