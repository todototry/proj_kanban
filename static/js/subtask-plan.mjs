import { improveWholeTask, loadAiSettings, planSubtasks } from "./ai-api.mjs";
import { buildTaskImproveRequest, taskPayloadFields } from "./task-enrich.mjs";
import { el } from "./ui.mjs";
import { stageName } from "./workflow.mjs";

export const SUBTASK_DEFINITION_FIELDS = [
  "title", "description", "checks.pain", "checks.value", "checks.scope",
  "checks.deliverable", "checks.criteria", "checks.who",
];
export const SUBTASK_CHECK_KEYS = ["pain", "value", "scope", "deliverable", "criteria", "approach"];

const FIELD_LABELS = {
  title: "Title", description: "Description", attention_note: "Attention note",
  "checks.pain": "Pain", "checks.value": "Value", "checks.scope": "Scope",
  "checks.deliverable": "Deliverable", "checks.criteria": "Criteria", "checks.who": "Who",
  "checks.ship": "Ship", "checks.approach": "Approach", "checks.find": "Find",
  "checks.risk": "Risk", "checks.stuck": "Stuck", "checks.wait": "Dependency",
  "checks.verify": "Verify", "checks.fit": "Fit", "checks.next": "Next",
};
const FIELD_LIMITS = { title: 200, description: 4000, attention_note: 500 };
const KIND_LABEL = { wording: "Wording only", evidence: "Makes evidence explicit", proposal: "New requirement — review" };

const labelOf = (field) => FIELD_LABELS[field] || field;
const limitOf = (field) => FIELD_LIMITS[field] || 4000;

export function buildSubtaskPlanRequest({ requestId, taskId, taskContext, projectTitle = "", related = [] }) {
  return {
    schema_version: 1,
    request_id: requestId,
    task_id: taskId,
    task: taskPayloadFields(taskContext),
    context: {
      project_title: String(projectTitle ?? ""),
      related: (related || []).map((item) => ({ title: String(item.title ?? ""), status: item.status, relation: item.relation })),
    },
  };
}

