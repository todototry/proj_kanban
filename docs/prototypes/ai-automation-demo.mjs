/** Personal-app prototype. Every AI, board write and Agent operation is in memory. */
import { createTaskEnrichPopup } from "/static/js/task-enrich.mjs";
import { createSubtaskPlanPopup } from "/static/js/subtask-plan.mjs";
import { createTodayPlanner } from "/static/js/today-planner.mjs";
import { createDispatch } from "/static/js/dispatch.mjs";

const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const modes = { today: "Today planning", draft: "Improve task", split: "Split task", follow: "Blocker and risk analysis", agent: "Agent plan", launch_today: "Auto launch ready Today tasks", insights: "Auto generate insights" };
const triggers = { manual: "Manual refresh", startup: "App startup", interval: "Time interval", changes: "Task change", results: "Agent result" };
const stages = { backlog: "Backlog", defining: "Defining", in_progress: "In progress", blocked: "Blocked" };
const autoActions = { draft: "Apply task suggestions", split: "Create subtasks", today: "Add to Today", agent: "Launch Agent", launch_today: "Launch ready Today tasks", insights: "Create insight tasks" };
const defaults = () => ({ enabled: true, startup: false, interval_enabled: true, interval: 30, changes: false, results: true, modes: Object.keys(modes), scope: "all", auto_execution: {}, auto_create_insights: false, insights_destination: "source", insights_project: "p" });
let config = defaults(), configDraft = clone(config), dirty = false, section = "Automatic triggers";
let state, items = [], records = [], calls = [], scenario = "normal", minute = 0, serial = 0, generation = 0;
let busy = false, statusText = "Refresh in the top-right corner to generate suggestions. Automatic triggers append directly.", page = "board", tab = "open", popup, splitPopup, planner, dispatch;
let todayItemId, launchItemId, resultItemId, currentTrigger = "manual", toastTimer;
const runs = new Map();
const task = (id) => state.projects.flatMap((p) => p.tasks).find((t) => t.id === id);
const project = (id) => state.projects.find((p) => p.id === id);
const canAutoExecute = (projectId, action) => !!projectId && (config.auto_execution[projectId] || []).includes(action);
const autoSummary = (settings) => state.projects.filter((p) => settings.auto_execution[p.id]?.length).map((p) => `${p.title}: ${settings.auto_execution[p.id].map((a) => autoActions[a]).join(", ")}`).join("; ") || "None; all actions require review";
const clock = () => `2026-12-31 ${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
function toast(text) { $("demo-toast").textContent = text; $("demo-toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("demo-toast").hidden = true; }, 3500); }
function trace(path, body) { calls.unshift({ path, body, transport: "in-memory; no HTTP" }); calls = calls.slice(0, 15); }
function record(item, change, automated = false, trigger = item?.trigger || currentTrigger, action = modes[item?.mode] || "Agent result") {
  records.unshift({ time: clock(), trigger: triggers[trigger], project: item?.project_name || "All projects", action, action_scope: item?.task_id || item?.action_scope || "All projects", changes: change, automated });
}
function finish(itemId, change, action, target = {}) {
  const item = items.find((i) => i.id === itemId);
  if (!item) return;
  item.handled = "done"; item.outcome = change;
  record({ ...item, ...target }, change, false, "manual", action); render(); toast(change);
}
function reset(which = "normal") {
  generation++; popup?.dispose(); splitPopup?.dispose(); planner?.close(); document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  items = []; records = []; calls = []; runs.clear(); serial = 0; minute = 0; busy = false; scenario = which; tab = "open";
  todayItemId = launchItemId = resultItemId = null;
  state = { settings: {}, projects: [{ id: "p", title: "Component Service", tasks: [
    { id: "draft", title: "Define shadow diff acceptance scope", description: "Confirm differences", status: "defining", priority: 1, checks: { scope: "Compare the old and new services", criteria: "Results are comparable", who: "Me" }, updated_at: "demo-v1" },
    { id: "split", title: "Build regression validation tools", description: "Batch requests, difference statistics and reports", status: "defining", priority: 1, checks: { scope: "Requests, statistics and reports", criteria: "Produce a reproducible report" }, updated_at: "demo-v1" },
    { id: "agent", title: "Implement request retry protection", description: "Fix duplicate requests", status: "in_progress", priority: 1, checks: { scope: "Change retry logic only", approach: "Deduplicate by request ID" }, updated_at: "demo-v1" },
    { id: "follow", title: "Wait for test environment access", description: "Access is missing", status: "blocked", priority: 0, attention_action: "follow_up", checks: { wait: "Platform owner approval", next: "Ask for the access date" }, updated_at: "demo-v1" },
  ], plate: { entries: [{ task_id: "agent", active: true, bandwidth: 2 }] }, milestones: [] }, { id: "personal", title: "Personal Work", tasks: [
    { id: "personal-draft", title: "Organize this week's reading notes", description: "Organize notes", status: "defining", priority: 2, checks: { scope: "This week's reading", criteria: "Create a summary" }, updated_at: "demo-v1" },
  ], plate: { entries: [] }, milestones: [] }] };
  statusText = "Refresh in the top-right corner to generate suggestions. Automatic triggers append directly.";
  if (["offline", "stale", "agent"].includes(which)) {
    items = makeSuggestions("manual"); items.forEach(prepareItem);
    if (which === "stale") { task("draft").checks.scope = "Manually updated scope"; task("draft").updated_at = "demo-v2"; items.find((i) => i.task_id === "draft").status = "stale"; }
    if (which === "agent") addResult("results");
    statusText = "Sample suggestions are ready. Open them in the existing dialogs.";
  }
  render();
}
function makeSuggestions(trigger, targetTaskId = null) {
  const round = ++serial;
  const specs = [
    { mode: "today", task_id: null, project_id: null, title: "Plan today's work", why: "6h capacity · 2h allocated" },
    ...["draft", "split", "follow", "agent"].map((id) => ({ mode: id === "draft" ? "draft" : id, task_id: id, project_id: "p", title: task(id).title, why: ({ draft: "Clarify scope and acceptance criteria", split: "Prepare draft subtasks", follow: "Suggest next steps; the blocker remains", agent: "Already in Today; prepare an execution plan" })[id] })),
    { mode: "draft", task_id: "personal-draft", project_id: "personal", title: task("personal-draft").title, why: "Prepare note organization suggestions" },
    ...state.projects.flatMap((p) => p.tasks.filter((t) => isReadyToday(t.id)).map((t) => ({ mode: "launch_today", task_id: t.id, project_id: p.id, title: `Launch ready Today task: ${t.title}`, why: "Active in Today and ready for the existing Agent launch flow" }))),
    ...state.projects.map((p) => ({ mode: "insights", task_id: null, project_id: p.id, title: `${p.title} · New insight`, why: "Generated insight; creating a task is a separate action" })),
  ];
  // Task events never fan out into project/global generation (including Today).
  return specs.filter((s) => (!targetTaskId || s.task_id === targetTaskId) && config.modes.includes(s.mode) && (config.scope === "all" || !s.project_id || s.project_id === config.scope)).map((s, n) => ({ ...s, id: `suggestion-${round}-${n}`, round, action_scope: s.task_id || (s.project_id || config.scope !== "all" ? "Current project" : "All projects"), project_name: s.project_id ? project(s.project_id).title : config.scope === "all" ? "All projects" : project(config.scope).title, trigger, time: clock(), status: "waiting", handled: "open" }));
}
function valueOf(t, field) { return field.startsWith("checks.") ? t.checks?.[field.slice(7)] || "" : t[field] || ""; }
function setField(t, field, value) { if (field.startsWith("checks.")) { t.checks ||= {}; t.checks[field.slice(7)] = value; } else t[field] = value; }
function draftResult(id) {
  const t = task(id);
  const fields = id === "follow" ? { "checks.next": "Confirm the access date with the platform owner and record the response as evidence.", attention_note: "Still waiting for environment access." } : id === "personal-draft" ? { description: "Organize this week's reading notes and keep source references.", "checks.scope": "Organize this week's reading only; do not add new reading tasks." } : { description: "Define the shadow diff comparison scope and acceptance evidence.", "checks.scope": "Compare old and new results for the same cases; do not change live routing.", "checks.criteria": "Keep a reproducible difference report and failure reasons." };
  return { summary: "Sample suggestions; select the content to apply", changes: Object.entries(fields).map(([field, after], i) => ({ field, before: valueOf(t, field), after, reason: "Prepared from sample tasks, not a real AI response", kind: i === 2 ? "proposal" : "wording" })), questions: [], warnings: [] };
}
function splitResult() { return { request_id: "demo-split", task_id: "split", status: "ready", summary: "Create three independent subtasks; keep the parent stage unchanged", gaps: [], questions: [], warnings: [], subtasks: ["Collect batch requests", "Calculate difference statistics", "Generate validation report"].map((title) => ({ title, description: title, checks: { scope: title, deliverable: "Reproducible results", criteria: "Validation evidence is available" } })) }; }
function todayPlan() { return { schema_version: 2, request_id: "demo-today", board: { projects: config.scope === "all" ? 2 : 1, open_tasks: 5, today_used: 2, daily_bandwidth: 6, remaining: 4, today_entries: [] }, cares: { present: true, text: "Finish migration validation first", updated_at: "2026-12-31T09:00:00+08:00", stale: false }, urgent: [], candidates: ["draft", "personal-draft"].map((id) => ({ task_id: id, project_id: id === "draft" ? "p" : "personal", project_name: id === "draft" ? "Component Service" : "Personal Work", title: task(id).title, status: task(id).status, priority: 1, hours: 1, evidence: "Sample task", source: { type: "board_signal", evidence: "Sample task" } })).filter((i) => config.scope === "all" || i.project_id === config.scope), beyond: [], decisions: [], warnings: [], reads: { cares: [], worries: [], hopes: [], open_questions: [] } }; }
function agentPlan(body = {}) { return { id: `demo-plan-${serial}`, name: "retry-protection", prompt: body.prompt || "Implement retry protection in the assigned worktree only. Do not push, merge or deploy. Report validation results.", prompt_hash: "demo-prompt-hash", input_hash: "demo-input-hash", target: { path: "/demo/Component-Service" }, worktree_path: "/demo/.worktrees/task/retry", branch: "task/retry", base_ref: "refs/heads/main", base_commit: "a".repeat(40), agent: { id: "demo-agent", model: "", effort: "" }, context: { task: clone(task("agent")) }, target_fields: ["approach"], expected_artifacts: ["test_result"] }; }
function prepareItem(item) {
  if (item.mode === "insights") {
    item.destination_project_id = config.insights_destination === "fixed" ? config.insights_project : item.project_id;
    item.result = { title: item.project_id === "p" ? "Investigate missing integration test coverage" : "Review recurring gaps in reading notes", description: `Sample insight from ${item.project_name}. Review the evidence before committing to new work.`, checks: { scope: "Validate this observation before implementation", deliverable: "A short evidence-backed recommendation", criteria: "Document findings and a next-step decision" } };
    item.why = `Insight from ${item.project_name} · Task destination: ${project(item.destination_project_id)?.title || "Unavailable project"}`;
  } else item.result = item.mode === "today" ? todayPlan() : item.mode === "split" ? splitResult() : ["agent", "launch_today"].includes(item.mode) ? agentPlan() : draftResult(item.task_id);
  item.original = item.task_id ? task(item.task_id).updated_at : null; item.status = "ready"; item.error = null;
}
function writeFields(id, updates, expected = {}) {
  const t = task(id);
  for (const [field, before] of Object.entries(expected)) if (valueOf(t, field) !== before) throw new Error(`Field ${field} has changed. Refresh the suggestion; manual edits were not overwritten.`);
  Object.entries(updates).forEach(([field, value]) => setField(t, field, value)); t.updated_at = `demo-${Date.now()}`;
}
function createChildren(rows) { rows.forEach((row, i) => state.projects[0].tasks.push({ ...clone(row), id: `child-${Date.now()}-${i}`, parent_id: "split", status: "backlog", priority: 2 })); }
function addToday(entries) { for (const entry of entries) { const list = project(entry.project_id).plate.entries; const old = list.find((e) => e.task_id === entry.task_id); if (old) Object.assign(old, entry, { active: true }); else list.push({ ...entry, active: true }); } }
function isReadyToday(id) {
  const t = task(id), p = state.projects.find((p) => p.tasks.some((t) => t.id === id));
  return !!t && t.status === "in_progress" && !!t.checks?.scope && !!t.checks?.approach && p.plate.entries.some((e) => e.task_id === id && e.active);
}
function launchReady(item) {
  if (!isReadyToday(item.task_id)) throw new Error("Task is not ready in Today; no Agent launched.");
  if (item.original !== task(item.task_id).updated_at) throw new Error("Task changed after preparation; refresh before launch.");
  if ([...runs.values()].some((r) => r.task_id === item.task_id && r.state === "launched")) throw new Error("An Agent is already active for this task; no duplicate launch.");
  const run = makeRun(); runs.set(run.id, run); return run;
}
function createInsightTask(item) {
  if (item.handled !== "open") throw new Error("This insight has already been handled.");
  const destination = project(item.destination_project_id);
  if (!destination) throw new Error("Destination project is unavailable; no task created.");
  const created = { ...clone(item.result), id: `insight-task-${++serial}`, status: "backlog", priority: 2, updated_at: "demo-v1", insight_source_project_id: item.project_id };
  trace("/api/tasks", { project_id: destination.id, ...clone(item.result), status: "backlog" }); destination.tasks.push(created);
  return { project_name: destination.title, task_id: created.id, action_scope: created.id };
}
function preparedText(item) { return item.mode === "insights" ? "Generated 1 insight; no task created" : item.mode === "today" ? `Generated ${item.result.candidates.length} Today suggestions; not added` : item.mode === "split" ? `Generated ${item.result.subtasks.length} subtask suggestions; not created` : ["agent", "launch_today"].includes(item.mode) ? "Generated 1 Agent plan; not launched" : `Generated ${item.result.changes.length} field suggestions; not modified`; }
function autoExecute(item) {
  if (item.mode === "insights") {
    if (!config.auto_create_insights || !canAutoExecute(item.destination_project_id, "insights")) return false;
    const target = createInsightTask(item); item.handled = "done"; item.outcome = `Created 1 insight task in ${target.project_name}; source: ${item.project_name}`;
    record({ ...item, ...target }, item.outcome, true, item.trigger, "Create insight task"); return true;
  }
  const allowed = canAutoExecute(item.project_id, item.mode);
  if (item.mode === "today") {
    const selected = item.result.candidates.filter((c) => canAutoExecute(c.project_id, "today"));
    if (!selected.length) return false;
    addToday(selected.map((c) => ({ task_id: c.task_id, project_id: c.project_id, bandwidth: c.hours })));
    record({ ...item, action_scope: new Set(selected.map((c) => c.project_id)).size === 1 ? "Current project" : "All projects", project_name: [...new Set(selected.map((c) => c.project_name))].join(", ") }, `Added ${selected.length} tasks to Today`, true);
    item.result.candidates = item.result.candidates.filter((c) => !canAutoExecute(c.project_id, "today"));
    if (!item.result.candidates.length) item.handled = "done";
    else { item.why = "Authorized projects added; other projects await review"; record(item, preparedText(item)); }
    return true;
  }
  if (!allowed) return false;
  if (item.mode === "draft") {
    const changes = item.result.changes.filter((c) => c.kind !== "proposal");
    writeFields(item.task_id, Object.fromEntries(changes.map((c) => [c.field, c.after])), Object.fromEntries(changes.map((c) => [c.field, c.before])));
    item.outcome = `Modified ${changes.length} fields`;
    const proposals = item.result.changes.filter((c) => c.kind === "proposal");
    if (proposals.length) { record(item, item.outcome, true); item.result.changes = proposals; item.outcome = "Some fields applied automatically; new requirements await review"; record(item, `Retained ${proposals.length} field proposals; not modified`); return true; }
  }
  else if (item.mode === "split") { createChildren(item.result.subtasks); item.outcome = `Created ${item.result.subtasks.length} subtasks`; }
  else if (["agent", "launch_today"].includes(item.mode)) { launchReady(item); item.outcome = "Launched 1 Agent (simulated)"; }
  else return false;
  item.handled = "done"; record(item, item.outcome, true); return true;
}
async function generate(trigger = "manual", replace = false, targetTaskId = null) {
  if (["changes", "results"].includes(trigger) && !targetTaskId) return;
  if (busy) return;
  busy = true; currentTrigger = trigger; const token = ++generation;
  const incoming = makeSuggestions(trigger, targetTaskId); const replacedIds = replace ? new Set(items.filter((i) => i.handled === "open").map((i) => i.id)) : null;
  statusText = "Generating suggestions…"; render(); trace("/api/inbox/refresh", { use_ai: true, prepare_artifacts: true });
  for (const item of incoming) {
    await new Promise((r) => setTimeout(r, 130)); if (token !== generation) return;
    if (scenario === "offline" || scenario === "partial" && item.mode === "split") { item.status = "failed"; item.error = "Generation failed; retry available. Task unchanged."; }
    else prepareItem(item);
  }
  if (replacedIds && incoming.some((i) => i.status === "ready")) items = items.filter((i) => !replacedIds.has(i.id));
  items.push(...incoming); // Always new entries. Never compare AI content or replace on automatic triggers.
  for (const item of incoming) {
    if (item.status === "failed") record(item, "Generation failed; 0 changes");
    else {
      try { if (trigger === "manual" || !autoExecute(item)) record(item, preparedText(item)); }
      catch (e) { item.error = e.message; record(item, `Execution failed; 0 changes; ${e.message}`); }
    }
  }
  busy = false; statusText = `Added ${incoming.length} new items · ${incoming.filter((i) => i.status === "failed").length} generation failures`; render();
}
function manualRefresh() {
  if (busy) return;
  const pending = items.filter((i) => i.handled === "open").length;
  if (!pending) return generate();
  $("confirm-title").textContent = "Refresh AI Inbox?";
  $("confirm-note").textContent = `${pending} suggestions are still unhandled. Append this round or replace unhandled suggestions after successful generation. Handled records will be kept.`;
  $("confirm-form").querySelector("footer").innerHTML = '<button type="button" class="button secondary" data-refresh="cancel">Cancel</button><button type="button" class="button secondary" data-refresh="append">Append this round</button><button type="button" class="button primary" data-refresh="replace">Replace unhandled</button>';
  $("confirm-dialog").showModal();
}
const preview = async () => ({ system_prompt: "Prepare task suggestions without changing the workflow.", user_prompt: "In-memory sample only", prompt_revision: "demo" });
async function review(id) {
  const item = items.find((i) => i.id === id); if (!item) return;
  if (["waiting", "failed", "stale"].includes(item.status)) { if (scenario === "offline" && !item.result) return toast("AI is unavailable; existing suggestions can still be reviewed."); prepareItem(item); record(item, preparedText(item), false, "manual"); render(); return; }
  if (item.mode === "result") { resultItemId = id; return dispatch.openRun(item.run_id, { view: "review" }); }
  if (item.mode === "today") { todayItemId = id; return planner.openWithPlan(clone(item.result)); }
  if (["agent", "launch_today"].includes(item.mode)) { launchItemId = id; return dispatch.openLaunch(item.task_id, { preparedPlan: clone(item.result) }); }
  if (item.mode === "insights") {
    $("confirm-title").textContent = "Create task from insight?";
    $("confirm-note").textContent = `${item.result.title}\n${item.result.description}\nSource: ${item.project_name}. Destination: ${project(item.destination_project_id)?.title || "Unavailable project"}. Create one Backlog task; do not add to Today or launch an Agent.`;
    $("confirm-form").querySelector("footer").innerHTML = `<button type="button" class="button secondary" data-insight-cancel>Cancel</button><button type="button" class="button primary" data-create-insight="${item.id}">Create task (simulated)</button>`;
    return $("confirm-dialog").showModal();
  }
  popup?.dispose(); splitPopup?.dispose();
  const common = { taskId: item.task_id, projectTitle: item.project_name, getContext: () => clone(task(item.task_id)), getRelated: () => [], isActive: () => true, loadSettings: async () => ({}), previewPrompt: preview, openAiSettings: () => toast("Sample Demo settings only"), applyFields: async (updates, expected) => { trace(`/api/tasks/${item.task_id}`, updates); writeFields(item.task_id, updates, expected); } };
  if (item.mode === "split") {
    splitPopup = createSubtaskPlanPopup({ ...common, generatePlan: async () => splitResult(), createSubtasks: async (rows) => { if (item.original !== task(item.task_id).updated_at) throw new Error("The task has changed. Refresh the suggestion."); trace(`/api/tasks/${item.task_id}/subtasks`, rows); createChildren(rows); }, onCreated: ({ count }) => finish(id, `Created ${count} subtasks`) });
    await splitPopup.openWithResult(clone(item.result));
  } else {
    popup = createTaskEnrichPopup({ ...common, generateTask: async () => draftResult(item.task_id), generateField: async () => ({ before: "", after: "Sample refinement" }), onApplied: ({ fields }) => finish(id, `Modified ${fields.length} fields; other suggestions not applied`) });
    await popup.openTaskResult(clone(item.result));
  }
}
function makeRun() {
  return { id: `demo-run-${++serial}`, task_id: "agent", task_title: task("agent").title, state: "launched", agent: "demo-agent", created_at: "2026-12-31T09:00:00Z", updated_at: "2026-12-31T09:10:00Z", worktree_path: "/demo/.worktrees/task/retry", branch: "task/retry", base_commit: "a".repeat(40), prompt: "Implement request retry protection", prompt_outcome: "journaled", template_label: "Start development", target_fields: ["approach"], expected_artifacts: ["test_result"], final_message: "Sample result: request deduplication tests passed. Integration environment not verified.", final_state: "done", result_collected_at: "2026-12-31T09:10:00Z", decision_status: "pending", decision: null, adopted_fields: [], result_parsed: true, result_adoptable: true, result_hash: "demo-result", legacy: false, live: { available: true, state: "done", entries: [{ kind: "message", role: "assistant", text: "Simulated result; no real Agent was launched" }] }, changes: { files: [], commits: [] }, structured_result: { schema: "kanban.result.v2", summary: "Request deduplication verified in the sample", field_proposals: [{ field: "approach", before: valueOf(task("agent"), "checks.approach"), content: "Deduplicate by request ID; add duplicate submission tests.", reason: "Implementation notes", evidence: ["Sample tests"] }], artifacts: [{ index: 0, kind: "test_result", subtype: "unit", label: "Retry test report (sample)", location: "demo/retry-report.txt", summary: "Integration environment not verified", metrics: [], tags: [], attrs: {} }], evidence: ["Simulation only"], open_questions: ["When will integration environment access be available?"] } };
}
function addResult(trigger) {
  const run = makeRun(); run.state = "completed"; runs.set(run.id, run);
  const item = { id: `result-${run.id}`, mode: "result", task_id: "agent", project_id: "p", project_name: "Component Service", run_id: run.id, title: "Retry protection · Agent result awaiting review", why: "1 field proposal / 1 artifact", status: "ready", handled: "open", trigger, time: clock() };
  items.push(item); record(item, "Received 1 result; not adopted"); render();
}
async function fakeRequest(path, options = {}) {
  trace(path, options.body);
  if (path.endsWith("/options")) return { in_today: true, task_hints: ["All operations are in-memory simulations"], templates: [], task_status: "in_progress", task_snapshot: "Implement request retry protection", prompt_footer: "No real Agent will run", result_schema: "kanban.result.v2", targets: [{ key: "repo", name: "Sample repository" }], selected_target: "repo", agents: [{ id: "demo-agent", default: true }], default_agent: "demo-agent", preferences: {}, suggested_name: "retry-protection" };
  if (path.endsWith("/prepare")) return agentPlan(options.body);
  if (path.endsWith("/approve")) { const item = items.find((i) => i.id === launchItemId); const run = launchReady(item); finish(launchItemId, "Launched 1 Agent (simulated)", item.mode === "launch_today" ? modes.launch_today : "Launch Agent"); return { run: clone(run) }; }
  if (path.includes("/runs?") || path.endsWith("/runs")) return { runs: [...runs.values()].map(clone) };
  const match = path.match(/\/runs\/([^/]+)/); const run = match && runs.get(decodeURIComponent(match[1]));
  if (run && path.endsWith("/dismiss")) { run.decision_status = "dismissed"; run.result_adoptable = false; run.decision = { status: "dismissed", fields: {}, artifacts: {} }; finish(resultItemId, "Not adopted; 0 changes", "Review Agent result"); return { run: clone(run) }; }
  if (path.endsWith("/activate")) return { activated: true };
  if (run) return clone(run);
  throw new Error(`Unsupported simulated operation: ${path}. No real request will be sent.`);
}
const store = { get state() { return state; }, history: async () => [], mutate: async (path, options = {}) => {
  trace(path, options.body);
  if (path === "/api/today-plan/apply") {
    const entries = options.body.items, projectIds = [...new Set(entries.map((e) => e.project_id))];
    addToday(entries);
    finish(todayItemId, `Added ${entries.length} tasks to Today`, undefined, { action_scope: projectIds.length === 1 ? "Current project" : "All projects", project_name: projectIds.map((id) => project(id).title).join(", ") });
  }
  else if (path.endsWith("/adopt")) {
    const id = path.split("/runs/")[1].split("/")[0], run = runs.get(id), fields = {}, artifactDecisions = {}; let count = 0;
    for (const p of run.structured_result.field_proposals) { const selected = (options.body.fields || []).includes(p.field); if (selected && valueOf(task("agent"), `checks.${p.field}`) === p.before) { setField(task("agent"), `checks.${p.field}`, p.content); fields[p.field] = { status: "adopted" }; count++; } else fields[p.field] = { status: selected ? "conflict" : "dismissed" }; }
    run.structured_result.artifacts.forEach((_, i) => { artifactDecisions[i] = { status: (options.body.artifacts || []).includes(i) ? "adopted" : "dismissed", artifact_id: `demo-artifact-${i}` }; });
    run.adopted_fields = Object.keys(fields).filter((f) => fields[f].status === "adopted"); run.decision_status = count === 1 && options.body.artifacts?.length === 1 ? "adopted" : "partially_adopted"; run.result_adoptable = false;
    run.decision = { status: run.decision_status, schema: "kanban.result.v2", result_hash: run.result_hash, at: "2026-12-31T09:12:00Z", fields, artifacts: artifactDecisions };
    finish(resultItemId, `Adopted ${count} fields / ${options.body.artifacts?.length || 0} artifacts`, "Review Agent result");
  } else throw new Error(`Unsupported simulated write: ${path}`);
  render(); return state;
} };
function render() {
  $("demo-screen").dataset.view = page;
  const open = items.filter((i) => i.handled === "open").length;
  $("demo-count").textContent = open; $("demo-open-count").textContent = open;
  $("demo-policy-status").textContent = `${config.enabled ? "Automation enabled (simulated)" : "Automation paused"} · Automatic execution: ${autoSummary(config)}`;
  $("demo-job-status").textContent = statusText; $("demo-prepare").disabled = busy;
  $("demo-tabs").innerHTML = Object.entries({ open: "Pending", done: "Handled", ignored: "Removed" }).map(([id, label]) => `<button role="tab" data-tab="${id}" aria-selected="${tab === id}">${label} ${items.filter((i) => i.handled === id).length}</button>`).join("");
  $("demo-list").innerHTML = items.filter((i) => i.handled === tab).map((i) => `<article class="demo-row" data-status="${i.status}"><div class="demo-row-main"><div><strong>${esc(i.title)}</strong><small>${esc(i.project_name)} · ${esc(triggers[i.trigger])} · ${i.time.slice(11)}</small><small>${esc(i.outcome || i.error || i.why)}</small></div>${tab === "open" ? `<button class="button secondary" data-review="${i.id}">${["failed", "waiting", "stale"].includes(i.status) ? i.status === "stale" ? "Refresh suggestion" : "Retry" : ({ today: "Today plan", split: "Review split", agent: "Launch Agent", launch_today: "Launch Today task", insights: "Review insight", result: "Result review" })[i.mode] || "Review draft"}</button>` : ""}</div><div class="demo-row-actions">${tab === "open" ? `<button data-remove="${i.id}">Remove</button>` : `<button data-restore="${i.id}">Return to pending</button>`}</div></article>`).join("") || '<p class="empty-note">No suggestions yet. Refresh in the top-right corner or simulate an automatic trigger below.</p>';
  for (const name of ["board", "policy", "jobs"]) $(`demo-${name}-nav`).setAttribute("aria-pressed", String(page === name));
  if (page === "board") renderBoard(); else if (page === "policy") renderConfig(); else renderRecords();
  $("demo-state").textContent = JSON.stringify({ settings: config, generating: busy, suggestions: items.map(({ result, ...rest }) => rest), records, simulated_api: calls, projects: state.projects.map((p) => ({ id: p.id, title: p.title, tasks: p.tasks.map((t) => ({ id: t.id, status: t.status, insight_source_project_id: t.insight_source_project_id })) })) }, null, 2);
}
function renderBoard() {
  $("demo-screen").innerHTML = `<div class="demo-board">${Object.entries(stages).map(([id, name]) => `<section class="demo-column"><h3>${name}</h3>${state.projects.flatMap((p) => p.tasks.map((t) => ({ ...t, project_name: p.title }))).filter((t) => t.status === id).map((t) => { const i = [...items].reverse().find((i) => i.task_id === t.id && i.handled === "open"); return `<article class="demo-card"><strong>${esc(t.title)}</strong><p>${esc(t.description)}</p><span class="pill">${esc(t.project_name)}</span>${i ? `<button class="button quiet" data-review="${i.id}">Review suggestion</button>` : ""}</article>`; }).join("") || '<p class="empty-note">No tasks</p>'}</section>`).join("")}</div><div class="demo-today"><h3>Today focus</h3>${state.projects.flatMap((p) => p.plate.entries.filter((e) => e.active)).map((e) => `<span class="pill">${esc(task(e.task_id)?.title)} · ${e.bandwidth || 0}h</span>`).join("")}</div><section class="demo-section" style="margin-top:12px"><h3>Suggestions may repeat; actions reuse existing features</h3><p>Automatic triggers append without warnings or overwriting older suggestions. Generated suggestions are not actual changes. Applying suggestions, launching an Agent or marking items handled does not advance task stages.</p></section>`;
}
const checkbox = (name, checked, label, value = "") => `<label class="mode-card"><input type="checkbox" name="${name}" ${value ? `value="${value}"` : ""} ${checked ? "checked" : ""}><span>${label}</span></label>`;
function renderConfig() {
  const d = configDraft;
  let content = "";
  const eventScopeNote = "Task changes and Agent results trigger only the directly related task by default, not a project-wide or global scan. For a subtask, scope may extend to its parent or siblings under the same parent, never unrelated tasks. Project scope filters eligible events; it does not widen their targets. This Demo simulates direct tasks only; parent/sibling expansion is a design boundary.";
  if (section === "Automatic triggers") content = `${checkbox("enabled", d.enabled, "Enable automation")}<div class="check-grid" style="margin-top:14px">${checkbox("startup", d.startup, "Generate on app startup")}${checkbox("interval_enabled", d.interval_enabled, "Generate at time intervals")}${checkbox("changes", d.changes, "Generate after task changes")}${checkbox("results", d.results, "Add Agent results to Inbox")}</div><label class="policy-field" style="margin-top:14px">Time interval (minutes)<input type="number" name="interval" min="1" max="1440" value="${d.interval}" style="padding:8px;border:1px solid var(--line);border-radius:7px"></label><p style="margin-top:14px">Automatic triggers append directly, even with pending content: no warnings, overwriting or content deduplication. Use the buttons below to simulate triggers. No real timers or restart resumption.</p>`;
  if (section === "Suggestion types") content = `<label class="policy-field">Project scope<select name="scope" style="padding:8px"><option value="all" ${d.scope === "all" ? "selected" : ""}>All projects</option>${state.projects.map((p) => `<option value="${p.id}" ${d.scope === p.id ? "selected" : ""}>${p.title}</option>`).join("")}</select></label><div class="check-grid" style="margin-top:14px">${Object.entries(modes).map(([id, name]) => checkbox("mode", d.modes.includes(id), name, id)).join("")}</div><p>Each trigger generates new suggestions without comparing older content. Blocker analysis suggests next steps, not recurring reminders.</p>`;
  if (section === "Automatic execution") content = `<h3>Project × action permissions</h3><div class="demo-table-wrap"><table class="demo-records demo-auto-matrix"><caption>Checked: allow this action for this project. Unchecked: require manual review.</caption><thead><tr><th scope="col">Project</th>${Object.values(autoActions).map((name) => `<th scope="col">${name}</th>`).join("")}</tr></thead><tbody>${state.projects.map((p) => `<tr><th scope="row">${esc(p.title)}</th>${Object.entries(autoActions).map(([id, name]) => `<td><input type="checkbox" name="auto_cell" data-project="${p.id}" value="${id}" aria-label="${esc(p.title)} · ${name}" ${d.auto_execution[p.id]?.includes(id) ? "checked" : ""}></td>`).join("")}</tr>`).join("")}</tbody></table></div><p style="margin-top:14px">Each project has independent action permissions, not a shared set of action switches. Only checked cells run automatically on automatic triggers. Unchecked actions require review. Manual refresh only prepares suggestions; there are no field-level permissions.</p><p>The Demo records actual simulated counts and marks automatic execution as Yes. Task stages remain independent. Requirement proposals in existing-task suggestions and Agent result adoption stay manual; insight task creation has its own explicit opt-in below.</p>`;
  if (section === "Automatic execution") content += `<h3>Insight tasks</h3>${checkbox("auto_create_insights", d.auto_create_insights, "Auto create insight tasks")}<label class="policy-field" style="margin-top:12px">Insight task destination<select name="insights_destination"><option value="source" ${d.insights_destination === "source" ? "selected" : ""}>Use the insight's project</option><option value="fixed" ${d.insights_destination === "fixed" ? "selected" : ""}>Collect in a specific project</option></select></label><label class="policy-field" style="margin-top:12px">Collection project<select name="insights_project" ${d.insights_destination !== "fixed" ? "disabled" : ""}>${state.projects.map((p) => `<option value="${p.id}" ${d.insights_project === p.id ? "selected" : ""}>${esc(p.title)}</option>`).join("")}</select></label><p>Generation is separate from task creation. Auto creation needs this switch AND the destination project's Create insight tasks permission. Default: use the insight's project, with automatic creation off. A fixed collection project does not inherit the source project's permissions. Each suggestion retains its prepared destination; changing settings affects new suggestions only. Created tasks start in Backlog; no automatic Today addition, launch or result adoption.</p><p>Launch ready Today tasks uses its own matrix column and the existing launch flow. Demo readiness: active in Today, In progress, scope and approach available, unchanged snapshot and no active Agent. Production must reuse all existing launch checks.</p>`;
  $("demo-screen").innerHTML = `<section class="demo-section"><h2>AI automation <span class="pill warn">Personal app · Design Demo</span></h2><p>Choose when to generate, what to prepare and which actions each project may run automatically. Settings stay in page memory.</p><div class="policy-layout"><nav class="policy-nav">${["Automatic triggers", "Suggestion types", "Automatic execution"].map((s) => `<button data-section="${s}" aria-pressed="${section === s}">${s}</button>`).join("")}</nav><form id="demo-policy-form">${content}<div class="policy-preview"><strong>Current draft</strong><p>${d.enabled ? "Automation enabled" : "Automation paused"} · ${d.modes.map((m) => modes[m]).join(", ")}<br>Automatic execution: ${esc(autoSummary(d))}</p></div><div class="policy-actions"><small>${dirty ? "Unsaved changes" : "Settings saved"}</small><button class="button primary" type="submit">Save settings (simulated)</button><button class="button secondary" type="button" data-discard-config>Discard edits</button></div></form></div></section>`;
  if (section === "Automatic triggers") $("demo-policy-form").querySelector(".policy-preview").insertAdjacentHTML("beforebegin", `<p>${eventScopeNote}</p>`);
}
function renderRecords() {
  $("demo-screen").innerHTML = `<section class="demo-section"><h2>Run details</h2><p>Core information only. Generated suggestions and actual changes are reported separately. All execution is simulated in memory.</p><div class="demo-table-wrap"><table class="demo-records"><thead><tr><th>Time</th><th>Trigger</th><th>Project</th><th>Action type</th><th>Action scope</th><th>Changes</th><th>Automatic execution</th></tr></thead><tbody>${records.map((r) => `<tr><td>${esc(r.time)}</td><td>${esc(r.trigger)}</td><td>${esc(r.project)}</td><td>${esc(r.action)}</td><td>${esc(r.action_scope)}</td><td>${esc(r.changes)}</td><td>${r.automated ? "Yes (simulated)" : "No"}</td></tr>`).join("") || '<tr><td colspan="7">No run records yet</td></tr>'}</tbody></table></div></section>`;
}
function captureConfig(form) {
  for (const n of form.elements) if (n.name && !["mode", "auto_cell"].includes(n.name)) configDraft[n.name] = n.type === "checkbox" ? n.checked : n.type === "number" ? Number(n.value) : n.value;
  if (form.querySelector('[name="mode"]')) configDraft.modes = [...form.querySelectorAll('[name="mode"]:checked')].map((n) => n.value);
  if (form.querySelector('[name="auto_cell"]')) {
    configDraft.auto_execution = {};
    for (const n of form.querySelectorAll('[name="auto_cell"]:checked')) (configDraft.auto_execution[n.dataset.project] ||= []).push(n.value);
  }
  dirty = true;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.refresh) { $("confirm-dialog").close(); if (b.dataset.refresh !== "cancel") await generate("manual", b.dataset.refresh === "replace"); }
    if (b.hasAttribute("data-insight-cancel")) $("confirm-dialog").close();
    if (b.dataset.createInsight) {
      const item = items.find((i) => i.id === b.dataset.createInsight), target = createInsightTask(item);
      $("confirm-dialog").close(); finish(item.id, `Created 1 insight task in ${target.project_name}; source: ${item.project_name}`, "Create insight task", target);
    }
    if (b.dataset.review) await review(b.dataset.review);
    if (b.dataset.tab) { tab = b.dataset.tab; render(); }
    if (b.dataset.section) { section = b.dataset.section; renderConfig(); }
    if (b.dataset.scenario) reset(b.dataset.scenario);
    if (b.dataset.remove || b.dataset.restore) { const i = items.find((i) => i.id === (b.dataset.remove || b.dataset.restore)); i.handled = b.dataset.remove ? "ignored" : "open"; render(); }
    if (b.hasAttribute("data-discard-config")) { configDraft = clone(config); dirty = false; renderConfig(); }
  } catch (error) { toast(error.message); }
});
document.addEventListener("change", (e) => { const form = e.target.closest("#demo-policy-form"); if (form) { captureConfig(form); renderConfig(); } });
document.addEventListener("submit", (e) => {
  if (e.target.id !== "demo-policy-form") return;
  e.preventDefault(); captureConfig(e.target);
  if (!configDraft.modes.length || !Number.isInteger(configDraft.interval) || configDraft.interval < 1 || configDraft.interval > 1440) return toast("Select suggestion types and enter a whole-minute interval from 1 to 1440.");
  if (!["source", "fixed"].includes(configDraft.insights_destination) || configDraft.insights_destination === "fixed" && !project(configDraft.insights_project)) return toast("Choose an available insight task destination.");
  config = clone(configDraft); dirty = false; toast("Settings saved in Demo memory."); render();
});
for (const name of ["board", "policy", "jobs"]) $(`demo-${name}-nav`).onclick = () => { page = name; render(); };
for (const id of ["demo-settings", "demo-inbox-settings"]) $(id).onclick = () => { page = "policy"; render(); };
$("demo-run-detail").onclick = () => { page = "jobs"; render(); };
$("demo-toggle").onclick = () => { $("demo-inbox").hidden = !$("demo-inbox").hidden; $("demo-toggle").setAttribute("aria-expanded", String(!$("demo-inbox").hidden)); };
$("demo-project").onclick = () => toast("The board shows two projects. Configure project scope and automatic execution in settings.");
$("demo-prepare").onclick = manualRefresh;
$("demo-startup").onclick = () => { if (config.enabled && config.startup) generate("startup"); else toast("App startup trigger is off. Enable it in settings."); };
$("demo-clock").onclick = () => { minute += 30; if (config.enabled && config.interval_enabled && minute % config.interval === 0) generate("interval"); else { statusText = "Simulated time advanced; no enabled interval is due yet."; render(); } };
$("demo-event").onclick = () => { task("draft").checks.scope = "Manual change: compare error categories only"; task("draft").updated_at = `changed-${Date.now()}`; items.filter((i) => i.task_id === "draft" && i.handled === "open").forEach((i) => { i.status = "stale"; }); render(); if (config.enabled && config.changes) generate("changes", false, "draft"); };
$("demo-result").onclick = () => { if (config.enabled && config.results) addResult("results"); else toast("Agent result trigger is off."); };
// English presentation adapter for legacy labels in the reused dialogs.
// Keep production dialog markup, behavior and user-entered content unchanged.
function englishDialogLabels(root) {
  const labels = [
    ["未勾选的 artifacts 仍保留在 Run detail 中，不丢失；勾选的会保存到 runs/<project_id>/<run_id>/<target_key>/artifacts.json，并在 task history 记录 provenance。kind 固定小词表，subtype 为建议细分；未知 kind 归入 other 并保留 raw_kind。", "Unchecked artifacts remain in Run detail. Selected artifacts are saved to runs/<project_id>/<run_id>/<target_key>/artifacts.json with provenance in task history. Kind uses a fixed vocabulary; subtype adds detail. Unknown kinds become other and retain raw_kind."],
    ["partial adoption：只写入勾选的字段与产物；其余字段/产物保留在 Run detail，不进入 task。", "Partial adoption: only selected fields and artifacts are added to the task. Others remain in Run detail."],
    ["Template 建议字段 ≠ Agent 返回字段 ≠ 最终采纳字段。", "Template target fields ≠ Agent returned fields ≠ Adopted fields."],
    ["（默认选中 target_fields 内字段 + 预期类型产物）", "(Defaults: target fields and expected artifact types)"],
    ["可额外返回其他字段建议或 open questions；不匹配 stage 也不阻断 launch。", "Extra field suggestions and open questions are allowed; stage mismatch does not block launch."],
    ["target_fields（期望返回，不限制额外建议）", "target_fields (expected output; extra suggestions allowed)"],
    ["任务快照（启动时冻结，用于 before 对比）", "Task snapshot (frozen at launch for before comparison)"],
    ["按字段 / 产物多选采纳", "Select fields / artifacts to adopt"],
    ["已决策的 Result review", "Decided Result review"],
    ["历史 run（只读回放）", "Historical run (read-only)"],
    ["额外建议 · 默认不选", "Extra suggestion · Unchecked by default"],
    ["追加到 description 顶部（保留旧内容）", "Prepend to description (keep existing content)"],
    ["冲突：launch 后已被修改", "Conflict: modified after launch"],
    ["Before · 启动时服务端快照", "Before · Server snapshot at launch"],
    ["冲突字段未写入，需人工合并：", "Conflicting fields were not written; merge manually: "],
    ["查看当前 Task →", "View current task →"], ["返回最新待审 run", "Return to latest pending run"],
    ["（历史，只读）", " (historical, read-only)"], ["阶段目标：", "Stage objective: "],
    ["近期 artifacts 摘要：", "Recent artifact summary: "], ["替换字段值", "Replace field value"],
    ["预期 kind", "Expected kind"], ["额外产物", "Extra artifact"], ["采纳字段 ", "Adopt field "],
    ["采纳产物 ", "Adopt artifact "], ["（空）", "(empty)"], ["全选", "Select all"],
    ["待处理", "Pending"], ["已决策", "Decided"], ["暂无", "None"],
  ];
  const translate = (text) => labels.reduce((value, [before, after]) => value.replaceAll(before, after), text)
    .replace(/已选 (\d+) 个字段 · (\d+) 个 artifacts/g, "$1 fields · $2 artifacts selected");
  const apply = () => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement.closest("textarea, script, style, [contenteditable]")) continue;
      const next = translate(node.data); if (next !== node.data) node.data = next;
    }
    for (const n of root.querySelectorAll('[aria-label], [title], [placeholder]')) for (const attr of ["aria-label", "title", "placeholder"]) {
      const before = n.getAttribute(attr); if (before === null) continue;
      const after = translate(before); if (after !== before) n.setAttribute(attr, after);
    }
  };
  apply();
  new MutationObserver(apply).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "title", "placeholder"] });
}
async function init() {
  const response = await fetch("/static/index.html"); if (!response.ok) throw new Error("Could not load the existing dialog templates");
  const doc = new DOMParser().parseFromString(await response.text(), "text/html");
  for (const dialog of doc.querySelectorAll("dialog")) { const node = document.importNode(dialog, true); node.querySelectorAll("script").forEach((s) => s.remove()); const note = document.createElement("div"); note.className = "demo-dialog-note"; note.textContent = "Existing dialog · All AI, data changes and Agent operations are simulated in memory"; node.prepend(note); englishDialogLabels(node); document.body.append(node); }
  reset();
  planner = createTodayPlanner({ store, plan: async () => todayPlan(), previewPrompt: preview, loadScan: async () => ({ urgent_count: 0 }), onOpenTask: (id) => toast(task(id)?.title || id), notify: toast });
  dispatch = createDispatch({ store, request: fakeRequest, onChange: () => render(), onOpenSettings: () => toast("Demo Agent settings only"), onOpenTemplates: () => toast("Real templates are not edited"), onOpenTask: (id) => toast(task(id)?.title || id) });
  document.body.dataset.demoReady = "true";
}
init().catch((e) => { $("demo-screen").innerHTML = `<p class="demo-error">${esc(e.message)}. Open this page through the dedicated Demo server.</p>`; console.error(e); });
