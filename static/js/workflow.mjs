import { el, choiceField } from "./ui.mjs";
import { AGREEMENT_FIELDS, matchesScopeFilter } from "./scope.mjs";
import { dayNumber } from "./schedule.mjs";

export const COLUMNS = [
  { id: "backlog", name: "Backlog" }, { id: "defining", name: "Defining" },
  { id: "in_progress", name: "In progress" }, { id: "blocked", name: "Blocked" },
  { id: "delivering", name: "Delivering" }, { id: "archived", name: "Archived" },
];
export const PRIORITIES = [{ id: 0, label: "Very high" }, { id: 1, label: "High" }, { id: 2, label: "Medium" }, { id: 3, label: "Low" }];
export const canonicalStatus = (status) => ({ todo: "defining", doing: "in_progress", done: "delivering" })[status] || status;
export const STRESS_LEVELS = [
  { id: "low", label: "Low", max: 3 }, { id: "medium", label: "Medium", max: 5 },
  { id: "high", label: "High", max: 8 }, { id: "very-high", label: "Very high", max: 10 },
];
export const KINDS = [
  { id: "normal", label: "Normal", hint: "Work is progressing normally; no special attention is needed." },
  { id: "challenge", label: "Challenge", hint: "A technical or execution difficulty needs solving; delivery is not necessarily at risk." },
  { id: "unclear", label: "Unclear", hint: "Requirements, expected outcomes or your understanding are unclear; clarify what is meant before choosing an approach. This differs from Align, which needs agreement with others." },
  { id: "align", label: "Align", hint: "Scope, approach, responsibilities or a decision need alignment with others." },
  { id: "wait", label: "Wait", hint: "Waiting for external input or a dependency; other work may still continue. This does not automatically mean Blocked." },
  { id: "at-risk", label: "At risk", hint: "The task may miss its due date or acceptance goals, even if work can still continue. When choosing one attention label, prioritize this over the underlying cause." },
];
export const QUESTIONS = {
  backlog: [
    { id: "pain", label: "Pain", prompt: "When [who] is in [situation], they need to [get a job done], but [barrier], resulting in [negative impact].", hint: "When [who] is in [situation], they need to [get a job done], but [barrier], resulting in [negative impact].\n当[谁]处于[情境]时，需要[完成什么事]，但受阻于[障碍]，导致[负面影响]。" },
    { id: "value", label: "Value", prompt: "Help [who] achieve [desired change], creating [benefit].", hint: "Help [who] achieve [desired change], creating [benefit].\n帮助[谁]实现[期望变化]，带来[具体收益]。" },
  ],
  defining: [
    { id: "class", label: "Decide", prompt: "Idea, suggestion, or decided work?", hint: "Idea, suggestion, or decided work?\n这是[初步想法]、[行动建议]，还是[已决定开展的工作]？", options: [["idea", "Idea"], ["suggestion", "Suggestion"], ["decided", "Decided work"]] },
    { id: "scope", label: "Scope", prompt: "Address [main pain] for [key value]; exclude [out of scope].", hint: "Address [main pain] for [key value]; exclude [out of scope].\n本轮解决[主要痛点]，实现[关键价值]；不包括[范围外事项]。" },
    { id: "deliverable", label: "Deliverable", prompt: "Provide [usable output] for [who] to [use].", hint: "Provide [usable output] for [who] to [use].\n交付[可用成果]，供[谁]用于[具体用途]。" },
    { id: "criteria", label: "Criteria", prompt: "Accept when [observable evidence] meets [agreed standard].", hint: "Accept when [observable evidence] meets [agreed standard].\n当[可观察的证据]达到[约定标准]时，通过验收。" },
    { id: "who", label: "Who", prompt: "[owner] is responsible; [support] helps with [contribution].", hint: "[owner] is responsible; [support] helps with [contribution].\n由[负责人]负责；[协作方]提供[具体支持]。" },
  ],
  in_progress: [
    { id: "ship", label: "Ship", prompt: "This step delivers [output], advancing [deliverable or criterion].", hint: "This step delivers [output], advancing [deliverable or criterion].\n这一步产出[成果]，推进[交付物或验收要求]。" },
    { id: "approach", label: "Approach", prompt: "Use [approach]; first test [key assumption or step].", hint: "Use [approach]; first test [key assumption or step].\n采用[方法]；先验证[关键假设或步骤]。" },
    { id: "find", label: "Find", prompt: "We learned [finding], changing [assumption or decision]; or no new findings.", hint: "We learned [finding], changing [assumption or decision]; or no new findings.\n发现[新信息]，调整[假设或决策]；若无，写“暂无新发现”。" },
    { id: "risk", label: "Risk", prompt: "[risk] may affect [outcome or people]; mitigate with [action], or state no known risks.", hint: "[risk] may affect [outcome or people]; mitigate with [action], or state no known risks.\n[风险]可能影响[结果或相关方]，以[措施]应对；若无，写“暂无已知风险”。" },
  ],
  blocked: [
    { id: "stuck", label: "Stuck", prompt: "Blocked at [step]: [specific action] cannot continue because [reason].", hint: "Blocked at [step]: [specific action] cannot continue because [reason].\n卡在[步骤]：[具体行动]因[原因]无法继续。" },
    { id: "wait", label: "Dependency", prompt: "Need [input or condition] from [who] to resume [action].", hint: "Need [input or condition] from [who] to resume [action].\n需要[谁]提供[输入或条件]，才能继续[行动]。" },
    { id: "when", label: "Follow-up", prompt: "Follow up with the dependency owner on [date].", hint: "Follow up with the dependency owner on [date].\n在[日期]向依赖方跟进。", type: "date" },
  ],
  delivering: [
    { id: "verify", label: "Verify", prompt: "Against latest Scope, Deliverable and Criteria: [met / outstanding]; delivered to [who], receipt [status].", hint: "Against latest Scope, Deliverable and Criteria: [met / outstanding]; delivered to [who], receipt [status].\n对照最新范围、交付物和验收标准：[已满足／未满足项]；已交给[谁]，接收状态为[状态]。" },
    { id: "fit", label: "Fit", prompt: "Pain addressed: [extent]; Value achieved: [evidence]; remaining gaps: [unresolved or unverified items].", hint: "Pain addressed: [extent]; Value achieved: [evidence]; remaining gaps: [unresolved or unverified items].\n痛点解决到[什么程度]，价值实现的证据是[证据]；仍有[未解决或未验证项]。" },
    { id: "next", label: "Next", prompt: "[owner] will [follow-up action]; or no follow-up needed because [reason].", hint: "[owner] will [follow-up action]; or no follow-up needed because [reason].\n由[负责人]跟进[行动]；若无需跟进，说明[原因]。" },
  ],
};
export const REQUIRED_CHECKS = { backlog: ["pain", "value"], defining: ["class", "who", "scope", "deliverable", "criteria"], in_progress: ["ship", "approach"], blocked: ["stuck", "wait", "when"], delivering: ["verify", "fit", "next"] };
export const canAddSubtask = (task) => !task.parent_id && ["defining", "in_progress", "blocked", "delivering"].includes(task.status);

