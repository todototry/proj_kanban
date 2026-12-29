import { createDispatch } from "../static/js/dispatch.mjs";
import { historyRows, historyTable } from "../static/js/history.mjs";

// Runs only on tests/browser_server.py; all dispatch and mutation requests are fake.
const $ = (id) => document.getElementById(id);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const until = async (predicate) => {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
  throw new Error("Timed out waiting for test state");
};
const input = (node, value, type = "input") => { node.value = value; node.dispatchEvent(new Event(type, { bubbles: true })); };
const state = { projects: [{ id: "p", tasks: [{ id: "t", title: "Test investigation", status: "in_progress", checks: {}, description: "Before" }], plate: { entries: [{ task_id: "t", active: true }] } }], settings: {} };
const pending = [], approvals = [], mutations = [], taskHistoryOpens = [], taskFieldOpens = [];
let fakeRuns = [];
let planNumber = 0, rejectMutation = false, detail;
const makePlan = (body) => {
  const generated_body = `调查当前问题；区分事实/推断/提案。${body.mode}`;
  const prompt_body = body.prompt_body ?? generated_body;
  const locked_prompt = `固定：不得修改个人看板；只读授权 ${body.read_sources.join("\n")}\n${body.investigation_brief}\n${body.additional_instructions}\n${body.round_goal}`;
  return { id: `plan-${++planNumber}`, mode: body.mode, generated_body, prompt_body, locked_prompt, prompt: `${prompt_body}\n\n${locked_prompt}\n`, prompt_hash: `prompt-${planNumber}`, input_hash: `input-${planNumber}` };
};
const request = async (path, options = {}) => {
  if (path.endsWith("/options")) return { readiness: { investigate: [], implement: [], enrich: [] }, recommended_phase: "investigate", phases: [{ id: "investigate" }, { id: "implement" }], targets: [{ key: "repo", name: "Test" }], agents: [{ id: "fake", default: true }], suggested_name: "test", focus_fields: ["description", "scope"], field_guidance: { description: "Facts and context", scope: "Included/excluded work", criteria: "Acceptance evidence" } };
  if (path.endsWith("/prepare")) return new Promise((resolve) => pending.push({ body: structuredClone(options.body), resolve }));
  if (path.endsWith("/approve")) { approvals.push({ path, body: options.body }); return { run: { id: "run-test" } }; }
  if (path.includes("/runs?")) return { runs: fakeRuns };
  if (path.endsWith("/runs/run-test")) return detail;
  throw new Error(`Unexpected request: ${path}`);
};
const store = { state, async mutate(path, options) {
  mutations.push({ path, body: structuredClone(options.body) });
  if (rejectMutation) throw new Error("description changed since launch; draft retained");
  detail.review = { status: "reviewed", result_hash: detail.result_hash, adopted_changes: detail.structured_result.proposals.filter((p) => options.body.fields.includes(p.field)), confirmed_facts: detail.structured_result.facts.filter((f) => options.body.facts.includes(f.id)), rejected_options: [] };
  return state;
}};
const dispatch = createDispatch({ store, request,
  onTaskHistory: (taskId, runId) => taskHistoryOpens.push({ taskId, runId }),
  onOpenTask: (taskId, field) => taskFieldOpens.push({ taskId, field }),
});
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const prepare = async () => { await until(() => pending.length); const item = pending.shift(); const plan = makePlan(item.body); item.resolve({ plan }); await until(() => !$('dispatch-approve').disabled); return { body: item.body, plan }; };

test("two upper inputs update without blur; paste and Chinese composition invalidate immediately", async () => {
  dispatch.openLaunch("t");
  await prepare();
  const form = $("dispatch-form");
  input(form.elements.investigation_brief, "粘贴的调查目标");
  assert($("dispatch-approve").disabled, "old plan must be disabled on input");
  let next = await prepare();
  assert(next.plan.prompt.includes("粘贴的调查目标"), "brief missing from prompt");
  input(form.elements.additional_instructions, "请引用最小证据");
  next = await prepare();
  assert(next.plan.prompt.includes("请引用最小证据"), "additional input missing");
  form.elements.investigation_brief.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input(form.elements.investigation_brief, "中文输入法完成");
  assert($("dispatch-approve").disabled, "composition must fence approval");
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  assert(approvals.length === 0, "must not approve old composition plan");
  form.elements.investigation_brief.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  next = await prepare();
  assert(next.body.investigation_brief === "中文输入法完成", "composition end lost text");
});

