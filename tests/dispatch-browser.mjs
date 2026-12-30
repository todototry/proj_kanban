import { createDispatch } from "../static/js/dispatch.mjs";
import { createAgentTemplates, renderLaunchPrompt } from "../static/js/agent-templates.mjs";
import { historyRows, historyTable } from "../static/js/history.mjs";

// Runs only on tests/browser_server.py; all dispatch and mutation requests are fake.
const $ = (id) => document.getElementById(id);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const until = async (predicate, timeout = 4000) => {
  const start = Date.now();
  while (!predicate()) { if (Date.now() - start > timeout) throw new Error("Timed out waiting for test state"); await new Promise((resolve) => setTimeout(resolve, 20)); }
};
const input = (node, value, type = "input") => { node.value = value; node.dispatchEvent(new Event(type, { bubbles: true })); };
const state = { projects: [{ id: "p", tasks: [{ id: "t", title: "Test investigation", status: "in_progress", priority: 1, checks: {}, description: "Before" }], plate: { entries: [{ task_id: "t", active: true }] } }], settings: {} };
const pending = [], approvals = [], mutations = [], taskHistoryOpens = [], templateRequests = [], requests = [];
let fakeRuns = [];
let planNumber = 0, rejectMutation = false, detail, detailsById = {}, templates, templateFooter = "约束：只在分配的 worktree 内工作；不要 push、merge 或 deploy；不要修改看板数据或任务状态；如实报告已验证项与未验证项。";
const historyEvents = [
  { event_type: "field_changed", time_text: "2026-12-28T10:15:00Z", occurred_at: "2026-12-28T10:15:00Z", entity_id: "t",
    payload: { field: "scope", before: "", after: "Only parser" },
    metadata: { agent_run_id: "run-old", agent_template_id: "define-task", agent_template_label: "Define task", human_action: "adopt_result", evidence: ["a.py:1"] } },
  { event_type: "artifact_adopted", time_text: "2026-12-28T10:15:05Z", occurred_at: "2026-12-28T10:15:05Z", entity_id: "t",
    payload: { id: "artifact_run-old_0", kind: "note", subtype: "decision", label: "Work agreement", location: "data.json · task fields", summary: "Aligned", metrics: [], run_id: "run-old", template_id: "define-task" },
    metadata: { agent_run_id: "run-old", agent_template_id: "define-task", agent_template_label: "Define task", human_action: "adopt_artifact" } },
];
const templatesProjection = () => ({
  version: 2, templates: structuredClone(templates), footer: templateFooter, prompt_footer: templateFooter,
  result_schema: "kanban.result.v2", config_file: "config/agent-prompts.json", artifact_kinds: ["commit", "file", "test_result", "benchmark", "note", "report", "other"],
  fields: ["description", "attention_note", "scope", "deliverable", "criteria", "risk", "next", "approach", "find", "ship", "wait", "when", "verify", "fit"],
});
const pendingDetail = () => ({
  id: "run-test", task_id: "t", task_title: "Test investigation", state: "launched", agent: "fake", agent_model: "model-x",
  template_id: "start-development", template_label: "Start development", template_stage: "in_progress", template_objective: "完成已约定的实现并验证结果",
  target_fields: ["approach", "description"], expected_artifacts: ["commit", "benchmark"],
  created_at: "2026-04-14T10:12:00Z", updated_at: "2026-04-14T10:18:00Z",
  worktree_path: "/repo/.worktrees/task/test-t", branch: "task/test-t", base_commit: "a".repeat(40), agent_handle: "session-1",
  prompt_outcome: "journaled", prompt: "Full prompt text", live: { available: true, state: "done", entries: [{ kind: "message", role: "assistant", text: "Final report" }] },
  final_message: "Final report", final_state: "done", result_collected_at: "now", decision: null, decision_status: "pending", adopted_fields: [],
  structured_result: {
    schema: "kanban.result.v2", summary: "Root cause found",
    field_proposals: [
      { field: "approach", content: "After approach", reason: "Because", evidence: ["a.mjs:12"], before: "" },
      { field: "description", content: "After description", reason: "Record", evidence: ["tests.mjs"], before: "Before" },
      { field: "risk", content: "Extra risk", reason: "Extra finding", evidence: [], before: "Old risk" },
    ],
    artifacts: [
      { index: 0, kind: "commit", subtype: "fix", label: "Fix commit", location: "abc123", summary: "Fix retry", metrics: [], tags: [], attrs: {}, raw_kind: null },
      { index: 1, kind: "benchmark", subtype: "failure_rate", label: "Bench", location: "bench.json", summary: "Failure rate 0", metrics: [{ name: "failure_rate", value: 0, unit: "ratio" }], tags: [], attrs: {}, raw_kind: null },
      { index: 2, kind: "report", subtype: "review", label: "Extra report", location: "notes.md", summary: "Extra notes", metrics: [], tags: [], attrs: {}, raw_kind: null },
    ],
    evidence: ["a.mjs:12"], open_questions: ["Need cleanup?"],
  },
  result_issue: null, result_hash: "hash-1", result_parsed: true, result_adoptable: true, legacy: false,
  changes: { files: [{ status: "M", path: "a.mjs", additions: 3, deletions: 1 }], commits: [{ short: "abc1234", subject: "Fix retry" }] },
  changed_files: [{ status: "M", path: "a.mjs", additions: 3, deletions: 1 }], commits: [{ short: "abc1234", subject: "Fix retry" }],
});
const adoptedDetail = () => ({
  ...pendingDetail(), id: "run-old", task_title: "Test investigation", template_id: "define-task", template_label: "Define task",
  template_stage: "defining", target_fields: ["scope", "description"], expected_artifacts: ["note"],
  decision_status: "adopted", adopted_fields: ["scope", "description"], result_adoptable: false,
  decision: {
    status: "adopted", schema: "kanban.result.v2", result_hash: "hash-old", at: "2026-12-28T10:15:00Z",
    fields: { scope: { status: "adopted" }, description: { status: "adopted" } },
    artifacts: { "0": { status: "adopted", artifact_id: "artifact_run-old_0" } },
  },
  structured_result: {
    schema: "kanban.result.v2", summary: "Defined the work agreement",
    field_proposals: [
      { field: "scope", content: "Only parser", reason: "Narrow scope", evidence: ["a.py:1"], before: "" },
      { field: "description", content: "Work agreement summary", reason: "Record", evidence: [], before: "" },
    ],
    artifacts: [{ index: 0, kind: "note", subtype: "decision", label: "Work agreement", location: "data.json · task fields", summary: "Aligned", metrics: [], tags: [], attrs: {}, raw_kind: null }],
    evidence: [], open_questions: [],
  },
  live: { available: true, state: "done", entries: [{ kind: "message", role: "assistant", text: "Final report" }] },
});
const runningDetail = () => ({
  ...pendingDetail(), id: "run-running", state: "launched", active: true, result_parsed: false, result_adoptable: false,
  structured_result: null, decision: null, decision_status: "pending",
  live: { available: true, state: "working", entries: [{ kind: "message", role: "assistant", text: "Working" }] },
  final_state: "working", final_message: "", result_issue: "Only an ended (done) run's final result can be adopted.",
});