/** Execution completion is independent of progress percentages and ownership. */
export const executionComplete = (task) => ["delivering", "archived"].includes(task.status);

export function subtaskSummary(tasks, parentId) {
  const children = tasks.filter((task) => task.parent_id === parentId);
  const completed = children.filter(executionComplete).length;
  return { total: children.length, completed, allComplete: children.length > 0 && completed === children.length };
}

export function taskMoveNotes(task, target, tasks) {
  const notes = [];
  const children = tasks.filter((child) => child.parent_id === task.id);
  if (["delivering", "archived"].includes(target)) {
    const unfinished = children.filter((child) => !executionComplete(child));
    if (unfinished.length) notes.push(`${unfinished.length} unfinished subtask(s). Moving only the parent will not complete them.`);
    else if (children.length && target === "delivering") notes.push("All subtasks delivered. Review overall delivery.");
  }
  const parent = tasks.find((item) => item.id === task.parent_id);
  if (executionComplete(task) && !["delivering", "archived"].includes(target) && parent && executionComplete(parent)) {
    notes.push(`Parent stays ${stageName(parent.status)}. Review its status separately.`);
  }
  return notes;
}

export function checkRequirement(id, status, rules) {
  const required = rules?.required_checks || REQUIRED_CHECKS;
  const stages = Object.entries(required).filter(([, ids]) => ids.includes(id)).map(([stage]) => stageName(stage));
  const reviews = rules?.exit_reviews?.in_progress || ["find", "risk"];
  if (required[status]?.includes(id)) return { kind: "required", hint: status === "delivering" ? "Required before archiving. Saving and closing are not blocked." : `Required in ${stageName(status)}. Saving and closing are not blocked.` };
  if (reviews.includes(id)) return { kind: "review", hint: "Optional while working; required to review when moving from In progress to Blocked or Delivering." };
  if (stages.length) return { kind: "stage", hint: `Required in ${stages.join(" / ")}; not required in the current stage.` };
  return { kind: "optional", hint: "Optional in this stage." };
}

