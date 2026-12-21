import test from "node:test";
import assert from "node:assert/strict";
import { discussionTasks, discussionGroups, stakeholderCardNotes } from "../static/js/collaboration.mjs";
import { visibleTaskIds, hasTaskFilters } from "../static/js/workflow.mjs";
import { taskPayload, createSaveSession } from "../static/js/task-detail.mjs";

const project = {
  stakeholders: [{ id: "alice", name: "Alice" }, { id: "bob", name: "Bob" }],
  scenes: [{ id: "weekly", name: "周会" }, { id: "review", name: "评审" }],
  tasks: [
    { id: "parent", title: "Parent", status: "in_progress" },
    { id: "child", title: "Child", parent_id: "parent", status: "in_progress", scene_ids: ["weekly", "review"], stakeholders: [{ stakeholder_id: "alice", role: "decision", reason: "Confirm scope" }, { stakeholder_id: "bob", role: "review", reason: "API risk" }] },
    { id: "archived", title: "Old", status: "archived", scene_ids: ["weekly"], stakeholders: [{ stakeholder_id: "alice", role: "informed" }] },
  ],
};

test("card communication shows only selected relationships in selection order without mutation", () => {
  const before = structuredClone(project);
  assert.deepEqual(stakeholderCardNotes(project.tasks[1], project.stakeholders, ["bob", "alice"]), [
    { id: "bob", name: "Bob", role: "Review", note: "API risk" },
    { id: "alice", name: "Alice", role: "Decision", note: "Confirm scope" },
  ]);
  assert.deepEqual(stakeholderCardNotes(project.tasks[1], project.stakeholders, "alice").map((item) => item.name), ["Alice"]);
  assert.deepEqual(stakeholderCardNotes(project.tasks[1], project.stakeholders), []);
  assert.deepEqual(stakeholderCardNotes(project.tasks[0], project.stakeholders, ["alice"]), []);
  assert.deepEqual(stakeholderCardNotes(project.tasks[1], project.stakeholders, ["unassigned", "missing"]), []);
  assert.deepEqual(project, before);
});

test("card communication keeps complete multiline notes and honest missing-value labels", () => {
  const note = "First line\n" + "Long communication note. ".repeat(100);
  assert.equal(stakeholderCardNotes({ stakeholders: [{ stakeholder_id: "alice", reason: ` ${note} ` }] }, project.stakeholders, ["alice"])[0].note, note.trim());
  assert.deepEqual(stakeholderCardNotes({ stakeholders: [{ stakeholder_id: "old", role: "unknown", reason: "  " }] }, [], ["old"]), [
    { id: "old", name: "Unknown stakeholder", role: "Unspecified", note: "No communication note" },
  ]);
});

test("meeting filters preserve parent context in Board/Gantt but never invent meeting membership", () => {
  assert.deepEqual([...visibleTaskIds(project.tasks, { scene: "weekly" })], ["child", "parent", "archived"]);
  assert.deepEqual(discussionTasks(project, { scene: "weekly" }).map((t) => t.id), ["child"]);
  assert.deepEqual(discussionTasks(project, { scene: "weekly" }, true).map((t) => t.id), ["child", "archived"]);
  assert.equal(hasTaskFilters({ scene: "weekly" }), true);
});

test("person and role must match the same relationship", () => {
  assert.equal(discussionTasks(project, { stakeholder: "alice", role: "review" }).length, 0);
  assert.equal(discussionTasks(project, { stakeholder: "bob", role: "review", scene: "weekly", query: "API risk" }).length, 1);
});

test("multi-select filters use OR within tags, AND across people/roles/meetings", () => {
  assert.deepEqual(discussionTasks(project, { scene: ["weekly", "review"], stakeholder: ["alice", "bob"], role: ["decision", "review"] }).map((t) => t.id), ["child"]);
  assert.equal(discussionTasks(project, { stakeholder: ["alice"], role: ["review"], scene: ["weekly"] }).length, 0);
  assert.equal(discussionGroups(project, "scenes", { scene: ["weekly", "review"] }).length, 2);
  assert.equal(hasTaskFilters({ scene: [] }), false);
});

test("groups use references, support unassigned and selected zero-result entries without mutation", () => {
  const before = structuredClone(project);
  const groups = discussionGroups(project, "scenes", { scene: "weekly" });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].tasks[0], project.tasks[1]);
  assert.deepEqual(discussionTasks(project, { scene: "unassigned" }).map((t) => t.id), ["parent"]);
  assert.deepEqual(discussionTasks(project, { stakeholder: "unassigned" }).map((t) => t.id), ["parent"]);
  assert.equal(discussionGroups(project, "stakeholders", { stakeholder: "alice", role: "review" })[0].tasks.length, 0);
  assert.deepEqual(project, before);
});

test("role filter does not show a stakeholder whose link has a different role", () => {
  const groups = discussionGroups(project, "stakeholders", { role: "review" });
  assert.equal(groups.find((g) => g.id === "alice").tasks.length, 0);
  assert.equal(groups.find((g) => g.id === "bob").tasks.length, 1);
});

test("task payload carries independent collaboration drafts, legacy defaults and no workflow status", () => {
  const payload = taskPayload(project.tasks[1]);
  payload.stakeholders[0].reason = "Changed"; payload.scene_ids.pop();
  assert.equal(project.tasks[1].stakeholders[0].reason, "Confirm scope");
  assert.equal(project.tasks[1].scene_ids.length, 2);
  assert.deepEqual(taskPayload(project.tasks[0]).stakeholders, []);
  assert.deepEqual(taskPayload(project.tasks[0]).scene_ids, []);
  assert.equal("status" in payload, false);
});

test("failed collaboration save preserves the draft and retry records the original snapshot", async () => {
  let fail = true, saved;
  const initial = taskPayload(project.tasks[0]);
  const session = createSaveSession({ initial, persist: async (payload) => { if (fail) throw Error("offline"); saved = payload; } });
  session.update({ ...initial, stakeholders: project.tasks[1].stakeholders, scene_ids: ["weekly"] }, { autosave: false });
  await assert.rejects(session.save());
  assert.equal(session.dirty, true); assert.deepEqual(session.draft.scene_ids, ["weekly"]);
  fail = false; await session.save({ recordLog: true });
  assert.deepEqual(saved.log_origin.scene_ids, []);
  assert.equal(saved.stakeholders.length, 2);
  session.dispose();
});