const makePlan = (body) => {
  const template = templates.find((item) => item.id === body.template_id);
  const footer = body.footer ?? templateFooter;
  const prompt = body.prompt;
  return {
    id: `plan-${++planNumber}`, template_id: body.template_id, template_label: template?.label || null,
    template_stage: template?.stage || null, template_objective: template?.objective || null,
    target_fields: template?.target_fields || [], expected_artifacts: template?.expected_artifacts || [],
    prompt_body: body.prompt, prompt_footer: footer, prompt, prompt_hash: `prompt-${planNumber}`, input_hash: `input-${planNumber}`,
    target: { path: "/repo" }, worktree_path: "/repo/.worktrees/task/test-t", branch: "task/test-t",
    base_ref: "refs/heads/main", base_commit: "a".repeat(40), agent: { id: "fake", model: body.model, effort: body.effort },
    context: { task: { title: "Test investigation", status: "in_progress" } },
  };
};

const request = async (path, options = {}) => {
  requests.push({ path, method: options.method || "GET" });
  if (path === "/api/agent-templates" && (!options.method || options.method === "GET")) return templatesProjection();
  if (path === "/api/agent-templates" && options.method === "PUT") {
    templateRequests.push(structuredClone(options.body));
    templates = structuredClone(options.body.templates);
    if (options.body.footer != null) templateFooter = options.body.footer;
    return templatesProjection();
  }
  if (path.endsWith("/options")) return {
    in_today: true, task_hints: ["Task information is incomplete. This is only a note, not a gate."],
    templates, task_status: "in_progress", template_recommendation: "start-development",
    recent_artifacts: [{ kind: "note", subtype: "decision", label: "Work agreement", location: "data.json" }],
    task_snapshot: "## Task\nTitle: Test investigation\nTask description: Before\n",
    prompt_footer: templateFooter,
    result_schema: "kanban.result.v2", targets: [{ key: "repo", name: "Test" }], selected_target: "repo",
    agents: [{ id: "fake", default: true }], default_agent: "fake", preferences: {}, suggested_name: "test-investigation",
  };
  if (path.endsWith("/prepare")) return new Promise((resolve) => pending.push({ body: structuredClone(options.body), resolve }));
  if (path.endsWith("/approve")) { approvals.push({ path, body: options.body }); return { run: { id: "run-test" } }; }
  if (path.includes("/runs?")) return { runs: fakeRuns };
  if (path.includes("/runs/") && path.endsWith("/dismiss")) {
    detail = { ...detail, decision: { status: "dismissed", schema: "kanban.result.v2", result_hash: detail.result_hash, at: "now",
      fields: Object.fromEntries((detail.structured_result?.field_proposals || []).map((p) => [p.field, { status: "dismissed" }])),
      artifacts: Object.fromEntries((detail.structured_result?.artifacts || []).map((_, i) => [String(i), { status: "dismissed" }])) },
      decision_status: "dismissed", adopted_fields: [], result_adoptable: false };
    return { run: detail };
  }
  if (path.includes("/runs/") && path.endsWith("/activate")) return { activated: true };
  if (path.includes("/runs/")) {
    const runId = decodeURIComponent(path.split("/runs/")[1]);
    if (detailsById[runId]) return structuredClone(detailsById[runId]);
    if (runId === "run-test") return structuredClone(detail);
    if (runId === "run-missing") throw new Error("Unknown dispatch run");
    return structuredClone(adoptedDetail());
  }
  throw new Error(`Unexpected request: ${path} ${options.method || "GET"}`);
};
templates = [
  { id: "define-task", label: "Define task", hint: "Turn the idea into an agreement.", stage: "defining", objective: "形成可执行的工作约定", target_fields: ["scope", "deliverable", "description"], expected_artifacts: ["note"], prompt: "整理工作约定。" },
  { id: "start-development", label: "Start development", hint: "Implement the agreed task.", stage: "in_progress", objective: "完成已约定的实现并验证结果", target_fields: ["approach", "description"], expected_artifacts: ["commit", "benchmark"], prompt: "实现并验证。" },
  { id: "investigate-task", label: "Investigate task", hint: "Collect facts.", stage: "specialist", objective: "专项调查", target_fields: ["find", "risk", "description"], expected_artifacts: ["report", "file"], prompt: "只做调查不改代码。" },
];
const store = {
  state,
  async history() { return structuredClone(historyEvents); },
  async mutate(path, options) {
    if (rejectMutation) throw new Error("Target field description changed since launch; nothing was overwritten.");
    mutations.push({ path, body: structuredClone(options.body) });
    if (path.endsWith("/adopt")) {
      const selectedFields = new Set(options.body?.fields || []);
      const selectedArtifacts = new Set(options.body?.artifacts || []);
      const fields = Object.fromEntries((detail.structured_result?.field_proposals || []).map((proposal) => [
        proposal.field,
        proposal.field === "approach" ? { status: "conflict", reason: "changed_since_launch" }
          : selectedFields.has(proposal.field) ? { status: "adopted", at: "now" } : { status: "dismissed" },
      ]));
      const artifacts = Object.fromEntries((detail.structured_result?.artifacts || []).map((_, index) => [
        String(index), selectedArtifacts.has(index) ? { status: "adopted", artifact_id: `artifact_${detail.id}_${index}`, at: "now" } : { status: "dismissed" },
      ]));
      detail = {
        ...detail,
        decision: { status: "partially_adopted", schema: "kanban.result.v2", result_hash: detail.result_hash, at: "now", fields, artifacts },
        decision_status: "partially_adopted", adopted_fields: ["description"], result_adoptable: false,
      };
      if (state.projects[0].tasks[0]) {
        state.projects[0].tasks[0].description = "### Agent result · now · run-test\nAfter description\n\nBefore";
        state.projects[0].tasks[0].artifacts = [{ id: "artifact_run-test_0", kind: "commit", subtype: "fix", label: "Fix commit", location: "abc123", summary: "Fix retry", metrics: [], tags: [], attrs: {}, raw_kind: null, run_id: "run-test", template_id: "start-development", adopted_at: "now", source: "agent_result" }];
      }
    }
    return state;
  },
};
let dispatch;
const templatesUi = createAgentTemplates({ request, onChange: (saved) => dispatch?.syncTemplateConfig?.(saved) });
dispatch = createDispatch({ store, request, onOpenTemplates: () => templatesUi.open(),
  onTaskHistory: (taskId, runId) => taskHistoryOpens.push({ taskId, runId }) });
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const prepare = async () => { await until(() => pending.length); const item = pending.shift(); const plan = makePlan(item.body); item.resolve({ plan }); await until(() => !$("dispatch-approve").disabled); return { body: item.body, plan }; };