export const stageName = (status) => COLUMNS.find((column) => column.id === status)?.name || status;
export const priorityOf = (task) => PRIORITIES.find((item) => task.priority != null && item.id === Number(task.priority)) || PRIORITIES[2];
export function kindOf(value) {
  if (value === "unclear") return "unclear";
  if (value === "at-risk") return "at-risk";
  if (value === "challenge" || value === "挑战性") return "challenge";
  if (value === "align") return "align";
  if (["wait", "hindrance", "阻碍性"].includes(value)) return "wait";
  return "normal";
}
export const stressOf = (task) => task.stress_score != null ? Number(task.stress_score) : task.control_score != null ? 10 - Number(task.control_score) : 5;
export const stressLevel = (score) => STRESS_LEVELS.find((level) => Number(score) <= level.max) || STRESS_LEVELS[3];
export const progressOf = (task) => Math.max(0, Math.min(100, Number(task.progress ?? (["delivering", "archived"].includes(task.status) ? 100 : 0)) || 0));

/** Local calendar days, not elapsed hours: DST must not change schedule pace. */
function calendarDay(value) {
  return dayNumber(value);
}
export function progressState(task, today = localDay()) {
  const actual = progressOf(task);
  const start = calendarDay(task.started_at), end = calendarDay(task.deadline), now = calendarDay(today);
  if (start == null || end == null || now == null || end <= start) return { actual, expected: null, difference: null, state: actual === 100 ? "on-track" : "neutral", hint: `Current progress: ${actual}%\nExpected progress: Not available\nDifference: Not available` };
  const expected = Math.round(Math.max(0, Math.min(1, (now - start) / (end - start))) * 100);
  const difference = actual - expected;
  const behind = actual < 100 && (now > end || actual + 5 < expected);
  const delta = difference > 0 ? `Ahead by ${difference} percentage points` : difference < 0 ? `Behind by ${-difference} percentage points` : "On schedule · 0 percentage points";
  return { actual, expected, difference, state: behind ? "behind" : "on-track", hint: `Current progress: ${actual}%\nExpected progress: ${expected}%\n${delta}${now > end && actual < 100 ? " · Overdue" : ""}` };
}

export function progressSummary({ actual, expected, difference }) {
  const delta = difference == null ? "—" : `${difference > 0 ? "+" : ""}${difference}pp`;
  return `Expected ${expected == null ? "—" : `${expected}%`} · Current ${actual}% · Δ ${delta}`;
}

export function todayStress(project) {
  const ids = todayTaskIds(project);
  const tasks = (project?.tasks || []).filter((task) => ids.has(task.id) && !["delivering", "archived"].includes(task.status));
  return stressSummary(tasks);
}

