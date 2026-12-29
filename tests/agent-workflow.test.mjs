import test from "node:test";
import assert from "node:assert/strict";
import { workflowDraft, workflowPayload, createAgentWorkflowSession } from "../static/js/agent-workflow.mjs";

const projection = {
  version: 1,
  policy: "Policy text",
  statuses: ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"],
  status_defaults: { backlog: "investigate", defining: "enrich", in_progress: "implement", blocked: "investigate", delivering: null, archived: null },
  phases: {
    investigate: { label: "Investigate", purpose: "Read only", prompt: "Investigate prompt" },
    enrich: { label: "Enrich", purpose: "Define", prompt: "Enrich prompt" },
    implement: { label: "Implement", purpose: "Deliver", prompt: "Implement prompt" },
  },
};

test("workflow draft derives editable prompts and status defaults without file paths", () => {
  const draft = workflowDraft(projection);
  assert.equal(draft.policy, "Policy text");
  assert.deepEqual(draft.status_defaults, projection.status_defaults);
  assert.equal(draft.phases.enrich.prompt, "Enrich prompt");
  assert.equal("prompt_file" in draft.phases.enrich, false);
  draft.policy = "Changed";
  assert.equal(projection.policy, "Policy text");
});

test("workflow payload returns only server-editable fields", () => {
  const payload = workflowPayload(workflowDraft(projection));
  assert.deepEqual(Object.keys(payload).sort(), ["phases", "policy", "status_defaults"]);
  assert.deepEqual(Object.keys(payload.phases.enrich).sort(), ["label", "prompt", "purpose"]);
  assert.equal(payload.policy, "Policy text");
});

test("workflow session tracks dirty edits and preserves the payload for retry", () => {
  const session = createAgentWorkflowSession(projection);
  assert.equal(session.dirty, false);
  const draft = session.draft;
  draft.phases.enrich.prompt += "\nAdd acceptance evidence.";
  draft.status_defaults.defining = "investigate";
  session.update(draft);
  assert.equal(session.dirty, true);
  const payload = session.payload();
  assert.match(payload.phases.enrich.prompt, /Add acceptance evidence/);
  assert.equal(payload.status_defaults.defining, "investigate");
  assert.equal(payload.status_defaults.delivering, null);
  payload.phases.enrich.prompt = "MUTATED_RESPONSE";
  assert.match(session.payload().phases.enrich.prompt, /Add acceptance evidence/);
  assert.equal(session.dirty, true);
});
