import test from "node:test";
import assert from "node:assert/strict";
import { projectDropIndex } from "../static/js/project-tabs.mjs";

test("project insertion slots exclude the dragged tab in both directions", () => {
  const ids = ["a", "b", "c", "d"];
  assert.equal(projectDropIndex(ids, "a", "c"), 1);
  assert.equal(projectDropIndex(ids, "a", "c", true), 2);
  assert.equal(projectDropIndex(ids, "d", "a"), 0);
  assert.equal(projectDropIndex(ids, "d", "a", true), 1);
  assert.equal(projectDropIndex(ids, "b", "a", true), 1);
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
});

test("self, missing projects and empty lists have no drop destination", () => {
  assert.equal(projectDropIndex(["a"], "a", "a"), null);
  assert.equal(projectDropIndex(["a", "b"], "missing", "a"), null);
  assert.equal(projectDropIndex(["a", "b"], "a", "missing"), null);
  assert.equal(projectDropIndex([], "a", "b"), null);
});