test("launch dialog recommends stage template, shows objective/fields/artifacts, renders v2 prompt and sends edited original", async () => {
  fakeRuns = [];
  dispatch.openLaunch("t");
  await until(() => pending.length);
  let item = pending.shift();
  assert(!$("dispatch-prompt-body").disabled, "prompt editor stayed disabled");
  assert($("dispatch-prompt-body").value.includes("## Task") && $("dispatch-prompt-body").value.includes("Title: Test investigation"), "task snapshot not prefilled");
  assert($("dispatch-prompt-body").value.includes("## 阶段目标") && $("dispatch-prompt-body").value.includes("完成已约定的实现并验证结果"), "recommended template stage objective missing");
  assert($("dispatch-prompt-body").value.includes('"schema": "kanban.result.v2"'), "v2 contract missing");
  assert($("dispatch-prompt-body").value.includes("worktree"), "complete prompt does not include footer");
  assert($("dispatch-dialog").open, "dialog missing");
  assert(document.querySelectorAll(".agent-flow-tabs [data-agent-tab]").length === 12, "four flow tabs should exist in each Agent dialog");
  const recommendedTab = document.querySelector('#dispatch-template-tabs [data-template-id="start-development"]');
  assert(recommendedTab.getAttribute("aria-selected") === "true", "task status recommendation was not selected by default");
  assert(recommendedTab.textContent.includes("★"), "recommended stage template should show a star");
  assert(recommendedTab.textContent.includes("In progress · 2 fields · 2 artifacts"), "template tab summary missing");
  const info = $("dispatch-template-info").textContent;
  assert(info.includes("完成已约定的实现并验证结果") && info.includes("target_fields") && info.includes("expected_artifacts") && info.includes("Work agreement"), "template info card missing objective/fields/artifacts/recent artifacts");
  assert(info.includes("approach") && info.includes("commit"), "template field/artifact chips missing");
  // change template
  document.querySelector('#dispatch-template-tabs [data-template-id="define-task"]').click();
  assert($("dispatch-prompt-body").value.startsWith("## Request\n整理工作约定。"), "template did not render request first");
  assert($("dispatch-prompt-body").value.includes("## Output") && $("dispatch-prompt-body").value.includes('"schema": "kanban.result.v2"'), "template did not render v2 output contract");
  assert($("dispatch-approve").disabled, "template change did not invalidate plan");
  await until(() => pending.length >= 1);
  const refreshed = pending.shift();
  refreshed.resolve({ plan: makePlan(refreshed.body) });
  await until(() => !$("dispatch-approve").disabled);
  assert($("dispatch-plan").textContent.includes("define-task") && $("dispatch-plan").textContent.includes("Stage") && $("dispatch-plan").textContent.includes("Expected artifacts"), "prepared plan should freeze template snapshot fields");
  input($("dispatch-prompt-body"), "Edited complete prompt.\n\nEdited launch footer.\n");
  assert($("dispatch-approve").disabled, "prompt edit did not invalidate plan");
  let next = await prepare();
  assert(next.body.template_id === "define-task" && next.body.prompt === "Edited complete prompt.\n\nEdited launch footer.\n", "edited complete prompt not sent");
  assert(!("footer" in next.body), "separate footer payload should not be sent");
  assert(next.plan.prompt === next.body.prompt, "plan prompt should be the exact complete prompt");
  assert(!("mode" in next.body) && !("additional_instructions" in next.body), "old phase fields leaked into prepare");
  $("dispatch-form").elements.model.value = "model-x";
  $("dispatch-form").elements.model.dispatchEvent(new Event("input", { bubbles: true }));
  assert($("dispatch-approve").disabled, "other input did not invalidate plan");
  next = await prepare();
  assert(next.body.prompt === "Edited complete prompt.\n\nEdited launch footer.\n", "prompt overwritten by input change");
});

