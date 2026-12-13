import test from "node:test";
import assert from "node:assert/strict";
import { dependencyError, dependencyRoute } from "../static/js/dependencies.mjs";

test("dependency targets reject self, foreign, parent/child and indirect cycles", () => {
  const project = { tasks: [{ id: "a" }, { id: "b", predecessor_ids: ["a"] }, { id: "c", parent_id: "b" }] };
  assert.equal(dependencyError(project, "b", "a"), "");
  for (const [successor, predecessor] of [["a", "a"], ["a", "x"], ["b", "c"], ["c", "b"], ["a", "b"]]) assert.ok(dependencyError(project, successor, predecessor));
  project.tasks.push({ id: "d", predecessor_ids: ["b"] });
  assert.ok(dependencyError(project, "b", "d"));
});

test("rounded fan-in routes have distinct entrance heights and clear vertical corridors", () => {
  const a = { left: 100, right: 180, top: 20, bottom: 45 }, b = { left: 220, right: 280, top: 150, bottom: 175 };
  const obstacle = { left: 140, right: 240, top: 70, bottom: 95 };
  const first = dependencyRoute(a, b, [a, b, obstacle], 0, 2), second = dependencyRoute(a, b, [a, b, obstacle], 1, 2);
  assert.notEqual(first, second);
  assert.match(first, /^M 180 32.5/);
  assert.match(first, /L 212 157.5$/);
  assert.match(second, /L 212 167.5$/);
  assert.ok(first.includes(" Q "));
  assert.ok(!first.includes("NaN"));
});
