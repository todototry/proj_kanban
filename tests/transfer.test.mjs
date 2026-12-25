import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../static/js/app.mjs", import.meta.url), "utf8");
const transferCode = source.slice(source.indexOf("function openTransfer("), source.indexOf("function openOrganize("));
const menuCode = source.slice(source.indexOf("function openTaskMenu("), source.indexOf("function openTransfer("));

function harness(projects, id) {
  const nodes = {
    "transfer-form": { reset() {}, elements: { project_id: { value: "", replaceChildren(...options) { this.options = options; }, focus() {} } }, addEventListener(type, handler) { this.submit = handler; } },
    "transfer-note": {},
  };
  const dialogs = [], errors = [], mutations = [], focused = [], revealed = [];
  const context = {
    store: { state: { projects }, task: (id) => projects.flatMap((item) => item.tasks).find((item) => item.id === id), mutate: async (...args) => mutations.push(args) },
    $: (id) => nodes[id], el: (tag, attrs, children) => ({ tag, ...attrs, children }),
    openDialog: (id) => dialogs.push(id), showError: (id) => errors.push(id), transferAction: null,
    submitDialog: (form, error, action, success) => context.pending = Promise.resolve().then(action).then(success),
    currentId: "source", clearFilters() {}, reveal: (status) => revealed.push(status), focusCard: (id) => focused.push(id), encodeURIComponent,
  };
  runInNewContext(transferCode, context);
  context.openTransfer(id);
  return { nodes, dialogs, errors, mutations, focused, revealed, context };
}

test("transfer preview excludes current project, warns about local links and does not mutate", () => {
  const projects = [{ id: "source", tasks: [
    { id: "parent", title: "Parent", status: "blocked" },
    { id: "child", parent_id: "parent", predecessor_ids: ["other"] },
    { id: "other", predecessor_ids: ["child"] },
  ], milestones: [{ title: "Outcome", task_ids: ["child"] }] }, { id: "target", name: "Target", tasks: [] }];
  const before = structuredClone(projects);
  const result = harness(projects, "parent");
  assert.deepEqual(result.dialogs, ["transfer-dialog"]);
  assert.deepEqual(result.nodes["transfer-form"].elements.project_id.options.map((item) => item.value), ["", "target"]);
  assert.match(result.nodes["transfer-note"].textContent, /1 subtask.*own states/);
  assert.match(result.nodes["transfer-note"].textContent, /Outcome.*Dependency links/);
  assert.deepEqual(projects, before);
  assert.equal(result.mutations.length, 0);
});

test("single subtask warns about detachment and no destination explains creating a project", () => {
  const result = harness([{ id: "source", tasks: [{ id: "child", title: "Child", status: "archived", parent_id: "parent" }] }], "child");
  assert.match(result.nodes["transfer-note"].textContent, /top-level task.*parent and siblings stay/);
  assert.match(result.nodes["transfer-note"].textContent, /Create another project first/);
});

test("confirmation uses serialized mutation with stale-source protection and opens destination", async () => {
  const result = harness([{ id: "source", tasks: [{ id: "task / 1", title: "Task", status: "archived" }] }, { id: "target", tasks: [] }], "task / 1");
  const form = result.nodes["transfer-form"];
  form.elements.project_id.value = "target";
  await form.submit({ preventDefault() {}, currentTarget: form });
  await result.context.pending;
  assert.equal(result.mutations[0][0], "/api/tasks/task%20%2F%201/transfer");
  assert.deepEqual(JSON.parse(JSON.stringify(result.mutations[0][1])), { method: "POST", body: { project_id: "target", expected_project_id: "source" } });
  assert.equal(result.context.currentId, "target");
  assert.deepEqual(result.revealed, ["archived"]);
  assert.deepEqual(result.focused, ["task / 1"]);
});

test("card action menu offers project transfer even for archived tasks", () => {
  for (const status of ["blocked", "archived"]) {
    let items, transferred;
    const task = { id: "task", status };
    const context = {
      store: { task: () => task }, project: () => ({ tasks: [task] }), todayTaskIds: () => new Set(),
      transitionTargets: () => [], canAddSubtask: () => false, notify() {}, detail: { open() {} },
      showTaskHistory() {}, openDeleteTask() {}, openTransfer: (id) => transferred = id,
      menu: { open: (anchor, next) => items = next },
    };
    runInNewContext(`${menuCode}\nopenTaskMenu('task', {});`, context);
    items.find((item) => item.label === "Move to another project…").run();
    assert.equal(transferred, "task");
  }
});
