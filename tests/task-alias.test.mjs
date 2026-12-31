import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAlias, taskPayload, aliasesToAvoid } from "../static/js/task-detail.mjs";

test("alias normalization keeps the task/ prefix and lowercase slug", () => {
  assert.equal(normalizeAlias(""), "");
  assert.equal(normalizeAlias("  "), "");
  assert.equal(normalizeAlias("CPS Export"), "task/cps-export");
  assert.equal(normalizeAlias("task/CPS-Export-Review"), "task/cps-export-review");
  assert.equal(normalizeAlias("task/already-ok"), "task/already-ok");
});

test("task payload carries the saved alias or an empty string", () => {
  const base = { title: "Task", status: "defining" };
  assert.equal(taskPayload(base).alias, "");
  assert.equal(taskPayload({ ...base, alias: "task/cps-export" }).alias, "task/cps-export");
});

test("alias generation avoids aliases owned by other families", () => {
  const projects = [
    { id: "p1", tasks: [
      { id: "root", parent_id: null, alias: "task/shared" },
      { id: "child", parent_id: "root", alias: "task/shared" },
      { id: "other", parent_id: null, alias: "task/other" },
    ] },
    { id: "p2", tasks: [{ id: "foreign", parent_id: null, alias: "task/foreign" }] },
  ];
  assert.deepEqual(aliasesToAvoid(projects, "p1", projects[0].tasks[0]), ["task/foreign", "task/other"]);
  assert.deepEqual(aliasesToAvoid(projects, "p1", projects[0].tasks[1]), ["task/foreign", "task/other"]);
});