export function contextSnapshotKey(context) {
  const checks = Object.fromEntries(
    Object.entries(context?.checks || {})
      .map(([key, value]) => [key, String(value ?? "")])
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  return JSON.stringify({
    status: context?.status || "",
    title: String(context?.title ?? ""),
    description: String(context?.description ?? ""),
    attention_action: context?.attention_action || "none",
    attention_note: String(context?.attention_note ?? ""),
    checks,
  });
}

function fieldValue(context, field) {
  if (field === "title") return String(context?.title ?? "");
  if (field === "description") return String(context?.description ?? "");
  if (field === "attention_note") return String(context?.attention_note ?? "");
  if (field?.startsWith("checks.")) return String(context?.checks?.[field.slice("checks.".length)] ?? "");
  return "";
}

/** Normalize a subtask plan response; reject mismatched envelopes and malformed plans. */
export function normalizeSubtaskPlanResponse(response, { requestId, taskId }) {
  if (!response || response.request_id !== requestId || response.task_id !== taskId) {
    throw new Error("The AI response did not match this task request.");
  }
  if (!["needs_definition", "ready"].includes(response.status)) {
    throw new Error("The AI returned an unexpected subtask plan.");
  }
  const gaps = (Array.isArray(response.gaps) ? response.gaps : [])
    .filter((item) => item && typeof item.field === "string" && SUBTASK_DEFINITION_FIELDS.includes(item.field))
    .map((item) => ({ field: item.field, note: typeof item.note === "string" ? item.note : "" }));
  const subtasks = (Array.isArray(response.subtasks) ? response.subtasks : [])
    .filter((item) => item && typeof item.title === "string" && item.title.trim())
    .map((item) => {
      const checks = {};
      for (const [rawKey, rawValue] of Object.entries(item.checks && typeof item.checks === "object" ? item.checks : {})) {
        const key = rawKey.replace(/^checks\./, "");
        if (!SUBTASK_CHECK_KEYS.includes(key) || typeof rawValue !== "string") continue;
        const value = rawValue.trim();
        if (value) checks[key] = value;
      }
      return {
        title: item.title.trim().slice(0, 200),
        description: typeof item.description === "string" ? item.description.trim().slice(0, 4000) : "",
        checks,
        rationale: typeof item.rationale === "string" ? item.rationale.trim() : "",
      };
    })
    .filter((item) => item.title);
  return {
    status: response.status,
    summary: typeof response.summary === "string" ? response.summary : "",
    gaps: response.status === "needs_definition" ? gaps : [],
    questions: (Array.isArray(response.questions) ? response.questions : []).filter((item) => typeof item === "string" && item.trim()),
    subtasks: response.status === "ready" ? subtasks : [],
    warnings: (Array.isArray(response.warnings) ? response.warnings : []).filter((item) => typeof item === "string" && item.trim()),
  };
}

/** Subtask planning dialog: definition check, optional field completion, then reviewed one-level creation. */
export function createSubtaskPlanPopup({
  taskId, projectTitle, getContext, getRelated, applyFields, createSubtasks, isActive,
  openAiSettings = () => {},
  loadSettings = loadAiSettings,
  generateTask = improveWholeTask,
  generatePlan = planSubtasks,
}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("subtask-plan-dialog"), titleNode = $("subtask-plan-title");
  const closeButton = $("subtask-plan-close"), doneButton = $("subtask-plan-done");
  const statusNode = $("subtask-plan-status"), errorNode = $("subtask-plan-error");
  const setup = $("subtask-plan-setup"), setupText = $("subtask-plan-setup-text");
  const questionsHost = $("subtask-plan-questions"), preview = $("subtask-plan-preview");
  const summaryHost = $("subtask-plan-summary"), existingNode = $("subtask-plan-existing");
  const definitionSection = $("subtask-plan-definition"), gapsHost = $("subtask-plan-gaps");
  const fieldSelect = $("subtask-plan-fields"), fieldGrid = $("subtask-plan-field-grid");
  const suggestionsHost = $("subtask-plan-suggestions"), subtasksHost = $("subtask-plan-subtasks");
  const warningNode = $("subtask-plan-warning");
  const openSettingsButton = $("subtask-plan-open-settings");
  const improveButton = $("subtask-plan-improve"), applyButton = $("subtask-plan-apply");
  const recheckButton = $("subtask-plan-recheck"), regenerateButton = $("subtask-plan-regenerate");
  const createButton = $("subtask-plan-create");
  const listeners = new AbortController();
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal: listeners.signal });

  let projection = null, settingsLoaded = false, busy = false, applying = false, creating = false, disposed = false;
  let sequence = 0, requestController = null;
  let state = "idle", errorMessage = "", notice = "";
  let planResult = null;
  let selectedDefinitionFields = new Set();
  let suggestions = [];
  let subtasks = [];
  let questions = [], warnings = [];
  let plannedContextKey = null;
  let suggestionRefs = new Map(), subtaskRefs = new Map();

  function setupProblem() {
    if (!settingsLoaded) return "Loading AI settings…";
    if (!projection) return "AI settings could not be loaded. Open AI settings and try again.";
    if (projection.config_error && !projection.configured) return projection.config_error;
    if (!projection.configured) return "AI is not configured yet. Click ✨ in the top bar to add a loopback endpoint.";
    return "";
  }

  const locked = () => busy || applying || creating;

  function renderFooter() {
    const problem = setupProblem();
    const ready = planResult?.status === "ready";
    const needs = planResult?.status === "needs_definition";
    openSettingsButton.hidden = !(problem && settingsLoaded);
    improveButton.hidden = !needs || Boolean(problem);
    improveButton.disabled = locked() || !selectedDefinitionFields.size;
    const selectedSuggestions = suggestions.filter((row) => row.selected && !row.applied);
    applyButton.hidden = !needs || !suggestions.length || Boolean(problem);
    applyButton.disabled = locked() || !selectedSuggestions.length;
    recheckButton.hidden = !needs || Boolean(problem);
    recheckButton.disabled = locked();
    regenerateButton.hidden = !ready || Boolean(problem);
    regenerateButton.disabled = locked();
    createButton.hidden = !ready || !subtasks.length || Boolean(problem);
    createButton.disabled = locked() || !subtasks.some((row) => row.selected);
    doneButton.disabled = applying || creating;
    closeButton.disabled = applying || creating;
    if (problem) statusNode.textContent = state === "loading" ? "Loading AI settings…" : "";
    else if (state === "generating") statusNode.textContent = "Checking task definition and planning subtasks…";
    else if (state === "improving") statusNode.textContent = "Improving selected definition fields…";
    else if (state === "applying") statusNode.textContent = "Applying selected fields to draft and saving…";
    else if (state === "creating") statusNode.textContent = "Creating selected subtasks…";
    else statusNode.textContent = notice;
    statusNode.hidden = !statusNode.textContent;
  }

  function renderQuestions() {
    questionsHost.replaceChildren();
    questionsHost.hidden = !questions.length;
    if (!questions.length) return;
    questionsHost.append(el("h4", {}, ["Questions for you"]), el("ul", {}, questions.map((question) => el("li", {}, [question]))));
  }

  function renderSummary() {
    summaryHost.replaceChildren();
    if (!planResult) return;
    if (planResult.summary) summaryHost.append(el("p", { class: "ai-main-issue" }, [planResult.summary]));
    if (planResult.status === "ready" && !subtasks.length) {
      summaryHost.append(el("p", { class: "ai-no-change" }, ["No subtask split suggested."]));
    }
    const children = (getRelated() || []).filter((item) => item.relation === "child");
    existingNode.hidden = !children.length;
    existingNode.textContent = children.length
      ? `Existing subtasks: ${children.map((child) => `${child.title} (${stageName(child.status)})`).join(", ")}`
      : "";
  }

  function renderGaps() {
    gapsHost.replaceChildren();
    const gaps = planResult?.status === "needs_definition" ? planResult.gaps : [];
    gapsHost.hidden = !gaps.length;
    if (!gaps.length) return;
    gapsHost.append(
      el("strong", {}, ["Definition gaps"]),
      el("ul", {}, gaps.map((gap) => el("li", {}, [`${labelOf(gap.field)}: ${gap.note || "Needs clarification."}`]))),
    );
  }

  function renderDefinitionFields() {
    const show = planResult?.status === "needs_definition";
    definitionSection.hidden = !show;
    if (!show) return;
    fieldGrid.replaceChildren();
    const legend = fieldSelect.querySelector("legend");
    if (legend) legend.textContent = `Fields to complete (${selectedDefinitionFields.size} selected)`;
    for (const field of SUBTASK_DEFINITION_FIELDS) {
      const checkbox = el("input", { type: "checkbox", value: field, "data-subtask-field": field, checked: selectedDefinitionFields.has(field) });
      checkbox.disabled = locked();
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedDefinitionFields.add(field); else selectedDefinitionFields.delete(field);
        if (legend) legend.textContent = `Fields to complete (${selectedDefinitionFields.size} selected)`;
        renderFooter();
      });
      fieldGrid.append(el("label", { class: "checkbox-field" }, [checkbox, el("span", {}, [labelOf(field)])]));
    }
  }

  function renderSuggestions() {
    suggestionsHost.replaceChildren();
    suggestionRefs = new Map();
    suggestionsHost.hidden = !suggestions.length;
    for (const row of suggestions) {
      const label = labelOf(row.field);
      const checkbox = el("input", { type: "checkbox", checked: row.selected, "data-apply-field": row.field, "aria-label": `Apply ${label} suggestion` });
      checkbox.disabled = locked() || row.applied;
      checkbox.addEventListener("change", () => { row.selected = checkbox.checked; renderFooter(); });
      const afterInput = el("textarea", { class: "subtask-plan-suggestion", maxlength: limitOf(row.field), "aria-label": `Suggested ${label}` }, [row.after]);
      afterInput.disabled = locked() || row.applied;
      afterInput.addEventListener("input", () => { row.after = afterInput.value; renderFooter(); });
      const before = el("div", { class: "ai-before", tabindex: "0", "aria-label": `Current ${label}` }, [row.before || "Not answered"]);
      const node = el("div", { class: `ai-change-row${row.applied ? " is-applied" : ""}`, "data-apply-field-row": row.field }, [
        el("div", { class: "ai-change-head" }, [
          el("label", { class: "checkbox-field subtask-plan-suggestion-head" }, [checkbox, el("strong", {}, [label])]),
          el("span", { class: "ai-kind" }, [row.applied ? "Applied" : (KIND_LABEL[row.kind] || "Review")]),
        ]),
        el("div", { class: "ai-diff" }, [
          el("div", { class: "ai-side" }, [el("span", { class: "field-hint" }, ["Current"]), before]),
          el("div", { class: "ai-side ai-suggested-side" }, [
            el("span", { class: "field-hint" }, ["Suggested"]),
            afterInput,
          ]),
        ]),
        el("p", { class: "field-hint" }, [row.reason || "Review this suggestion."]),
      ]);
      suggestionsHost.append(node);
      suggestionRefs.set(row.field, { checkbox, afterInput, node });
    }
  }

  function renderSubtasks() {
    subtasksHost.replaceChildren();
    subtaskRefs = new Map();
    const show = planResult?.status === "ready";
    subtasksHost.hidden = !show;
    if (!show) return;
    subtasks.forEach((draft, index) => {
      const checkbox = el("input", { type: "checkbox", checked: draft.selected, "data-create-subtask": String(index), "aria-label": `Create subtask ${index + 1}` });
      checkbox.disabled = locked();
      checkbox.addEventListener("change", () => { draft.selected = checkbox.checked; renderFooter(); });
      const titleInput = el("input", { class: "subtask-plan-item-title", type: "text", maxlength: 200, value: draft.title, "aria-label": `Subtask ${index + 1} title`, placeholder: "Subtask title" });
      titleInput.disabled = locked();
      titleInput.addEventListener("input", () => { draft.title = titleInput.value; renderFooter(); });
      const fieldLabel = (field) => {
        const label = el("label", {}, [labelOf(field)]);
        return label;
      };
      const description = el("textarea", { rows: 2, maxlength: 4000, "aria-label": `Subtask ${index + 1} notes`, placeholder: "Context, notes or next small step…" }, [draft.description]);
      description.disabled = locked();
      description.addEventListener("input", () => { draft.description = description.value; });
      const descriptionLabel = fieldLabel("description");
      descriptionLabel.append(description);
      const detailsChildren = [el("summary", {}, ["Definition fields"]), descriptionLabel];
      const details = el("details", { class: "subtask-plan-fields" }, detailsChildren);
      for (const key of SUBTASK_CHECK_KEYS) {
        if (!(key in draft.checks)) continue;
        const field = `checks.${key}`;
        const textarea = el("textarea", { rows: 2, maxlength: 4000, "aria-label": `Subtask ${index + 1} ${labelOf(field)}` }, [draft.checks[key]]);
        textarea.disabled = locked();
        textarea.addEventListener("input", () => { draft.checks[key] = textarea.value; });
        const label = fieldLabel(field);
        label.append(textarea);
        details.append(label);
      }
      const node = el("div", { class: "ai-change-row subtask-plan-item", "data-subtask-index": String(index) }, [
        el("div", { class: "subtask-plan-item-head" }, [checkbox, titleInput]),
        ...(draft.rationale ? [el("p", { class: "field-hint" }, [draft.rationale])] : []),
        ...(Object.keys(draft.checks).length || draft.description !== "" ? [details] : []),
      ]);
      subtasksHost.append(node);
      subtaskRefs.set(String(index), { checkbox, titleInput, node });
    });
  }

  function render() {
    titleNode.textContent = "Plan subtasks";
    const problem = setupProblem();
    setup.hidden = !problem;
    if (problem) setupText.textContent = problem;
    errorNode.textContent = errorMessage;
    errorNode.hidden = !errorMessage;
    renderQuestions();
    preview.hidden = !planResult;
    renderSummary();
    renderGaps();
    renderDefinitionFields();
    renderSuggestions();
    renderSubtasks();
    warningNode.hidden = !warnings.length;
    warningNode.textContent = warnings.join(" ");
    renderFooter();
  }

  function resetState() {
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false; creating = false; state = "idle";
    errorMessage = ""; notice = "";
    planResult = null;
    selectedDefinitionFields = new Set();
    suggestions = []; subtasks = []; questions = []; warnings = [];
    plannedContextKey = null;
    suggestionRefs = new Map(); subtaskRefs = new Map();
    preview.hidden = true;
    summaryHost.replaceChildren();
    questionsHost.replaceChildren();
    gapsHost.replaceChildren();
    fieldGrid.replaceChildren();
    suggestionsHost.replaceChildren();
    subtasksHost.replaceChildren();
    errorNode.textContent = "";
    errorNode.hidden = true;
    warningNode.hidden = true;
    errorMessage = "";
  }

  async function runPlan() {
    if (busy || applying || creating || disposed) return;
    if (setupProblem()) { render(); return; }
    const context = getContext();
    const related = typeof getRelated === "function" ? getRelated() : [];
    const requestId = globalThis.crypto.randomUUID();
    const payload = buildSubtaskPlanRequest({ requestId, taskId, taskContext: context, projectTitle, related });
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "generating"; errorMessage = ""; notice = "";
    planResult = null; suggestions = []; subtasks = []; questions = []; warnings = [];
    selectedDefinitionFields = new Set();
    plannedContextKey = null;
    render();
    try {
      const response = await generatePlan(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      const normalized = normalizeSubtaskPlanResponse(response, { requestId, taskId });
      planResult = { status: normalized.status, summary: normalized.summary, gaps: normalized.gaps };
      subtasks = normalized.subtasks.map((item) => ({ ...item, selected: true, checks: { ...item.checks } }));
      questions = normalized.questions;
      warnings = normalized.warnings;
      if (normalized.status === "needs_definition") {
        selectedDefinitionFields = new Set(normalized.gaps.map((gap) => gap.field));
      }
      plannedContextKey = contextSnapshotKey(context);
      state = "preview";
      notice = normalized.status === "needs_definition"
        ? "Clarify the definition first; then check and plan subtasks."
        : subtasks.length
          ? `Proposed ${subtasks.length} subtask${subtasks.length === 1 ? "" : "s"}. Review and create selected.`
          : "No useful subtask split suggested.";
    } catch (error) {
      if (disposed || active !== sequence) return;
      state = "failed";
      errorMessage = error?.message || String(error);
    } finally {
      if (!disposed && active === sequence) {
        busy = false; requestController = null;
        render();
      }
    }
  }

  async function improveSelectedFields() {
    if (busy || applying || creating || disposed) return;
    if (setupProblem()) { render(); return; }
    const targets = SUBTASK_DEFINITION_FIELDS.filter((field) => selectedDefinitionFields.has(field));
    if (!targets.length) {
      errorMessage = "Select at least one definition field to improve.";
      render();
      return;
    }
    const context = getContext();
    const related = typeof getRelated === "function" ? getRelated() : [];
    const requestId = globalThis.crypto.randomUUID();
    const payload = buildTaskImproveRequest({
      requestId, taskId, taskContext: context, projectTitle, related,
      refinement: "", targets, previousChanges: [],
    });
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "improving"; errorMessage = ""; notice = "";
    render();
    try {
      const response = await generateTask(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      if (!response || response.request_id !== requestId || response.task_id !== taskId || !Array.isArray(response.changes)) {
        throw new Error("The AI returned an unexpected field review.");
      }
      const seen = new Set();
      const rows = [];
      for (const change of response.changes) {
        if (!change || typeof change.field !== "string") continue;
        if (!targets.includes(change.field) || !SUBTASK_DEFINITION_FIELDS.includes(change.field) || seen.has(change.field)) continue;
        const after = typeof change.after === "string" ? change.after.trim() : "";
        if (!after || after.length > limitOf(change.field)) continue;
        seen.add(change.field);
        rows.push({
          field: change.field,
          before: typeof change.before === "string" ? change.before : fieldValue(context, change.field),
          after,
          reason: typeof change.reason === "string" ? change.reason : "",
          kind: change.kind || "wording",
          selected: true,
          applied: false,
        });
      }
      suggestions = rows;
      questions = (Array.isArray(response.questions) ? response.questions : []).filter((item) => typeof item === "string" && item.trim());
      warnings = (Array.isArray(response.warnings) ? response.warnings : []).filter((item) => typeof item === "string" && item.trim());
      state = "preview";
      notice = rows.length
        ? "Select and edit suggestions to apply, then check the definition and plan subtasks again."
        : "No useful definition changes suggested.";
    } catch (error) {
      if (disposed || active !== sequence) return;
      state = "failed";
      errorMessage = error?.message || String(error);
    } finally {
      if (!disposed && active === sequence) {
        busy = false; requestController = null;
        render();
      }
    }
  }

  async function applySelectedSuggestions() {
    if (busy || applying || creating || disposed) return;
    const rows = suggestions.filter((row) => row.selected && !row.applied);
    if (!rows.length) return;
    const context = getContext();
    const updates = {}, expected = {};
    for (const row of rows) {
      const label = labelOf(row.field);
      const value = String(row.after ?? "").trim();
      if (!value) { errorMessage = `The suggestion for ${label} cannot be empty.`; render(); return; }
      if (value.length > limitOf(row.field)) {
        errorMessage = `${label} must be ${limitOf(row.field).toLocaleString()} characters or fewer.`;
        render();
        return;
      }
      if (fieldValue(context, row.field) !== String(row.before ?? "")) {
        errorMessage = "A selected field changed after generation. Regenerate before applying.";
        render();
        return;
      }
      updates[row.field] = value;
      expected[row.field] = row.before;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields(updates, expected);
      if (disposed) return;
      for (const row of rows) row.applied = true;
      state = "preview";
      notice = `Applied ${rows.length} field suggestion${rows.length === 1 ? "" : "s"} to the draft and saved. Check the definition and plan subtasks when ready.`;
    } catch (error) {
      if (disposed) return;
      if (error?.valuesApplied) {
        for (const row of rows) row.applied = true;
        state = "save_failed";
        errorMessage = "Applied to draft, but saving failed. Your draft is still here; close this dialog and use Retry.";
      } else {
        state = "failed";
        errorMessage = error?.message || "The selected field suggestions could not be applied.";
      }
    } finally {
      applying = false; busy = false;
      if (!disposed && dialog.open) render();
    }
  }

  async function createSelectedSubtasks() {
    if (busy || applying || creating || disposed) return;
    const rows = subtasks.filter((row) => row.selected);
    if (!rows.length) return;
    const prepared = [];
    for (const [index, row] of rows.entries()) {
      const title = String(row.title ?? "").trim();
      if (!title) {
        errorMessage = `Subtask ${index + 1} needs a title.`;
        render();
        return;
      }
      if (title.length > 200) {
        errorMessage = `Subtask ${index + 1} title must be 200 characters or fewer.`;
        render();
        return;
      }
      const description = String(row.description ?? "").trim();
      if (description.length > 4000) {
        errorMessage = `Subtask ${index + 1} notes must be 4,000 characters or fewer.`;
        render();
        return;
      }
      const checks = {};
      for (const [key, raw] of Object.entries(row.checks || {})) {
        if (!SUBTASK_CHECK_KEYS.includes(key)) continue;
        const value = String(raw ?? "").trim();
        if (!value) continue;
        if (value.length > 4000) {
          errorMessage = `Subtask ${index + 1} ${labelOf(`checks.${key}`)} must be 4,000 characters or fewer.`;
          render();
          return;
        }
        checks[key] = value;
      }
      prepared.push({ title, description, checks });
    }
    if (plannedContextKey !== contextSnapshotKey(getContext())) {
      errorMessage = "The task changed after planning. Regenerate the plan before creating subtasks.";
      render();
      return;
    }
    creating = true; busy = true; state = "creating"; errorMessage = ""; notice = "";
    render();
    try {
      await createSubtasks(prepared);
      if (disposed) return;
      if (dialog.open) dialog.close();
    } catch (error) {
      if (disposed) return;
      state = "failed";
      errorMessage = error?.message || "The subtasks could not be created.";
    } finally {
      creating = false; busy = false;
      if (!disposed && dialog.open) render();
    }
  }

  async function loadSettingsAndMaybePlan({ autoGenerate = true, guideSetup = false } = {}) {
    state = "loading"; errorMessage = ""; notice = "";
    render();
    try {
      projection = await loadSettings();
      settingsLoaded = true;
    } catch (error) {
      settingsLoaded = true; projection = null;
      state = "failed";
      errorMessage = error?.message || String(error);
      render();
      return;
    }
    if (disposed || !dialog.open) return;
    if (autoGenerate && projection?.configured) await runPlan();
    else {
      state = "idle"; render();
      if (guideSetup && setupProblem()) openAiSettings();
    }
  }

  async function refreshSettings() {
    if (disposed || !dialog.open) return;
    try {
      projection = await loadSettings();
      settingsLoaded = true;
    } catch (error) {
      settingsLoaded = true; projection = null; state = "failed";
      errorMessage = error?.message || String(error);
      render();
      return;
    }
    if (projection?.configured && !locked() && !planResult && !suggestions.length) await runPlan();
    else render();
  }

  function close() {
    if (applying || creating) return;
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false;
    if (dialog.open) dialog.close();
  }

  listen(closeButton, "click", close);
  listen(doneButton, "click", close);
  listen(openSettingsButton, "click", () => openAiSettings());
  listen(improveButton, "click", () => improveSelectedFields());
  listen(applyButton, "click", () => applySelectedSuggestions());
  listen(recheckButton, "click", () => runPlan());
  listen(regenerateButton, "click", () => runPlan());
  listen(createButton, "click", () => createSelectedSubtasks());
  listen(dialog, "cancel", (event) => { event.preventDefault(); close(); });

  async function open() {
    if (disposed) return;
    resetState();
    render();
    if (!dialog.open) dialog.showModal();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (disposed) return;
    await loadSettingsAndMaybePlan({ autoGenerate: true, guideSetup: true });
  }

  function dispose() {
    disposed = true;
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false; creating = false;
    listeners.abort();
    if (dialog.open) dialog.close();
  }

  return { open, close, dispose, refreshSettings, cancelGeneration: close };
}