test("blank template starts empty and sends a temporary query exactly as typed", async () => {
  pending.length = 0;
  const oldConfirm = window.confirm;
  window.confirm = () => true;
  try {
    dispatch.openLaunch("t");
    await until(() => pending.length >= 1);
    const initial = pending.shift();
    initial.resolve({ plan: makePlan(initial.body) });
    await until(() => !$("dispatch-approve").disabled);
    const blankTab = document.querySelector('#dispatch-template-tabs [data-template-id="__blank__"]');
    assert(blankTab && blankTab.textContent.includes("Blank") && blankTab.textContent.includes("Temporary query"), "Blank temporary query tab missing");
    blankTab.click();
    assert($("dispatch-prompt-body").value === "", "Blank template should start with an empty Complete prompt");
    assert($("dispatch-template-info").textContent.includes("Blank temporary query") && $("dispatch-template-info").textContent.includes("branch"), "Blank template info should explain temporary query and branch reuse");
    assert($("dispatch-approve").disabled, "Empty blank prompt should not be launchable yet");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert(pending.length === 0, "Empty blank prompt should not send a prepare request");
    assert($("dispatch-plan-status").textContent.includes("Type a prompt"), "Blank prompt should explain what is missing");
    input($("dispatch-prompt-body"), "Check the current branch and list three open questions.");
    await until(() => pending.length >= 1);
    const request = pending.shift();
    assert(request.body.template_id === null, "Blank query should not attach a template id");
    assert(request.body.prompt === "Check the current branch and list three open questions.", "Blank query must send the exact typed prompt without prefill or footer");
    assert(!request.body.prompt.includes("## Request") && !request.body.prompt.includes("worktree"), "Blank query injected a template or footer");
    request.resolve({ plan: makePlan(request.body) });
    await until(() => !$("dispatch-approve").disabled);
    assert($("dispatch-plan").textContent.includes("Template") && $("dispatch-plan").textContent.includes("None"), "Blank plan should record no template");
  } finally {
    window.confirm = oldConfirm;
  }
});