export function stressSummary(tasks = []) {
  const counts = STRESS_LEVELS.map((level) => tasks.filter((task) => stressLevel(stressOf(task)).id === level.id).length);
  const total = tasks.length, high = counts[2] + counts[3];
  return { total, high, counts, percent: total ? Math.round(high / total * 100) : null, average: total ? (tasks.reduce((sum, task) => sum + stressOf(task), 0) / total).toFixed(1) : null };
}
export function transitionTargets(status, rules) {
  const normal = rules?.normal_flow || [];
  const next = normal[normal.indexOf(status) + 1];
  const rank = (target) => status === "blocked" ? ["in_progress", "defining", "delivering", "backlog"].indexOf(target) : target === next ? 0 : target === "blocked" ? 1 : 2;
  return COLUMNS.filter((column) => rules?.transitions?.[status]?.includes(column.id)).sort((a, b) => rank(a.id) - rank(b.id));
}

export function todayBandwidth(projects = [], capacity = 6, excluding = []) {
  const omitted = new Set(excluding);
  let used = 0, missing = 0;
  for (const project of projects) {
    if (project.plate?.closed) continue;
    const ids = todayTaskIds(project), seen = new Set();
    for (const entry of project.plate?.entries || []) {
      if (!entry.active || !ids.has(entry.task_id) || omitted.has(entry.task_id) || seen.has(entry.task_id)) continue;
      seen.add(entry.task_id);
      if (typeof entry.bandwidth === "number" && Number.isFinite(entry.bandwidth) && entry.bandwidth > 0 && entry.bandwidth <= 24) used += entry.bandwidth;
      else missing++;
    }
  }
  used = Math.round(used * 1e10) / 1e10;
  return { used, capacity, remaining: Math.round((capacity - used) * 1e10) / 1e10, percent: Math.round(used / capacity * 100), missing, over: used > capacity + 1e-9 };
}

export function todayEntry(project, id) {
  return project?.plate?.entries?.find((entry) => entry.active && entry.task_id === id);
}
export const transitionAllowed = (current, target, rules) => current === target || Boolean(rules?.transitions?.[current]?.includes(target));

export function transitionHint(current, target) {
  return current === "backlog" && ["in_progress", "blocked", "delivering"].includes(target)
    ? "Move to Defining first to clarify the goal and Work agreement."
    : null;
}

export function questionsFor(status, rules) {
  return (QUESTIONS[status] || []).filter((item) => !rules || rules.check_fields?.[status]?.includes(item.id));
}

