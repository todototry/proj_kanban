import { createDispatch } from "../static/js/dispatch.mjs";
import { createAgentTemplates, renderLaunchPrompt } from "../static/js/agent-templates.mjs";
import { historyRows, historyTable } from "../static/js/history.mjs";

// Runs only on tests/browser_server.py; all dispatch and mutation requests are fake.
const $ = (id) => document.getElementById(id);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const until = async (predicate) => {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
  throw new Error("Timed out waiting for test state");
};
const input = (node, value, type = "input") => { node.value = value; node.dispatchEvent(new Event(type, { bubbles: true })); };
const state = { projects: [{ id: "p", tasks: [{ id: "t", title: "Test investigation", status: "in_progress", checks: {}, description: "Before" }], plate: { entries: [{ task_id: "t", active: true }] } }], settings: {} };
const pending = [], approvals = [], mutations = [], taskHistoryOpens = [], templateRequests = [];
let fakeRuns = [];
let planNumber = 0, rejectMutation = false, detail, templates, templateFooter = "约束：只在分配的 worktree 内工作；不要 push、merge 或 deploy；不要修改看板数据或任务状态；如实报告已验证项与未验证项。";
const quickly = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const makePlan = (body) => {
  const template = templates.find((item) => item.id === body.template_id);
  const footer = body.footer ?? templateFooter;
  const prompt = body.prompt;
  return { id: `plan-${++planNumber}`, template_id: body.template_id, template_label: template?.label || null,
    prompt_body: body.prompt, prompt_footer: footer, prompt, prompt_hash: `prompt-${planNumber}`, input_hash: `input-${planNumber}`,
    target: { path: "/repo" }, worktree_path: "/repo/.worktrees/task/test-t", branch: "task/test-t",
    base_ref: "refs/heads/main", base_commit: "a".repeat(40), agent: { id: "fake", model: body.model, effort: body.effort } };
};

const request = async (path, options = {}) => {
  if (path === "/api/agent-templates" && (!options.method || options.method === "GET")) {
    return { ...templatesProjection(), config_file: "config/agent-prompts.json", result_schema: "kanban.result.v1",
      fields: ["description", "attention_note", "scope", "deliverable", "criteria", "risk", "next", "verify"] };
  }
  if (path === "/api/agent-templates" && options.method === "PUT") {
    templateRequests.push(structuredClone(options.body));
    templates = structuredClone(options.body.templates);
    if (options.body.footer != null) templateFooter = options.body.footer;
    return { ...templatesProjection(), config_file: "config/agent-prompts.json", result_schema: "kanban.result.v1",
      fields: ["description", "attention_note", "scope", "deliverable", "criteria", "risk", "next", "verify"] };
  }
  if (path.endsWith("/options")) return {
    in_today: true, task_hints: ["Task information is incomplete (missing: who). This is only a note, not a gate."],
    templates, task_snapshot: "## Task\nTitle: Test investigation\nDescription: Before\n",
    prompt_footer: templateFooter,
    result_schema: "kanban.result.v1", targets: [{ key: "repo", name: "Test" }], selected_target: "repo",
    agents: [{ id: "fake", default: true }], default_agent: "fake", preferences: {}, suggested_name: "test-investigation",
  };
  if (path.endsWith("/prepare")) return new Promise((resolve) => pending.push({ body: structuredClone(options.body), resolve }));
  if (path.endsWith("/approve")) { approvals.push({ path, body: options.body }); return { run: { id: "run-test" } }; }
  if (path.includes("/runs?")) return { runs: fakeRuns };
  if (path.endsWith("/runs/run-test")) return structuredClone(detail);
  if (path.endsWith("/dismiss")) { detail.decision = { status: "dismissed" }; detail.decision_status = "dismissed"; detail.result_adoptable = false; return { run: detail }; }
  if (path.endsWith("/activate")) return { activated: true };
  if (path.endsWith("/dispatch/runs/run-missing")) throw new Error("Unknown dispatch run");
  throw new Error(`Unexpected request: ${path} ${options.method || "GET"}`);
};
const templatesProjection = () => ({ templates: structuredClone(templates), footer: templateFooter, prompt_footer: templateFooter });
templates = [
  { id: "investigate", label: "Investigate task", hint: "Collect facts.", target_field: "description", prompt: "只读调查当前任务。" },
  { id: "scope", label: "Clarify scope", hint: "Sharpen scope.", target_field: "scope", prompt: "澄清 Scope。" },
];
const store = { state, async mutate(path, options) {
  if (rejectMutation) throw new Error("Target field description changed since launch; nothing was overwritten.");
  mutations.push({ path, body: structuredClone(options.body) });
  detail.decision = { status: "adopted", field: detail.structured_result.target_field };
  detail.decision_status = "adopted"; detail.adopted_fields = [detail.structured_result.target_field];
  detail.result_adoptable = false;
  return state;
}};
let dispatch;
const templatesUi = createAgentTemplates({ request, onChange: (saved) => dispatch?.syncTemplateConfig?.(saved) });
dispatch = createDispatch({ store, request, onOpenTemplates: () => templatesUi.open(),
  onTaskHistory: (taskId, runId) => taskHistoryOpens.push({ taskId, runId }) });
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const prepare = async () => { await until(() => pending.length); const item = pending.shift(); const plan = makePlan(item.body); item.resolve({ plan }); await until(() => !$("dispatch-approve").disabled); return { body: item.body, plan }; };