test("stale prepare responses and IME composition never enable launch", async () => {
  const field = $("dispatch-form").elements.name;
  input(field, "older"); await until(() => pending.length); const older = pending.shift();
  input(field, "latest"); await until(() => pending.length); const latest = pending.shift();
  latest.resolve({ plan: makePlan(latest.body) }); await until(() => !$("dispatch-approve").disabled);
  const frozen = $("dispatch-plan").textContent;
  older.resolve({ plan: makePlan(older.body) }); await Promise.resolve(); await Promise.resolve();
  assert($("dispatch-plan").textContent === frozen, "older response replaced latest plan");
  input($("dispatch-prompt-body"), "Composition text");
  $("dispatch-prompt-body").dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input($("dispatch-prompt-body"), "中文输入");
  assert($("dispatch-approve").disabled, "composition did not fence approval");
  $("dispatch-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  assert(approvals.length === 0, "stale submit launched");
  $("dispatch-prompt-body").dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  const next = await prepare();
  assert(next.body.prompt === "中文输入", "composition text was lost");
  $("dispatch-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await until(() => approvals.length === 1);
  assert(approvals[0].body.prompt_hash === next.plan.prompt_hash && approvals[0].body.input_hash === next.plan.input_hash, "approved stale plan");
  await until(() => $("dispatch-run-dialog").open);
});

test("run detail shows frozen metadata and result review supports multi-select adopt with conflicts", async () => {
  detail = pendingDetail();
  rejectMutation = false;
  await dispatch.load("p");
  await dispatch.openRun("run-test");
  const runPanel = document.querySelector('[data-run-panel="run"]');
  const reviewPanel = document.querySelector('[data-run-panel="review"]');
  assert(!runPanel.hidden && reviewPanel.hidden, "run detail should be the default visible panel");
  const runBody = runPanel.textContent;
  for (const value of ["Test investigation", "fake · model-x", "Start development", "in_progress", "approach, description", "commit, benchmark", "task/test-t", "a".repeat(40), "a.mjs", "abc1234", "Agent report / execution log", "Final report", "Raw run record (opaque — not board data)", "Open Result review"]) {
    assert(runBody.includes(value), `run detail missing: ${value}`);
  }
  assert(!runBody.includes("Root cause found") && !runPanel.querySelector("[data-result-adopt]"), "run detail should not mix in structured result review");
  const promptDetails = runPanel.querySelector(".dispatch-prompt-details");
  assert(promptDetails && !promptDetails.open && promptDetails.textContent.includes("Full prompt text"), "Prompt snapshot should be collapsed by default in run detail");
  document.querySelector('#dispatch-run-dialog [data-agent-tab="review"]').click();
  assert(runPanel.hidden && !reviewPanel.hidden, "review tab should toggle visible panel without rebuilding");
  const reviewText = reviewPanel.textContent;
  for (const value of ["Root cause found", "Field proposals (3)", "Artifacts / Numbers (3)", "a.mjs:12", "Need cleanup?", "approach", "Before · 启动时服务端快照", "After · proposal.content", "Fix commit", "failure_rate = 0 ratio", "Contract: kanban.result.v2"]) {
    assert(reviewText.includes(value) || reviewPanel.innerHTML.includes(value), `result review missing: ${value}`);
  }
  assert(reviewPanel.textContent.includes("template") === false || reviewPanel.textContent.includes("Template:"), "binding info missing");
  assert(reviewPanel.textContent.includes("target_field") && reviewPanel.textContent.includes("额外建议 · 默认不选"), "target vs extra proposal labels missing");
  // Default selection: target fields approach/description, target artifact kinds commit/benchmark; extras off.
  assert(reviewPanel.querySelector('[data-field-check="approach"]').checked, "target field approach should be selected by default");
  assert(reviewPanel.querySelector('[data-field-check="description"]').checked, "target field description should be selected by default");
  assert(!reviewPanel.querySelector('[data-field-check="risk"]').checked, "extra field risk should not be selected by default");
  assert(reviewPanel.querySelector('[data-artifact-check="0"]').checked && reviewPanel.querySelector('[data-artifact-check="1"]').checked, "expected artifacts should be selected");
  assert(!reviewPanel.querySelector('[data-artifact-check="2"]').checked, "extra artifact should not be selected");
  // Toggle extra field on and artifact off; count updates.
  const riskCheck = reviewPanel.querySelector('[data-field-check="risk"]');
  riskCheck.checked = true; riskCheck.dispatchEvent(new Event("change", { bubbles: true }));
  const reportCheck = reviewPanel.querySelector('[data-artifact-check="2"]');
  reportCheck.checked = true; reportCheck.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => document.querySelector('[data-run-panel="review"]').textContent.includes("已选 3 个字段 · 3 个 artifacts"));
  // Select all
  document.querySelector("[data-select-all]").click();
  await until(() => document.querySelector('[data-run-panel="review"]').textContent.includes("已选 3 个字段 · 3 个 artifacts"));
  // revert to selections that lead to conflict on approach in fake response
  const approachCheck = document.querySelector('[data-field-check="approach"]');
  assert(approachCheck.checked, "select all should select all fields");
  // Reject mutation first (error shown, selection preserved)
  rejectMutation = true;
  document.querySelector("[data-result-adopt]").click();
  await until(() => $("dispatch-run-error").textContent.includes("changed since launch"));
  assert(document.querySelector('[data-field-check="approach"]').checked, "conflict error discarded selection");
  rejectMutation = false;
  // Select approach + description + artifacts 0,1 by unchecking risk and extra report
  const r2 = document.querySelector('[data-field-check="risk"]'); r2.checked = false; r2.dispatchEvent(new Event("change", { bubbles: true }));
  const a2 = document.querySelector('[data-artifact-check="2"]'); a2.checked = false; a2.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => document.querySelector('[data-run-panel="review"]').textContent.includes("已选 2 个字段 · 2 个 artifacts"));
  document.querySelector("[data-result-adopt]").click();
  await until(() => mutations.length === 1);
  const body = mutations[0].body;
  assert(mutations[0].path.endsWith("/adopt") && body.result_hash === "hash-1", "adopt used wrong API");
  assert(JSON.stringify([...body.fields].sort()) === JSON.stringify(["approach", "description"]), "adopt fields payload wrong");
  assert(JSON.stringify([...body.artifacts].sort()) === JSON.stringify([0, 1]), "adopt artifacts payload wrong");
  await until(() => $("dispatch-run-content").textContent.includes("Decision recorded") && $("dispatch-run-content").textContent.includes("Partially adopted"));
  assert($("dispatch-run-content").textContent.includes("field(s) not adopted: changed since launch") && $("dispatch-run-content").textContent.includes("approach"), "conflict summary missing");
  assert(!document.querySelector("[data-result-adopt]"), "decided run still offers adopt");
  assert(document.querySelector('[data-proposal="approach"]').classList.contains("conflict"), "conflict proposal card highlight missing");
  assert(document.querySelector('[data-proposal="approach"]').querySelector("input").disabled, "read-only checkbox should be disabled");
  // History link still works
  document.querySelector("[data-result-history]").click();
  assert(taskHistoryOpens.at(-1).runId === "run-test", "adoption history link missing");
});

