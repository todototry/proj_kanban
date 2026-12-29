import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSubtaskPlanRequest, contextSnapshotKey, normalizeSubtaskPlanResponse,
  SUBTASK_DEFINITION_FIELDS, SUBTASK_CHECK_KEYS,
} from "../static/js/subtask-plan.mjs";

test("subtask plan request carries whole task context and existing children", () => {
  const payload = buildSubtaskPlanRequest({
    requestId: "req-1",
    taskId: "task-1",
    taskContext: {
      status: "defining", title: "Add export", description: "Notes",
      attention_action: "align", attention_note: "Check owner",
      checks: { class: "decided", pain: "Slow reports", value: "Faster review", scope: "CSV only", deliverable: "A file", criteria: "Opens", who: "Owner" },
    },
    projectTitle: "Board",
    related: [{ title: "Existing child", status: "in_progress", relation: "child" }],
  });
  assert.equal(payload.schema_version, 1);
  assert.equal(payload.request_id, "req-1");
  assert.equal(payload.task_id, "task-1");
  assert.equal(payload.task.status, "defining");
  assert.equal(payload.task.title, "Add export");
  assert.equal(payload.task.checks.scope, "CSV only");
  assert.deepEqual(payload.context, {
    project_title: "Board",
    related: [{ title: "Existing child", status: "in_progress", relation: "child" }],
  });
  assert.deepEqual(Object.keys(payload).sort(), ["context", "request_id", "schema_version", "task", "task_id"]);
  assert.deepEqual(SUBTASK_DEFINITION_FIELDS, [
    "title", "description", "checks.pain", "checks.value", "checks.scope",
    "checks.deliverable", "checks.criteria", "checks.who",
  ]);
  assert.deepEqual(SUBTASK_CHECK_KEYS, ["pain", "value", "scope", "deliverable", "criteria", "approach"]);
});

test("normalize ready plan keeps only allowed subtask fields and drops malformed rows", () => {
  const response = {
    schema_version: 1, request_id: "req-2", task_id: "task-2",
    prompt_version: "subtask-plan-v1", prompt_revision: "rev",
    status: "ready", summary: "Two steps.", gaps: [{ field: "checks.scope", note: "ignored" }],
    questions: ["Who reviews?", 7],
    warnings: ["One child omitted."],
    subtasks: [
      {
        title: "  Build exporter  ", description: "Add rows",
        rationale: "Advances deliverable.",
        checks: { deliverable: "CSV file", "checks.criteria": "Rows match", unknown: "drop", pain: "", approach: 5 },
      },
      { title: "", checks: { scope: "Drop empty title" } },
      { title: "Validate file", checks: "not an object" },
    ],
  };
  const normalized = normalizeSubtaskPlanResponse(response, { requestId: "req-2", taskId: "task-2" });
  assert.equal(normalized.status, "ready");
  assert.deepEqual(normalized.gaps, []);
  assert.equal(normalized.summary, "Two steps.");
  assert.deepEqual(normalized.questions, ["Who reviews?"]);
  assert.deepEqual(normalized.warnings, ["One child omitted."]);
  assert.deepEqual(normalized.subtasks, [
    {
      title: "Build exporter", description: "Add rows", rationale: "Advances deliverable.",
      checks: { deliverable: "CSV file", criteria: "Rows match" },
    },
    { title: "Validate file", description: "", rationale: "", checks: {} },
  ]);
});

test("normalize needs_definition keeps gaps and discards subtasks, and validates the envelope", () => {
  const normalized = normalizeSubtaskPlanResponse({
    schema_version: 1, request_id: "req-3", task_id: "task-3", status: "needs_definition",
    summary: "Missing scope.", gaps: [
      { field: "checks.scope", note: "Name exclusions." },
      { field: "not.a.field", note: "drop" },
    ],
    questions: ["What is out of scope?"],
    subtasks: [{ title: "Dropped" }],
  }, { requestId: "req-3", taskId: "task-3" });
  assert.equal(normalized.status, "needs_definition");
  assert.deepEqual(normalized.gaps, [{ field: "checks.scope", note: "Name exclusions.", question: "", draft: "" }]);
  assert.deepEqual(normalized.subtasks, []);
  assert.throws(() => normalizeSubtaskPlanResponse({ request_id: "other", task_id: "task-3", status: "ready" }, { requestId: "req-3", taskId: "task-3" }), /did not match/);
  assert.throws(() => normalizeSubtaskPlanResponse({ request_id: "req-3", task_id: "other", status: "ready" }, { requestId: "req-3", taskId: "task-3" }), /did not match/);
  assert.throws(() => normalizeSubtaskPlanResponse({ request_id: "req-3", task_id: "task-3", status: "maybe" }, { requestId: "req-3", taskId: "task-3" }), /unexpected subtask plan/);
});

test("normalize enforces hard information budgets and keeps gap question/draft", () => {
  const fields = SUBTASK_DEFINITION_FIELDS;
  const gaps = fields.map((field) => ({
    field,
    note: "N".repeat(400),
    question: "Q".repeat(300),
    draft: "D".repeat(500),
  }));
  const normalized = normalizeSubtaskPlanResponse({
    schema_version: 1, request_id: "req-4", task_id: "task-4", status: "needs_definition",
    summary: "S".repeat(400),
    gaps: [...gaps, { field: fields[0], note: "duplicate dropped" }],
    questions: Array.from({ length: 9 }, (_, index) => `Question ${index}`),
    warnings: [],
  }, { requestId: "req-4", taskId: "task-4" });
  assert.equal(normalized.summary.length, 160);
  const sentence = normalizeSubtaskPlanResponse({
    schema_version: 1, request_id: "req-s", task_id: "task-s", status: "needs_definition",
    summary: "First sentence. Second sentence.", gaps: [{ field: "checks.scope", note: "N" }], questions: [], warnings: [],
  }, { requestId: "req-s", taskId: "task-s" });
  assert.equal(sentence.summary, "First sentence.");
  assert.equal(normalized.gaps.length, 8);
  assert.equal(normalized.questions.length, 3);
  assert.ok(normalized.gaps.every((gap) => gap.note.length <= 240 && gap.question.length <= 160));
  assert.equal(normalized.gaps[0].draft.length, 200);
  assert.equal(normalized.gaps[1].draft.length, 240);

  const ready = normalizeSubtaskPlanResponse({
    schema_version: 1, request_id: "req-5", task_id: "task-5", status: "ready",
    summary: "Steps.",
    subtasks: Array.from({ length: 9 }, (_, index) => ({ title: `Step ${index + 1}`, description: "D", rationale: "R".repeat(400), checks: {} })),
    warnings: [],
  }, { requestId: "req-5", taskId: "task-5" });
  assert.equal(ready.subtasks.length, 6);
  assert.equal(ready.subtasks[0].rationale.length, 240);
});

test("context snapshot key changes when definition or status changes and ignores check order", () => {
  const context = {
    status: "defining", title: "Add export", description: "Notes",
    attention_action: "none", attention_note: "",
    checks: { pain: "P", value: "V", scope: "S" },
  };
  const same = { ...context, checks: { scope: "S", pain: "P", value: "V" } };
  const changed = { ...context, checks: { ...context.checks, scope: "Changed" } };
  assert.equal(contextSnapshotKey(context), contextSnapshotKey(same));
  assert.notEqual(contextSnapshotKey(context), contextSnapshotKey(changed));
  assert.notEqual(contextSnapshotKey(context), contextSnapshotKey({ ...context, status: "in_progress" }));
});