/** Preview is deliberately explanation + value only; history belongs to the editor. */
export function checkValueState(item, raw = "") {
  const text = String(raw ?? "").trim();
  let error = "";
  if (text && item.options && !item.options.some(([id]) => id === text)) error = "Choose one of the listed answers.";
  if (text && item.type === "date") {
    const date = new Date(`${text}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000") || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) error = "Enter a valid date (YYYY-MM-DD).";
  }
  return { text, filled: Boolean(text) && !error, valid: !error, error };
}

export function checkState(item, raw, status, rules) {
  const value = checkValueState(item, raw);
  const requirement = checkRequirement(item.id, status, rules);
  const missing = requirement.kind === "required" && !value.text;
  return { ...value, requirement, missing, attention: missing || !value.valid,
    message: value.error || (missing ? `Required in ${stageName(status)}.` : "") };
}

/** Special statuses suspend the normal stage, rather than extending its order. */
export function detailStage(task, rules) {
  const normal = (rules?.normal_flow || ["backlog", "defining", "in_progress", "delivering"]).filter((stage) => !["blocked", "archived"].includes(stage));
  if (normal.includes(task.status)) return task.status;
  let status = task.status;
  // Status history is stored newest first. Follow the latest transition chain,
  // not the furthest stage ever reached (a task may have moved backwards).
  for (const row of task.action_log || []) {
    if (row.field_name !== "status" || row.new_state !== status) continue;
    status = row.origin_state;
    if (normal.includes(status)) return status;
  }
  // Legacy archives could only be entered from Delivering; a Blocked task
  // without history has no reliable source stage. Do not invent one.
  return task.status === "archived" ? "delivering" : null;
}

export function detailCheckRequirement(id, task, rules) {
  if (AGREEMENT_FIELDS.includes(id)) return { kind: "required", hint: "" };
  const normal = (rules?.normal_flow || ["backlog", "defining", "in_progress", "delivering"]).filter((stage) => !["blocked", "archived"].includes(stage));
  const stage = detailStage(task, rules);
  const owner = normal.find((candidate) => questionsFor(candidate, rules).some((item) => item.id === id));
  if (owner && stage && (normal.indexOf(owner) < normal.indexOf(stage) || task.status === "archived" && owner === stage)) {
    return { kind: "required", hint: `Missing answer from ${stageName(owner)}. Saving and closing are not blocked.` };
  }
  if (task.status === "blocked" && owner === stage) return checkRequirement(id, stage, rules);
  return checkRequirement(id, task.status, rules);
}

/** Detail-only cumulative guidance; card checks and movement gates stay separate. */
export function detailCheckState(item, raw, task, rules) {
  const value = checkValueState(item, raw);
  const requirement = detailCheckRequirement(item.id, task, rules);
  const missing = requirement.kind === "required" && !value.text;
  return { ...value, requirement, missing, attention: missing || !value.valid,
    message: value.error || (missing ? requirement.hint : "") };
}

export function checkPreview(item, raw = "") {
  const { text, filled } = checkValueState(item, raw);
  const value = item.options?.find(([id]) => id === text)?.[1] || text || "Not answered";
  return { filled, value, tooltip: `${item.label} · ${item.hint}\n${value}` };
}

export function moveQuestions(task, target, rules, settings = {}) {
  if (task.status === target || settings.gate_mode === "hover") return [];
  const normal = rules?.normal_flow || [];
  const returning = task.status === "blocked" && ["backlog", "defining", "in_progress"].includes(target)
    || normal.includes(task.status) && normal.includes(target) && normal.indexOf(target) < normal.indexOf(task.status);
  if (returning) return [];
  let groups = ["backlog", "defining"].includes(task.status) ? [task.status, target] : [target];
  if (target === "delivering") groups = [];
  if (task.status === "delivering" && target === "archived") groups = ["delivering"];
  const required = rules?.required_checks || REQUIRED_CHECKS;
  const missing = groups.flatMap((status) => questionsFor(status, rules).filter((item) => required[status]?.includes(item.id))).filter((item) => !checkValueState(item, task.checks?.[item.id]).filled);
  // Review findings and risks at the exit, even if notes were written earlier.
  const reviews = task.status === "in_progress" && ["blocked", "delivering"].includes(target) ? rules?.exit_reviews?.in_progress || ["find", "risk"] : [];
  return [...questionsFor(task.status, rules).filter((item) => reviews.includes(item.id)), ...missing];
}

export function questionField(item, value = "", { required = false, history = null, compact = false } = {}) {
  const head = el("span", { class: "question-head", ...(compact ? { title: item.hint } : {}) }, [el("span", { class: "question-key" }, [item.label]), el("span", { class: "field-hint", hidden: compact }, [item.hint])]);
  if (required) head.querySelector(".question-key").append(el("span", { class: "required-star", "aria-hidden": "true" }, [" *"]));
  if (history) {
    const button = el("button", { class: "field-history-button", type: "button", "aria-label": `${item.label} history` }, ["History"]);
    button.addEventListener("click", (event) => { event.preventDefault(); history(item.id); });
    head.append(button);
  }
  const attrs = { name: `check-${item.id}`, "data-check": item.id, required, "aria-label": `${item.label}: ${item.hint}` };
  let input;
  if (item.options) {
    const options = item.options.map(([id, label]) => ({ id, label }));
    if (!required && item.id !== "class") options.push({ id: "", label: "Not answered" });
    return choiceField(head, attrs.name, options, value, { inputAttrs: { "data-check": item.id, required }, groupLabel: item.label });
  }
  else if (item.id === "who") input = el("input", { ...attrs, type: "text", value, maxlength: 4000, placeholder: "Who is responsible?" });
  else if (item.type === "date") input = el("input", { ...attrs, type: "date", value });
  else input = el("textarea", { ...attrs, rows: 2, maxlength: 4000, placeholder: "A short answer is enough." }, [value]);
  return el("label", {}, [head, input]);
}

export function readChecks(form) {
  return Object.fromEntries([...form.querySelectorAll("[data-check]")].filter((input) => input.type !== "radio" || input.checked).map((input) => [input.dataset.check, input.value.trim()]));
}

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function formatDay(value) {
  if (!value) return "";
  const [year, month, day] = String(value).slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return String(value);
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(new Date(year, month - 1, day));
}
export const overdue = (task, today = localDay()) => Boolean(task.deadline && task.deadline < today && !["delivering", "archived"].includes(task.status));

export function sortTasks(tasks, status) {
  return [...tasks].sort((a, b) => {
    const ao = Number.isInteger(a.sort_order), bo = Number.isInteger(b.sort_order);
    if (ao || bo) return ao && bo ? a.sort_order - b.sort_order : ao ? -1 : 1;
    if (["delivering", "archived"].includes(status)) return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    return priorityOf(a).id - priorityOf(b).id || stressOf(b) - stressOf(a) || String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });
}

export function hasTaskFilters(filters = {}) {
  return Object.values(filters).some((value) => String(value ?? "").trim());
}

export const filterValues = (value) => Array.isArray(value) ? value : value ? [value] : [];

export function visibleTaskIds(tasks, { query = "", priority = "", stress = "", attention = "", scope = "", stakeholder = "", scene = "", role = "" } = {}, { includeParents = true } = {}) {
  const term = query.trim().toLocaleLowerCase();
  const people = filterValues(stakeholder), scenes = filterValues(scene), roles = filterValues(role);
  const visible = new Set();
  for (const task of tasks) {
    const links = task.stakeholders || [];
    const text = [task.title, task.description, task.block_reason, task.ticket_url, ...Object.values(task.checks || {}), ...links.map((link) => link.reason)].join(" ").toLocaleLowerCase();
    if (term && !text.includes(term) || priority && priorityOf(task).id !== Number(priority)) continue;
    if (stress && (stress === "high-plus" ? stressOf(task) < 6 : stressLevel(stressOf(task)).id !== stress)) continue;
    if (attention && kindOf(task.stress_type) !== attention) continue;
    if (!matchesScopeFilter(task, scope)) continue;
    if (people.length && !(people.includes("unassigned") && !links.length) && !links.some((link) => people.includes(link.stakeholder_id) && (!roles.length || roles.includes(link.role)))) continue;
    if (roles.length && !links.some((link) => (!people.length || people.includes(link.stakeholder_id)) && roles.includes(link.role))) continue;
    if (scenes.length && !(scenes.includes("unassigned") && !(task.scene_ids || []).length) && !(task.scene_ids || []).some((id) => scenes.includes(id))) continue;
    visible.add(task.id);
    if (includeParents && task.parent_id) visible.add(task.parent_id);
  }
  return visible;
}

export function todayTaskIds(project) {
  const tasks = new Map((project?.tasks || []).map((task) => [task.id, task]));
  const ids = new Set();
  for (const entry of project?.plate?.entries || []) {
    const task = tasks.get(entry.task_id);
    if (!entry.active || !task || task.status === "archived" || ids.has(task.id) || ids.has(task.parent_id) || [...ids].some((id) => tasks.get(id).parent_id === task.id)) continue;
    ids.add(task.id);
  }
  return ids;
}

export function todayRelated(project, task) {
  const ids = todayTaskIds(project);
  return (project?.tasks || []).filter((item) => ids.has(item.id) && (item.id === task.parent_id || item.parent_id === task.id));
}

export function fieldName(key) {
  const legacy = { keep: "Value (formerly Keep)", finish: "Criteria (formerly Done)", time: "Time (legacy)", check: "Check (legacy)", sent: "Sent (legacy)", estimate_hours: "Estimated effort" };
  if (legacy[key]) return legacy[key];
  const question = Object.values(QUESTIONS).flat().find((item) => item.id === key);
  const names = { stakeholders: "Stakeholders", scene_ids: "Meeting scenes", title: "Title", description: "Notes", priority: "Priority", progress: "Progress", stress_type: "Attention", stress_score: "Stress", started_at: "Start date", deadline: "Due date", ticket_url: "Ticket", status: "Status", parent_id: "Parent", change: "Scope change", trade: "Trade-off", confirm: "Approval" };
  return question?.label || names[key] || key;
}