test("dismiss records decision without changing task and read-only replay shows no adopt controls", async () => {
  detail = pendingDetail();
  mutations.length = 0;
  const oldConfirm = window.confirm;
  window.confirm = () => true;
  try {
    await dispatch.openRun("run-test", { view: "review" });
    document.querySelector("[data-result-dismiss]").click();
    await until(() => $("dispatch-run-content").textContent.includes("Decision recorded") && $("dispatch-run-content").textContent.includes("Dismissed"));
    assert(mutations.length === 0, "dismiss should not call adopt mutation");
    assert($("dispatch-run-content").textContent.includes("Decision recorded"), "decision panel missing after dismiss");
    assert(!document.querySelector("[data-result-adopt]"), "dismissed run still offers adoption");
  } finally { window.confirm = oldConfirm; }
  // Parse failure offers no adoption controls
  detail = { ...pendingDetail(), structured_result: null, result_hash: null, result_parsed: false, result_adoptable: false,
    result_issue: "No trailing kanban.result.v2 JSON block; saved as an ordinary report and not adoptable.",
    live: { available: false, entries: [], error: "offline" }, final_message: "Ordinary report" };
  await dispatch.openRun("run-test", { view: "review" });
  assert(!document.querySelector('[data-run-panel="review"] [data-result-adopt]'), "parse failure offered adoption");
  assert($("dispatch-run-content").textContent.includes("not adoptable"), "parse failure reason missing");
  detail = { ...pendingDetail(), legacy: true, structured_result: null, result_parsed: false, result_adoptable: false, result_issue: "Legacy run output is read-only and not adoptable." };
  await dispatch.openRun("run-test", { view: "review" });
  assert(!document.querySelector("[data-result-adopt]"), "legacy run offered adoption");
});