test("older prepare responses cannot replace newer input or enable stale approval", async () => {
  const field = $("dispatch-form").elements.additional_instructions;
  input(field, "Older"); await until(() => pending.length); const older = pending.shift();
  input(field, "Newest"); await until(() => pending.length); const latest = pending.shift();
  latest.resolve({ plan: makePlan(latest.body) }); await until(() => !$("dispatch-approve").disabled);
  const frozen = $("dispatch-full-prompt").textContent;
  older.resolve({ plan: makePlan(older.body) }); await Promise.resolve(); await Promise.resolve();
  assert($("dispatch-full-prompt").textContent === frozen && frozen.includes("Newest"), "old response replaced newest preview");
  input(field, "Not prepared yet");
  $("dispatch-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  assert(approvals.length === 0, "stale submit launched agent");
  await prepare();
});

test("custom body survives input changes; locked rules remain and restore is explicit", async () => {
  input($("dispatch-prompt-body"), "我的自定义正文");
  assert(!$("dispatch-prompt-reset").disabled, "restore must remain available even before custom prepare succeeds");
  let next = await prepare();
  assert(next.body.prompt_body === "我的自定义正文", "custom body not sent for freeze");
  input($("dispatch-form").elements.investigation_brief, "变更目标");
  assert($("dispatch-prompt-body").value === "我的自定义正文", "custom draft overwritten while stale");
  next = await prepare();
  assert($("dispatch-prompt-body").value === "我的自定义正文", "prepare overwritten custom body");
  assert($("dispatch-locked-prompt").textContent.includes("不得修改个人看板") && $("dispatch-locked-prompt").textContent.includes("变更目标"), "locked inputs missing");
  assert(!$("dispatch-locked-prompt").isContentEditable, "rules must not be editable");
  $("dispatch-prompt-reset").click(); next = await prepare();
  assert(next.body.prompt_body === null && $("dispatch-prompt-body").value === next.plan.generated_body, "restore did not reset generation state");
  detail = { id: "run-test", task_id: "t", mode: "investigate", state: "launched", live: { available: true, state: "done", entries: [] }, final_message: "Old readable report" };
  $("dispatch-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await until(() => approvals.length === 1);
  assert(approvals[0].body.prompt_hash === next.plan.prompt_hash && approvals[0].body.input_hash === next.plan.input_hash, "approved wrong frozen preview");
  await until(() => $("dispatch-run-dialog").open);
});

test("legacy reports stay readable; selected result adoption uses normal mutation and preserves conflicts", async () => {
  await dispatch.openRun("run-test");
  assert($("dispatch-run-content").textContent.includes("Old readable report"), "legacy output lost");
  assert(!document.querySelector("[data-review-apply]"), "legacy report offered adoption");
  detail.structured_result = { facts: [{ id: "f1", text: "Observed behavior", evidence: ["a.py:1"] }], proposals: [
    { field: "description", before: "Before", after: "After", kind: "evidence", reason: "Trace", evidence: ["a.py:1"] },
    { field: "scope", before: "Scope", after: "Proposed scope", kind: "requirement", reason: "New requirement", evidence: [] },
  ], options: [], open_questions: ["Remaining question"], next_steps: ["Small next step"] };
  detail.result_hash = "result-hash";
  await dispatch.openRun("run-test");
  document.querySelector('[data-run-view="review"]').click();
  const choose = (selector) => { const node = document.querySelector(selector); node.checked = true; node.dispatchEvent(new Event("change", { bubbles: true })); };
  choose('[data-review-group="fields"][value="description"]'); choose('[data-review-group="facts"]');
  document.querySelector('[data-review-confirm]').checked = true;
  rejectMutation = true; document.querySelector('[data-review-apply]').click();
  await until(() => $("dispatch-run-error").textContent.includes("changed since launch"));
  assert(document.querySelector('[data-review-group="fields"][value="description"]').checked, "conflict discarded selection");
  await dispatch.openRun("run-test");
  assert(document.querySelector('[data-review-group="fields"][value="description"]').checked, "refresh discarded selection");
  rejectMutation = false; document.querySelector('[data-review-confirm]').checked = true; document.querySelector('[data-review-apply]').click();
  await until(() => document.querySelector('[data-review-continue]'));
  assert(mutations.at(-1).body.fields.join() === "description" && mutations.at(-1).body.facts.join() === "f1", "unselected field was adopted");
  assert($("dispatch-run-content").textContent.includes("审阅已保存") && $("dispatch-run-content").textContent.includes("来源轮次：run-test"), "review destination/provenance not displayed");
});

test("continuation explicitly selects reviewed source and round goal without auto launch", async () => {
  document.querySelector('[data-review-continue]').click();
  // A prior native close may be delivered after the new dialog has reopened.
  $("dispatch-dialog").dispatchEvent(new Event("close"));
  await until(() => pending.length);
  input($("dispatch-form").elements.round_goal, "实现已确认的最小变更");
  // Resolve pre-goal response first: it must remain fenced.
  const old = pending.shift(); old.resolve({ plan: makePlan(old.body) });
  assert($("dispatch-approve").disabled, "pre-goal continuation response enabled approval");
  const next = await prepare();
  assert(next.body.mode === "implement" && next.body.source_run_id === "run-test" && next.body.round_goal === "实现已确认的最小变更", "continuation context not explicit");
  assert(approvals.length === 1, "continuation auto launched");
  $("dispatch-dialog").close();
});

test("focus field selection is frozen live and never fabricates an after value for missing information", async () => {
  dispatch.openLaunch("t");
  let next = await prepare();
  assert(next.body.focus_fields.join() === "description,scope", "default task field focus missing");
  const field = document.querySelector('input[name="focus_field"][value="criteria"]');
  field.checked = true; field.dispatchEvent(new Event("change", { bubbles: true }));
  assert($("dispatch-approve").disabled, "field focus change did not invalidate preview");
  next = await prepare();
  assert(next.body.focus_fields.includes("criteria"), "latest field focus not frozen");
  $("dispatch-dialog").close();
  detail.field_assessments = [{ field: "criteria", status: "needs_input", summary: "No confirmed acceptance condition", before: "", guidance: "Acceptance evidence", evidence: [], questions: ["Which observable result should pass?"] }];
  await dispatch.openRun("run-test");
  document.querySelector('[data-run-view="review"]').click();
  const row = document.querySelector('[data-field-assessment="criteria"]');
  assert(row.textContent.includes("缺信息") && row.textContent.includes("Which observable result should pass?"), "field-specific gap/question not shown");
  assert(!document.querySelector('[data-field-proposal="criteria"]'), "missing input was fabricated into an after proposal");
});

test("long result, report, conversation and approved prompt remain scrollable without shrinking panels", async () => {
  const long = Array.from({ length: 200 }, (_, i) => `Evidence line ${i}: ${"bounded synthetic content ".repeat(5)}`).join("\n");
  detail.prompt = long;
  detail.final_message = long;
  detail.live.entries = [{ kind: "message", role: "user", text: long }, { kind: "message", role: "assistant", text: long }];
  detail.field_assessments = Array.from({ length: 18 }, (_, i) => ({ field: `field${i}`, status: "needs_input", before: long.slice(0, 400), summary: long.slice(0, 1000), guidance: "Synthetic assessment", evidence: [], questions: ["Confirmed input?"] }));
  await dispatch.openRun("run-test");
  const body = $("dispatch-run-content"), dialog = $("dispatch-run-dialog");
  document.querySelector('[data-run-view="review"]').click();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert(body.scrollHeight > body.clientHeight, "long review has no outer scroll range");
  body.scrollTop = 500;
  assert(body.scrollTop > 0, "review body cannot scroll");
  document.querySelector('[data-run-view="report"]').click();
  const report = document.querySelector('[data-run-panel="report"] .dispatch-output');
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert(report.clientHeight > 100, "long report shrank to an unusable scroll box");
  report.scrollTop = 500;
  assert(report.scrollTop > 0, "report cannot scroll");
  document.querySelector('.dispatch-conversation').open = true;
  assert(body.scrollHeight > body.clientHeight, "expanded conversation has no outer scroll");
  document.querySelector('[data-run-view="prompt"]').click();
  const prompt = document.querySelector('[data-run-panel="prompt"] pre');
  await new Promise((resolve) => requestAnimationFrame(resolve));
  assert(prompt.clientHeight > 100, "approved prompt was squeezed out by report");
  prompt.scrollTop = 500;
  assert(prompt.scrollTop > 0, "approved prompt cannot scroll");
  assert(prompt.tabIndex === 0 && report.tabIndex === 0, "scroll boxes are not keyboard focusable");
  assert(dialog.getBoundingClientRect().bottom <= innerHeight, "dialog footer escaped viewport");
  $("dispatch-run-dialog").close();
});

test("long editable launch prompt and expanded frozen previews retain both outer and inner scrolling", async () => {
  dispatch.openLaunch("t");
  await prepare();
  const long = Array.from({ length: 180 }, (_, i) => `Synthetic prompt line ${i}`).join("\n");
  input($("dispatch-prompt-body"), long);
  await prepare();
  for (const id of ["dispatch-generated-body", "dispatch-locked-prompt", "dispatch-full-prompt"]) {
    const node = $(id); node.textContent = long; node.closest("details").open = true;
  }
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const body = $("dispatch-dialog").querySelector(".dialog-body");
  assert(body.scrollHeight > body.clientHeight, "expanded launch previews have no outer scroll");
  body.scrollTop = 600;
  assert(body.scrollTop > 0, "launch fields cannot scroll to original prompt");
  const prompt = $("dispatch-full-prompt");
  prompt.scrollTop = 400;
  assert(prompt.clientHeight > 100 && prompt.scrollTop > 0, "frozen launch preview cannot scroll");
  assert($("dispatch-prompt-body").value === long, "scrolling changed editable draft");
  $("dispatch-dialog").close();
});

test("run history marks phase, authorized operation, task stage and human adoption independently", async () => {
  fakeRuns = [{ id: "run-test", task_id: "t", mode: "investigate", operation_type: "read_only", task_stage: "in_progress", state: "launched", live_state: "done", review_status: "reviewed", adopted_fields: ["description"] },
    { id: "run-older", task_id: "t", mode: "enrich", operation_type: "propose", task_stage: "defining", state: "launched", live_state: "failed", review_status: "not_reviewed" }];
  await dispatch.load("p");
  await dispatch.openRun("run-test");
  const list = document.querySelector(".dispatch-run-history");
  assert(list.textContent.includes("Investigate · 只读调查") && list.textContent.includes("Enrich · 只读任务充实提案"), "phase/operation annotation missing");
  assert(list.textContent.includes("任务阶段（启动时）") && list.textContent.includes("已写回任务"), "task stage/review/adoption not marked");
  document.querySelector('[data-run-view="review"]').click();
  const field = document.querySelector('[data-field-proposal="description"]');
  assert(field.textContent.includes("采用去向：当前任务") && field.textContent.includes("Test investigation"), "proposal destination not explicit");
  field.querySelector("button.text-button").click();
  assert(taskFieldOpens.at(-1).taskId === "t" && taskFieldOpens.at(-1).field === "description", "adopted field link does not open current task field");
});

test("review-only explains no field write, links normal history, and gates next implementation plan", async () => {
  detail.structured_result.proposals = [];
  detail.review = { status: "reviewed", result_hash: detail.result_hash, adopted_changes: [], confirmed_facts: [], rejected_options: [] };
  detail.next_round = { available: false, issues: ["Work is not marked as decided"] };
  fakeRuns[0].adopted_fields = [];
  await dispatch.load("p");
  await dispatch.openRun("run-test");
  document.querySelector('[data-run-view="review"]').click();
  const body = $("dispatch-run-content");
  assert(body.textContent.includes("未修改任务字段") && body.textContent.includes("Agent 未提出可采用的字段修改"), "review-only reason/destination not explained");
  assert(document.querySelector('[data-review-apply]').textContent.includes("仅确认审阅"), "zero-field confirmation still claims adoption");
  assert(document.querySelector('[data-review-continue]').disabled, "unready Implement continuation is enabled");
  assert(body.textContent.includes("Work is not marked as decided"), "next-round gate is unexplained");
  document.querySelector('[data-review-history]').click();
  assert(taskHistoryOpens.at(-1).taskId === "t" && taskHistoryOpens.at(-1).runId === "run-test", "run review does not link its normal task history");
});

test("portable history retains four columns and its Agent source opens the existing run, never launches", async () => {
  const event = { entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" },
    metadata: { agent_run_id: "run-test", agent_phase: "investigate", agent_operation: "read_only", evidence: ["a.py:1"] } };
  const host = document.createElement("div");
  host.append(historyTable(historyRows([event]))); document.body.append(host);
  assert(host.querySelectorAll("th").length === 4, "normal history columns were replaced");
  assert(host.textContent.includes("只读调查") && host.textContent.includes("a.py:1"), "Agent source/evidence missing in history");
  let source;
  const approvalsBefore = approvals.length;
  document.addEventListener("kanban:open-agent-run", (e) => { source = e.detail; dispatch.openRun(e.detail.runId); }, { once: true });
  host.querySelector('[data-agent-run-id="run-test"]').click();
  await until(() => source && $("dispatch-run-dialog").open);
  assert(source.runId === "run-test" && source.taskId === "t", "history linked the wrong round/task");
  assert(approvals.length === approvalsBefore, "source navigation launched an Agent");
  host.remove(); $("dispatch-run-dialog").close();
});

test("real app history navigation opens a missing run as an error, never as a new Agent launch", async () => {
  assert(location.pathname === "/__tests__/dispatch-checks", "Use only the isolated fixture server");
  const frame = document.createElement("iframe"); frame.src = "/"; frame.title = "History source navigation integration";
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  try {
    await loaded;
    const doc = frame.contentDocument, win = frame.contentWindow;
    await until(() => doc.querySelector("#board .card"));
    doc.getElementById("history-dialog").showModal();
    const source = doc.createElement("button"); source.textContent = "Synthetic Agent source";
    source.addEventListener("click", () => source.dispatchEvent(new win.CustomEvent("kanban:open-agent-run", { bubbles: true, detail: { runId: "run-missing-test", taskId: "backlog" } })));
    doc.getElementById("history-content").append(source); source.click();
    await until(() => doc.getElementById("dispatch-run-dialog").open && doc.getElementById("dispatch-run-content").textContent.includes("Unknown dispatch run"));
    assert(!doc.getElementById("history-dialog").open, "history dialog did not release navigation to the run");
    const runs = await fetch("/api/dispatch/runs").then((response) => response.json());
    assert(runs.runs.length === 0, "missing source navigation created a run");
  } finally { frame.remove(); }
});

const output = document.createElement("pre"); output.id = "dispatch-test-results"; document.body.append(output);
window.dispatchTestResults = { passed: 0, failed: 0, failures: [] };
for (const [name, fn] of tests) {
  try { await fn(); window.dispatchTestResults.passed++; output.textContent += `PASS ${name}\n`; }
  catch (error) { window.dispatchTestResults.failed++; window.dispatchTestResults.failures.push(`${name}: ${error.stack}`); output.textContent += `FAIL ${name}: ${error.message}\n`; break; }
}
window.dispatchTestResults.done = true;
document.title = `Dispatch checks: ${window.dispatchTestResults.passed} passed, ${window.dispatchTestResults.failed} failed`;