test("launch dialog prefills a task snapshot, applies templates as editable text and sends the edited original plus footer", async () => {
  dispatch.openLaunch("t");
  await until(() => pending.length);
  let item = pending.shift();
  assert(!$("dispatch-prompt-body").disabled, "prompt editor stayed disabled");
  assert($("dispatch-prompt-body").value.includes("## Task") && $("dispatch-prompt-body").value.includes("Title: Test investigation"), "task snapshot not prefilled");
  assert(!document.getElementById("dispatch-prompt-footer"), "separate launch footer field should be removed; Complete prompt is the single source");
  assert($("dispatch-prompt-body").value.includes("worktree"), "complete prompt does not include the footer");
  assert(document.querySelectorAll(".agent-flow-tabs [data-agent-tab]").length === 12, "four flow tabs should exist in each Agent dialog");
  item.resolve({ plan: makePlan(item.body) });
  await until(() => !$("dispatch-approve").disabled);
  const form = $("dispatch-form");
  document.querySelector('#dispatch-template-tabs [data-template-id="scope"]').click();
  assert($("dispatch-prompt-body").value.startsWith("## Request\n澄清 Scope。"), "template did not render request first");
  assert($("dispatch-prompt-body").value.includes("## Task\nTitle: Test investigation"), "template did not include task after request");
  assert($("dispatch-prompt-body").value.includes("## Output") && $("dispatch-prompt-body").value.includes('"target_field": "scope"'), "template did not render output contract");
  assert($("dispatch-prompt-body").value.includes("worktree"), "template re-render lost the footer");
  assert($("dispatch-approve").disabled, "template change did not invalidate plan");
  input($("dispatch-prompt-body"), "Edited complete prompt.\n\nEdited launch footer.\n");
  assert($("dispatch-approve").disabled, "prompt edit did not invalidate plan");
  let next = await prepare();
  assert(next.body.template_id === "scope" && next.body.prompt === "Edited complete prompt.\n\nEdited launch footer.\n", "edited complete prompt not sent");
  assert(!("footer" in next.body), "separate footer payload should not be sent");
  assert(next.plan.prompt === next.body.prompt, "plan prompt should be the exact complete prompt");
  assert(!("mode" in next.body) && !("additional_instructions" in next.body), "old phase fields leaked into prepare");
  form.elements.model.value = "model-x";
  form.elements.model.dispatchEvent(new Event("input", { bubbles: true }));
  assert($("dispatch-approve").disabled, "other input did not invalidate plan");
  next = await prepare();
  assert(next.body.prompt === "Edited complete prompt.\n\nEdited launch footer.\n", "prompt overwritten by input change");
});