test("history dock opens left of panel, switches runs read-only, timeline links to review, Esc collapses it first", async () => {
  detail = pendingDetail();
  detailsById = {
    "run-old": adoptedDetail(),
    "run-running": runningDetail(),
  };
  fakeRuns = [
    { id: "run-test", task_id: "t", template_id: "start-development", template_label: "Start development", template_stage: "in_progress", state: "launched", live_state: "done", created_at: "2026-04-14T10:12:00Z", updated_at: "2026-04-14T10:18:00Z", decision_status: "pending", result_parsed: true, result_schema: "kanban.result.v2", target_fields: ["approach", "description"], expected_artifacts: ["commit", "benchmark"], fields_total: 3, artifacts_total: 3, artifact_kinds: ["commit", "benchmark", "report"] },
    { id: "run-old", task_id: "t", template_id: "define-task", template_label: "Define task", template_stage: "defining", state: "launched", live_state: "done", created_at: "2026-03-01T09:00:00Z", decision_status: "adopted", result_parsed: true, result_schema: "kanban.result.v2", fields_total: 2, artifacts_total: 1, artifact_kinds: ["note"],
      decision: { status: "adopted", fields: { scope: { status: "adopted" }, description: { status: "adopted" } }, artifacts: { "0": { status: "adopted" } } } },
    { id: "run-running", task_id: "t", template_id: "start-development", template_label: "Start development", template_stage: "in_progress", state: "launched", active: true, live_state: "working", created_at: "2026-04-15T10:00:00Z", decision_status: "pending", result_parsed: false, result_schema: null, fields_total: 0, artifacts_total: 0, artifact_kinds: [] },
  ];
  await dispatch.load("p");
  await dispatch.openRun("run-test", { view: "review", historyOpen: true });
  await until(() => document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === false);
  const dock = document.querySelector('#dispatch-run-dialog [data-history-dock]');
  const toggle = document.querySelector('#dispatch-run-dialog [data-history-toggle]');
  assert(toggle.getAttribute("aria-expanded") === "true", "history toggle aria-expanded not synced");
  assert(toggle.textContent.includes("3") || toggle.querySelector(".history-count").textContent === "3", "history count missing");
  const shell = document.querySelector("#dispatch-run-dialog .dialog-shell");
  const dockRect = dock.getBoundingClientRect(), shellRect = shell.getBoundingClientRect();
  assert(dockRect.width > 250 && dockRect.right <= shellRect.left + 2, `history dock should sit beside main panel without covering it: dock=${JSON.stringify(dockRect)} shell=${JSON.stringify(shellRect)}`);
  const runsText = dock.textContent;
  for (const value of ["Agent runs (3)", "Start development", "Define task", "Awaiting review", "Adopted", "Running", "0/3 fields", "commit, benchmark, report"]) {
    assert(runsText.includes(value), `history dock missing: ${value}`);
  }
  // click adopted run -> readonly replay; history stays open
  dock.querySelector('[data-open-run="run-old"]').click();
  await until(() => $("dispatch-run-title").textContent && document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === false && $("dispatch-run-content").textContent.includes("已决策的 Result review"));
  assert($("dispatch-run-content").textContent.includes("历史 run（只读回放）") && $("dispatch-run-content").textContent.includes("Decision recorded"), "history run not replayed read-only");
  assert(document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === false, "history dock collapsed after switching runs");
  assert(document.querySelector('[data-proposal="scope"] input').disabled, "historical run checkboxes should be disabled");
  // timeline tab contains merged run and history records; clicking run link opens review
  document.querySelector('#dispatch-run-dialog [data-history-tab="timeline"]').click();
  await until(() => document.querySelector('#dispatch-run-dialog [data-history-body]').textContent.includes("Updated Scope") || document.querySelector('#dispatch-run-dialog [data-history-body]').textContent.includes("Updated"));
  const timelineText = document.querySelector('#dispatch-run-dialog [data-history-body]').textContent;
  for (const value of ["Launch", "Define task", "Adopted Work agreement (note)", "Updated", "a.py:1"]) assert(timelineText.includes(value), `timeline missing: ${value}`);
  const timelineLink = document.querySelector('#dispatch-run-dialog .timeline-run-link[data-open-run="run-test"]');
  assert(timelineLink, "timeline run link missing");
  timelineLink.click();
  await until(() => $("dispatch-run-content").textContent.includes("按字段 / 产物多选采纳") && $("dispatch-run-dialog").open);
  // Esc order: first collapse history dock, dialog stays open
  detail = pendingDetail();
  await dispatch.openRun("run-test", { view: "review", historyOpen: true });
  await until(() => document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === false);
  const ev = new Event("cancel", { cancelable: true });
  $("dispatch-run-dialog").dispatchEvent(ev);
  assert(ev.defaultPrevented, "cancel should be intercepted while history is open");
  assert($("dispatch-run-dialog").open, "dialog should stay open when history collapses");
  assert(document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === true, "history dock should collapse first on Esc");
  // toggle from header closes/opens without changing tab
  document.querySelector('#dispatch-run-dialog [data-history-toggle]').click();
  assert(document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === false, "header toggle did not open history");
  document.querySelector('#dispatch-run-dialog [data-history-toggle]').click();
  assert(document.querySelector('#dispatch-run-dialog [data-history-dock]').hidden === true, "header toggle did not close history");
});

test("result review artifact popover opens source run and exposes location actions", async () => {
  detail = pendingDetail();
  detail.structured_result.artifacts[1] = { ...detail.structured_result.artifacts[1], location: "https://example.com/bench.json" };
  detailsById = {};
  await dispatch.openRun("run-test", { view: "review" });
  document.querySelector('[data-artifact-detail="1"]').click();
  const popover = document.querySelector("dialog.artifact-popover");
  assert(popover && popover.open, "artifact popover did not open");
  assert(popover.textContent.includes("benchmark / failure_rate") && popover.textContent.includes("Bench") && popover.textContent.includes("failure_rate = 0 ratio"), "artifact popover missing fields");
  assert(popover.querySelector("[data-artifact-open-link]"), "http location should offer Open link");
  assert(popover.querySelector("[data-artifact-copy]"), "copy location button missing");
  popover.querySelector("[data-artifact-open-run]").click();
  await until(() => document.querySelector("dialog.artifact-popover") === null);
  assert($("dispatch-run-dialog").open && $("dispatch-run-content").textContent.includes("Result review"), "Open source run did not return to Result review");
});

