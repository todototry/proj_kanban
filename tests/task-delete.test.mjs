import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../static/js/app.mjs", import.meta.url), "utf8");
const deleteFunction = source.slice(source.indexOf("function openDeleteTask("), source.indexOf("function openDeleteProject("));

function confirmation(current, id) {
  const nodes = { "confirm-title": {}, "confirm-note": {} }, dialogs = [], errors = [];
  const context = {
    store: { task: (taskId) => current.tasks.find((task) => task.id === taskId) },
    project: () => current,
    $: (name) => nodes[name],
    showError: (name) => errors.push(name),
    openDialog: (name) => dialogs.push(name),
    encodeURIComponent,
    deleteAction: null,
  };
  runInNewContext(`${deleteFunction}\nopenDeleteTask(${JSON.stringify(id)});`, context);
  return { nodes, dialogs, errors, action: context.deleteAction };
}

test("subtask deletion opens confirmation without affecting its parent or siblings", () => {
  const current = { tasks: [
    { id: "parent", title: "Parent" },
    { id: "child", title: "create sub task test", parent_id: "parent" },
    { id: "sibling", title: "Sibling", parent_id: "parent" },
    { id: "dependent", title: "Dependent task", predecessor_ids: ["child", "sibling"] },
  ], milestones: [
    { title: "Child milestone", task_ids: ["child"] },
    { title: "Parent milestone", task_ids: ["parent", "sibling"] },
  ] };
  const before = structuredClone(current);
  const result = confirmation(current, "child");
  assert.equal(result.action.path, "/api/tasks/child");
  assert.deepEqual(result.dialogs, ["confirm-dialog"]);
  assert.deepEqual(result.errors, ["confirm-error"]);
  assert.match(result.nodes["confirm-note"].textContent, /create sub task test.*will be deleted/);
  assert.match(result.nodes["confirm-note"].textContent, /Child milestone/);
  assert.match(result.nodes["confirm-note"].textContent, /Dependency links.*Dependent task/);
  assert.match(result.nodes["confirm-note"].textContent, /does not pull their dates earlier/);
  assert.doesNotMatch(result.nodes["confirm-note"].textContent, /Parent milestone|and its/);
  assert.deepEqual(current, before);
});

test("parent deletion warns about children and all affected milestones", () => {
  const result = confirmation({ tasks: [
    { id: "parent", title: "Parent" },
    { id: "child", title: "Child", parent_id: "parent", predecessor_ids: ["other"] },
    { id: "dependent", title: "Dependent task", predecessor_ids: ["child", "parent"] },
  ], milestones: [
    { title: "Parent milestone", task_ids: ["parent"] },
    { title: "Child milestone", task_ids: ["child"] },
    { title: "Unrelated milestone", task_ids: ["other"] },
    { title: "Empty milestone" },
  ] }, "parent");
  assert.match(result.nodes["confirm-note"].textContent, /and its 1 subtask/);
  assert.match(result.nodes["confirm-note"].textContent, /Parent milestone · Child milestone/);
  assert.match(result.nodes["confirm-note"].textContent, /removed from: Dependent task\./);
  assert.doesNotMatch(result.nodes["confirm-note"].textContent, /removed from: Child\./);
  assert.doesNotMatch(result.nodes["confirm-note"].textContent, /Unrelated milestone|Empty milestone/);
});

test("deletion supports projects without milestones and ignores missing tasks", () => {
  const current = { tasks: [{ id: "task / 1", title: "Task" }] };
  const result = confirmation(current, "task / 1");
  assert.equal(result.action.path, "/api/tasks/task%20%2F%201");
  assert.deepEqual(result.dialogs, ["confirm-dialog"]);
  assert.doesNotMatch(result.nodes["confirm-note"].textContent, /References will be removed/);
  assert.doesNotMatch(result.nodes["confirm-note"].textContent, /Dependency links/);
  const missing = confirmation(current, "missing");
  assert.equal(missing.action, null);
  assert.deepEqual(missing.dialogs, []);
});