test("stale prepare responses and IME composition never enable launch", async () => {
  const field = $("dispatch-form").elements.name;
  input(field, "older"); await until(() => pending.length); const older = pending.shift();
  input(field, "latest"); await until(() => pending.length); const latest = pending.shift();
  latest.resolve({ plan: makePlan(latest.body) }); await until(() => !$("dispatch-approve").disabled);
  const frozen = $("dispatch-plan").textContent;
  older.resolve({ plan: makePlan(older.body) }); await Promise.resolve(); await Promise.resolve();
  assert($("dispatch-plan").textContent === frozen, "older response replaced latest plan");
  assert(!document.getElementById("dispatch-full-prompt"), "duplicate frozen prompt preview should not appear in launch dialog");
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

test("run detail shows parsed result, evidence, questions, adopt and dismiss without old review flow", async () => {
  detail = {
    id: "run-test", task_id: "t", task_title: "Test investigation", state: "launched", agent: "fake", agent_model: "model-x",
    template_id: "scope", template_label: "Clarify scope", created_at: "2026-04-14T10:12:00Z", updated_at: "2026-04-14T10:18:00Z",
    worktree_path: "/repo/.worktrees/task/test-t", branch: "task/test-t", base_commit: "a".repeat(40), agent_handle: "session-1",
    prompt_outcome: "journaled", prompt: "Full prompt text", live: { available: true, state: "done", entries: [{ kind: "message", role: "assistant", text: "Final report" }] },
    final_message: "Final report", final_state: "done", result_collected_at: "now", decision_status: "pending", adopted_fields: [],
    structured_result: { schema: "kanban.result.v1", target_field: "description", summary: "Root cause found", content: "After text",
      before: "Before", evidence: ["a.mjs:12"], open_questions: ["Need cleanup?"] },
    result_issue: null, result_hash: "hash-1", result_parsed: true, result_adoptable: true, legacy: false,
    changes: { files: [{ status: "M", path: "a.mjs", additions: 3, deletions: 1 }], commits: [{ short: "abc1234", subject: "Fix retry" }] },
    changed_files: [{ status: "M", path: "a.mjs", additions: 3, deletions: 1 }], commits: [{ short: "abc1234", subject: "Fix retry" }],
  };
  await dispatch.openRun("run-test");
  const runPanel = document.querySelector('[data-run-panel="run"]');
  const reviewPanel = document.querySelector('[data-run-panel="review"]');
  assert(!runPanel.hidden && reviewPanel.hidden, "run detail should be the default visible panel");
  const runBody = runPanel.textContent;
  for (const value of ["Test investigation", "fake · model-x", "Clarify scope", "task/test-t", "a".repeat(40), "a.mjs", "abc1234", "Agent report / execution log", "Final report"]) {
    assert(runBody.includes(value), `run detail missing: ${value}`);
  }
  assert(!runBody.includes("Root cause found") && !runPanel.querySelector("[data-result-adopt]"), "run detail should not mix in structured result review");
  const promptDetails = runPanel.querySelector(".dispatch-prompt-details");
  assert(promptDetails && !promptDetails.open && promptDetails.textContent.includes("Full prompt text"), "Prompt sent should be collapsed by default in run detail");
  assert(!document.querySelector("[data-run-view]"), "old inner result/report/prompt buttons should be removed");
  document.querySelector('#dispatch-run-dialog [data-agent-tab="review"]').click();
  assert(runPanel.hidden && !reviewPanel.hidden, "review tab should toggle visible panel without rebuilding");
  assert(reviewPanel.textContent.includes("Root cause found") && reviewPanel.textContent.includes("a.mjs:12") && reviewPanel.textContent.includes("Need cleanup?"), "result review content missing");
  assert(reviewPanel.textContent.includes("Proposed field · description") && reviewPanel.textContent.includes("Run run-test") && reviewPanel.textContent.includes("Task Test investigation (t)") && reviewPanel.textContent.includes("Contract kanban.result.v1"), "result binding provenance missing");
  assert(!reviewPanel.textContent.includes("Branch / worktree changes") && !reviewPanel.textContent.includes("Prompt sent"), "result review should contain only the result");
  assert(reviewPanel.querySelector("[data-result-adopt]"), "adopt button missing");
  assert(document.querySelector("[data-result-dismiss]"), "not-adopt button missing");
  rejectMutation = true;
  document.querySelector("[data-result-adopt]").click();
  await until(() => $("dispatch-run-error").textContent.includes("changed since launch"));
  assert($("dispatch-run-content").textContent.includes("Adopt to description"), "conflict discarded result");
  rejectMutation = false;
  document.querySelector("[data-result-adopt]").click();
  await until(() => mutations.length === 1);
  assert(mutations[0].path.endsWith("/adopt") && mutations[0].body.result_hash === "hash-1", "adopt used wrong API");
  await until(() => $("dispatch-run-content").textContent.includes("Updated description") && $("dispatch-run-content").textContent.includes("run-test"));
  document.querySelector('[data-result-history]').click();
  assert(taskHistoryOpens.at(-1).runId === "run-test", "adoption history link missing");
});

test("not-adopt keeps task unchanged and parse failures or legacy output offer no adopt button", async () => {
  detail.decision_status = "pending"; detail.adopted_fields = []; detail.result_adoptable = true;
  detail.decision = null;
  await dispatch.openRun("run-test", { view: "review" });
  document.querySelector("[data-result-dismiss]").click();
  await until(() => detail.decision_status === "dismissed" && $("dispatch-run-content").textContent.includes("Not adopted"));
  assert(mutations.length === 1, "dismiss changed task state");
  assert($("dispatch-run-content").textContent.includes("Not adopted") && $("dispatch-run-content").textContent.includes("no task field changed"), "dismiss message missing");
  assert(!document.querySelector("[data-result-adopt]"), "dismissed run still offers adoption");

  detail.structured_result = null; detail.result_hash = null; detail.result_issue = "No trailing kanban.result.v1 JSON block; saved as an ordinary report and not adoptable.";
  detail.decision_status = "pending"; detail.legacy = false; detail.final_message = "Ordinary report"; detail.live = { available: false, entries: [], error: "offline" };
  await dispatch.openRun("run-test", { view: "review" });
  assert(!document.querySelector("[data-run-panel=\"review\"] [data-result-adopt]"), "parse failure offered adoption");
  assert($("dispatch-run-content").textContent.includes("not adoptable"), "parse failure reason missing");
  document.querySelector('#dispatch-run-dialog [data-agent-tab="run"]').click();
  const runPanel2 = document.querySelector('[data-run-panel="run"]');
  assert(runPanel2.textContent.includes("Ordinary report"), "ordinary report lost");
  assert(runPanel2.textContent.includes("Agent report / execution log"), "run detail missing execution report");

  detail.legacy = true; detail.result_issue = "Legacy run output is read-only and not adoptable.";
  await dispatch.openRun("run-test", { view: "review" });
  assert(!document.querySelector("[data-result-adopt]"), "legacy run offered adoption");
});

test("run history uses template and adoption labels rather than phase gates", async () => {
  fakeRuns = [
    { id: "run-test", task_id: "t", template_id: "scope", template_label: "Clarify scope", state: "launched", live_state: "done", decision_status: "adopted", adopted_fields: ["description"] },
    { id: "run-old", task_id: "t", mode: "enrich", phase: "enrich", state: "launched", live_state: "failed", decision_status: "pending" },
  ];
  await dispatch.load("p");
  await dispatch.openRun("run-test");
  const list = document.querySelector(".dispatch-run-history");
  assert(list.textContent.includes("Clarify scope") && list.textContent.includes("Legacy run"), "template/legacy labels missing");
  assert(list.textContent.includes("Adopted") && list.textContent.includes("Awaiting decision"), "adoption labels missing");
  assert(!list.textContent.includes("只读任务充实提案"), "old phase operation text leaked");
});

test("launch dialog Manage templates opens the shared templates manager and saves CRUD changes", async () => {
  dispatch.openLaunch("t");
  await until(() => pending.length);
  document.querySelector("#dispatch-manage-templates").click();
  await until(() => $("agent-templates-dialog").open && $("agent-template-list").children.length === 2);
  document.querySelector('#agent-template-list [data-template-id="scope"]').click();
  input($("agent-template-hint"), "Updated hint");
  $("agent-template-hint").dispatchEvent(new Event("change", { bubbles: true }));
  input($("agent-templates-footer"), "Updated global footer.");
  $("agent-template-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await until(() => templateRequests.length === 1);
  assert(templateRequests[0].templates.find((item) => item.id === "scope").hint === "Updated hint", "template edit not saved");
  assert(templateRequests[0].footer === "Updated global footer.", "global footer included in template save");
  await until(() => $("dispatch-prompt-body").value.includes("Updated global footer."), 1000);
  assert(document.querySelector('#agent-templates-dialog [data-agent-tab="templates"]').getAttribute("aria-selected") === "true", "templates tab active in manager");
  assert($("agent-templates-dialog").open, "templates dialog closed unexpectedly");
  $("agent-templates-dialog").close();
  $("dispatch-dialog").close();
  pending.length = 0;
});

test("portable history source link displays clickable run ID and opens run detail", async () => {
  const event = { entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" },
    metadata: { agent_run_id: "run-test", agent_template_id: "scope", agent_template_label: "Clarify scope",
      human_action: "adopt_result", evidence: ["a.py:1"] } };
  const host = document.createElement("div");
  host.append(historyTable(historyRows([event]))); document.body.append(host);
  assert(host.querySelectorAll("th").length === 5 && host.querySelectorAll("th")[2].textContent === "Agent run", "history columns replaced");
  const link = host.querySelector('[data-agent-run-id="run-test"]');
  assert(link.textContent === "run-test", "clickable run ID missing in dedicated Agent run column");
  assert(host.querySelectorAll("tbody td")[1].textContent === "Scope", "Field column should contain only the field name");
  assert(link.title.includes("Clarify scope") && link.title.includes("a.py:1"), "template/evidence metadata should stay in the run tooltip");
  detail.structured_result = { schema: "kanban.result.v1", target_field: "scope", summary: "S", content: "New", before: "Old", evidence: [], open_questions: [] };
  detail.decision_status = "adopted"; detail.adopted_fields = ["scope"];
  let source;
  document.addEventListener("kanban:open-agent-run", (e) => { source = e.detail; dispatch.openRun(e.detail.runId); }, { once: true });
  link.click();
  await until(() => source && $("dispatch-run-dialog").open);
  assert(source.runId === "run-test" && source.taskId === "t", "history linked wrong run");
  host.remove(); $("dispatch-run-dialog").close();
});

const output = document.createElement("pre"); output.id = "dispatch-test-results"; document.body.append(output);
window.dispatchTestResults = { passed: 0, failed: 0, failures: [] };
for (const [name, fn] of tests) {
  try { await fn(); window.dispatchTestResults.passed++; output.textContent += `PASS ${name}\n`; }
  catch (error) { window.dispatchTestResults.failed++; window.dispatchTestResults.failures.push(`${name}: ${error.stack}`); output.textContent += `FAIL ${name}: ${error.message}\n`; break; }
}
window.dispatchTestResults.done = true;
document.title = `Dispatch checks: ${window.dispatchTestResults.passed} passed, ${window.dispatchTestResults.failed} failed`;