test("run history list uses shared review status/counts and jumps to Result review", async () => {
  fakeRuns = [
    { id: "run-test", task_id: "t", template_id: "start-development", template_label: "Start development", template_stage: "in_progress", state: "launched", live_state: "done", decision_status: "pending", result_parsed: true, fields_total: 3, artifacts_total: 3, artifact_kinds: ["commit", "benchmark"] },
    { id: "run-old", task_id: "t", template_id: "define-task", template_label: "Define task", template_stage: "defining", state: "launched", live_state: "done", decision_status: "adopted", result_parsed: true, fields_total: 2, artifacts_total: 1, artifact_kinds: ["note"], decision: { status: "adopted", fields: { scope: { status: "adopted" }, description: { status: "adopted" } }, artifacts: { "0": { status: "adopted" } } } },
    { id: "run-legacy", task_id: "t", mode: "enrich", phase: "enrich", state: "launched", live_state: "failed", decision_status: "pending", result_parsed: false },
  ];
  detail = pendingDetail();
  detailsById = { "run-old": adoptedDetail() };
  await dispatch.load("p");
  await dispatch.openRun("run-test");
  const list = document.querySelector(".dispatch-run-history");
  assert(list.textContent.includes("Start development") && list.textContent.includes("Define task") && list.textContent.includes("Legacy run"), "template/legacy labels missing");
  assert(list.textContent.includes("Adopted") && list.textContent.includes("Awaiting review"), "review status labels missing");
  assert(list.textContent.includes("2/2 fields") && list.textContent.includes("note"), "counts/kinds missing");
  const oldButton = [...list.querySelectorAll(".dispatch-run-history-item")].find((node) => node.textContent.includes("Define task"));
  oldButton.click();
  await until(() => $("dispatch-run-content").textContent.includes("已决策的 Result review"));
});

test("launch dialog Manage templates edits stage playbook fields and saves v2 payload", async () => {
  dispatch.openLaunch("t");
  await until(() => pending.length);
  pending.length = 0;
  document.querySelector("#dispatch-manage-templates").click();
  await until(() => $("agent-templates-dialog").open && $("agent-template-list").children.length === 3);
  document.querySelector('#agent-template-list [data-template-id="define-task"]').click();
  input($("agent-template-hint"), "Updated hint");
  $("agent-template-hint").dispatchEvent(new Event("change", { bubbles: true }));
  input($("agent-template-objective"), "Updated objective");
  $("agent-template-objective").dispatchEvent(new Event("change", { bubbles: true }));
  const targetBox = document.querySelector('#agent-template-target-fields input[value="deliverable"]');
  targetBox.checked = false; targetBox.dispatchEvent(new Event("change", { bubbles: true }));
  input($("agent-templates-footer"), "Updated global footer.");
  $("agent-template-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await until(() => templateRequests.length === 1);
  const saved = templateRequests[0].templates.find((item) => item.id === "define-task");
  assert(saved.hint === "Updated hint" && saved.objective === "Updated objective", "template edit not saved");
  assert(!saved.target_fields.includes("deliverable") && saved.target_fields.includes("scope"), "target_fields checkbox edit not saved");
  assert(templateRequests[0].footer === "Updated global footer.", "global footer included in template save");
  assert(document.querySelector('#agent-templates-dialog [data-agent-tab="templates"]').getAttribute("aria-selected") === "true", "templates tab active in manager");
  const listText = $("agent-template-list").textContent;
  assert(listText.includes("Defining") && listText.includes("fields") && listText.includes("artifacts"), "template list item summary missing");
  await until(() => $("dispatch-prompt-body").value.includes("Updated global footer."), 1000);
  $("agent-templates-dialog").close();
  $("dispatch-dialog").close();
  pending.length = 0;
});

test("portable history renders artifact_adopted and run source links open Result review", async () => {
  const events = [
    { entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" },
      metadata: { agent_run_id: "run-test", agent_template_id: "define-task", agent_template_label: "Define task", human_action: "adopt_result", evidence: ["a.py:1"] } },
    { entity_id: "t", event_type: "artifact_adopted", payload: { id: "artifact_run-test_0", kind: "note", label: "Work agreement", location: "data.json", summary: "Aligned", metrics: [], run_id: "run-test" },
      metadata: { agent_run_id: "run-test", agent_template_id: "define-task", agent_template_label: "Define task", human_action: "adopt_artifact" } },
  ];
  const host = document.createElement("div");
  host.append(historyTable(historyRows(events)));
  document.body.append(host);
  assert(host.querySelectorAll("th").length === 5 && host.querySelectorAll("th")[2].textContent === "Agent run", "history columns replaced");
  const link = host.querySelector('[data-agent-run-id="run-test"]');
  assert(link && link.textContent === "run-test", "clickable run ID missing");
  assert(host.querySelector(".history-evidence")?.textContent === "a.py:1" && host.textContent.includes("a.py:1"), "adopted field evidence should be visibly rendered in the history table");
  assert(host.textContent.includes("Adopted artifact Work agreement (note)"), "artifact_adopted event not rendered");
  let source;
  document.addEventListener("kanban:open-agent-run", (e) => { source = e.detail; }, { once: true });
  link.click();
  assert(source.runId === "run-test" && source.taskId === "t", "history linked wrong run");
  host.remove();
});


const output = document.createElement("pre"); output.id = "dispatch-test-results"; document.body.append(output);
window.dispatchTestResults = { passed: 0, failed: 0, failures: [] };
for (const [name, fn] of tests) {
  try { await fn(); window.dispatchTestResults.passed++; output.textContent += `PASS ${name}\n`; }
  catch (error) { window.dispatchTestResults.failed++; window.dispatchTestResults.failures.push(`${name}: ${error.stack}`); output.textContent += `FAIL ${name}: ${error.message}\n`; break; }
}
window.dispatchTestResults.done = true;
document.title = `Dispatch checks: ${window.dispatchTestResults.passed} passed, ${window.dispatchTestResults.failed} failed`;
