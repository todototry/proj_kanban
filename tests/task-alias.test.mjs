import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAlias, taskPayload } from "../static/js/task-detail.mjs";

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
