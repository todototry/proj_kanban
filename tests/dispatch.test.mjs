import test from "node:test";
import assert from "node:assert/strict";
import { runBadge, dispatchApprovalReady } from "../static/js/dispatch.mjs";

test("approval requires the exact latest full draft, a plan and completed composition", () => {
  const draft = { investigation_brief: "问题", additional_instructions: "证据", prompt_body: "手动正文", read_sources: [], round_goal: "" };
  const frozen = JSON.stringify(draft);
  assert.equal(dispatchApprovalReady({ id: "plan" }, frozen, draft), true);
  assert.equal(dispatchApprovalReady(null, frozen, draft), false);
  assert.equal(dispatchApprovalReady({ id: "plan" }, frozen, draft, true), false);
  for (const key of Object.keys(draft)) assert.equal(dispatchApprovalReady({ id: "old" }, frozen, { ...draft, [key]: "changed" }), false);
});

test("agent run labels distinguish working, finished, pending and unknown runs", () => {
  assert.deepEqual(runBadge({ state: "reserved" }), { label: "Launching…", tone: "pending" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "working" }), { label: "Agent working", tone: "active" });
  assert.deepEqual(runBadge({ state: "launched", live_state: "done" }), { label: "Agent done", tone: "done" });
  assert.deepEqual(runBadge({ state: "unknown" }), { label: "Needs check", tone: "warn" });
  assert.deepEqual(runBadge({ state: "launched" }), { label: "Agent launched", tone: "active" });
  assert.equal(runBadge(null), null);
});
