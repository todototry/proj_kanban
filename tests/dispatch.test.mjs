import test from "node:test";
import assert from "node:assert/strict";
import { runBadge } from "../static/js/dispatch.mjs";

test("agent run labels distinguish working, finished, pending and unknown runs", () => {
  assert.deepEqual(runBadge({ state: "reserved" }), { label: "Launching…", tone: "pending" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "working" }), { label: "Agent working", tone: "active" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "done" }), { label: "Agent done", tone: "done" });
  assert.deepEqual(runBadge({ state: "unknown" }), { label: "Needs check", tone: "warn" });
  assert.deepEqual(runBadge({ state: "launched" }), { label: "Agent launched", tone: "active" });
  assert.equal(runBadge(null), null);
});
