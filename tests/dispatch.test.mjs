import test from "node:test";
import assert from "node:assert/strict";
import { runBadge, dispatchApprovalReady } from "../static/js/dispatch.mjs";

test("approval requires the exact latest full draft, a plan and completed composition", () => {
  const draft = { repo: "repo", name: "task-name", agent: "pi", model: null, effort: null, template_id: "scope", prompt: "完整 Prompt" };
  const frozen = JSON.stringify(draft);
  assert.equal(dispatchApprovalReady({ id: "plan" }, frozen, draft), true);
  assert.equal(dispatchApprovalReady(null, frozen, draft), false);
  assert.equal(dispatchApprovalReady({ id: "plan" }, frozen, draft, true), false);
  for (const key of Object.keys(draft)) assert.equal(dispatchApprovalReady({ id: "old" }, frozen, { ...draft, [key]: "changed" }), false);
});

test("agent run labels distinguish working, finished, pending and unknown runs", () => {
  assert.deepEqual(runBadge({ state: "reserved" }), { label: "Launching…", tone: "pending" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "working" }), { label: "Agent working", tone: "active" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "done" }), { label: "Completed", tone: "done" });
  assert.deepEqual(runBadge({ state: "unknown" }), { label: "Needs check", tone: "warn" });
  assert.deepEqual(runBadge({ state: "launched" }), { label: "Agent launched", tone: "active" });
  assert.equal(runBadge(null), null);
});
