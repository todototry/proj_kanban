import { loadAiSettings, planSubtasks } from "./ai-api.mjs";
import { taskPayloadFields, relatedContextPayload } from "./task-enrich.mjs";
import { el } from "./ui.mjs";
import { stageName } from "./workflow.mjs";

export const SUBTASK_DEFINITION_FIELDS = [
  "title", "description", "checks.pain", "checks.value", "checks.scope",
  "checks.deliverable", "checks.criteria", "checks.who",
];
export const SUBTASK_CHECK_KEYS = ["pain", "value", "scope", "deliverable", "criteria", "approach"];
export const SUBTASK_PLAN_LIMITS = {
  maxGaps: SUBTASK_DEFINITION_FIELDS.length,
  maxQuestions: 3,
  maxSubtasks: 6,
  summary: 160,
  note: 240,
  question: 160,
  rationale: 240,
  draft: 240,
};

const FIELD_LABELS = {
  title: "Title", description: "Description", attention_note: "Attention note",
  "checks.pain": "Pain", "checks.value": "Value", "checks.scope": "Scope",
  "checks.deliverable": "Deliverable", "checks.criteria": "Criteria", "checks.who": "Who",
  "checks.ship": "Ship", "checks.approach": "Approach", "checks.find": "Find",
  "checks.risk": "Risk", "checks.stuck": "Stuck", "checks.wait": "Dependency",
  "checks.verify": "Verify", "checks.fit": "Fit", "checks.next": "Next",
};
const FIELD_LIMITS = { title: 200, description: 4000, attention_note: 500 };

const labelOf = (field) => FIELD_LABELS[field] || field;
const limitOf = (field) => FIELD_LIMITS[field] || 4000;
const collapseText = (value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
const truncateText = (text, max) => (text.length > max ? text.slice(0, max).trimEnd() : text);
const cleanText = (value, max) => truncateText(collapseText(value), max);
const cleanSentence = (value, max) => {
  const text = collapseText(value);
  const first = text.split(/(?<=[.!?])\s+|(?<=[。！？])/, 1)[0].trim();
  return truncateText(first, max);
};

export function buildSubtaskPlanRequest({ requestId, taskId, taskContext, projectTitle = "", related = [] }) {
  return {
    schema_version: 1,
    request_id: requestId,
    task_id: taskId,
    task: taskPayloadFields(taskContext),
    context: {
      project_title: String(projectTitle ?? ""),
      related: relatedContextPayload(related),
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

/** Normalize a subtask plan response and enforce the information budget. */
export function normalizeSubtaskPlanResponse(response, { requestId, taskId }) {
  if (!response || response.request_id !== requestId || response.task_id !== taskId) {
    throw new Error("The AI response did not match this task request.");
  }
  if (!["needs_definition", "ready"].includes(response.status)) {
    throw new Error("The AI returned an unexpected subtask plan.");
  }
  const seenGaps = new Set();
  const gaps = (Array.isArray(response.gaps) ? response.gaps : [])
    .filter((item) => {
      if (!item || typeof item.field !== "string" || !SUBTASK_DEFINITION_FIELDS.includes(item.field)) return false;
      if (seenGaps.has(item.field) || seenGaps.size >= SUBTASK_PLAN_LIMITS.maxGaps) return false;
      seenGaps.add(item.field);
      return true;
    })
    .map((item) => ({
      field: item.field,
      note: cleanText(item.note, SUBTASK_PLAN_LIMITS.note),
      question: cleanText(item.question, SUBTASK_PLAN_LIMITS.question),
      draft: typeof item.draft === "string"
        ? item.draft.trim().slice(0, Math.min(limitOf(item.field), SUBTASK_PLAN_LIMITS.draft))
        : "",
    }));
  const subtasks = (Array.isArray(response.subtasks) ? response.subtasks : [])
    .filter((item) => item && typeof item.title === "string" && item.title.trim())
    .slice(0, SUBTASK_PLAN_LIMITS.maxSubtasks)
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
        rationale: cleanText(item.rationale, SUBTASK_PLAN_LIMITS.rationale),
      };
    })
    .filter((item) => item.title);
  return {
    status: response.status,
    summary: cleanSentence(response.summary, SUBTASK_PLAN_LIMITS.summary),
    gaps: response.status === "needs_definition" ? gaps : [],
    questions: (Array.isArray(response.questions) ? response.questions : [])
      .filter((item) => typeof item === "string" && item.trim())
      .slice(0, SUBTASK_PLAN_LIMITS.maxQuestions)
      .map((item) => cleanText(item, SUBTASK_PLAN_LIMITS.question)),
    subtasks: response.status === "ready" ? subtasks : [],
    warnings: (Array.isArray(response.warnings) ? response.warnings : []).filter((item) => typeof item === "string" && item.trim()),
  };
}

/** Subtask planning dialog: gap answers first, then a compact subtask checklist. */
export function createSubtaskPlanPopup({
  taskId, projectTitle, getContext, getRelated, applyFields, createSubtasks, isActive,
  openAiSettings = () => {},
  loadSettings = loadAiSettings,
  generatePlan = planSubtasks,
  onCreated = () => {},
}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("subtask-plan-dialog"), titleNode = $("subtask-plan-title");
  const closeButton = $("subtask-plan-close"), doneButton = $("subtask-plan-done");
  const statusNode = $("subtask-plan-status"), errorNode = $("subtask-plan-error");
  const setup = $("subtask-plan-setup"), setupText = $("subtask-plan-setup-text");
  const preview = $("subtask-plan-preview");
  const headlineNode = $("subtask-plan-headline"), noSplitNode = $("subtask-plan-no-split");
  const existingNode = $("subtask-plan-existing");
  const definitionSection = $("subtask-plan-definition"), gapCardsHost = $("subtask-plan-gap-cards");
  const gapTabs = $("subtask-plan-gap-tabs");
  const subtasksHost = $("subtask-plan-subtasks");
  const warningNode = $("subtask-plan-warning");
  const openSettingsButton = $("subtask-plan-open-settings");
  const recheckButton = $("subtask-plan-recheck"), acceptAllButton = $("subtask-plan-accept-all"), regenerateButton = $("subtask-plan-regenerate");
  const createButton = $("subtask-plan-create");
  const listeners = new AbortController();
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal: listeners.signal });

  let projection = null, settingsLoaded = false, busy = false, applying = false, creating = false, disposed = false;
  let sequence = 0, requestController = null;
  let state = "idle", errorMessage = "", notice = "";
  let planResult = null;
  let gapCards = [], activeGapIndex = 0, gapEdits = new Map();
  let subtasks = [];
  let warnings = [];
  let plannedContextKey = null;
  let gapRefs = new Map(), subtaskRefs = new Map();

  function setupProblem() {
    if (planResult) return ""; // Cached proposals remain reviewable offline.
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
    recheckButton.hidden = !needs || Boolean(problem);
    const acceptedCount = gapCards.filter((card) => card.accepted).length;
    recheckButton.disabled = locked() || !acceptedCount;
    recheckButton.textContent = acceptedCount
      ? (acceptedCount === gapCards.length
        ? `Save all ${acceptedCount} & plan again`
        : `Save ${acceptedCount} accepted & plan again`)
      : "Save accepted & plan again";
    const allAccepted = gapCards.length > 0 && gapCards.every((card) => card.accepted);
    acceptAllButton.hidden = !needs || !gapCards.length || Boolean(problem);
    acceptAllButton.disabled = locked() || allAccepted;
    acceptAllButton.textContent = allAccepted ? "All accepted" : "Accept all";
    regenerateButton.hidden = !ready || Boolean(problem);
    regenerateButton.disabled = locked();
    const selected = subtasks.filter((row) => row.selected).length;
    createButton.hidden = !ready || !subtasks.length || Boolean(problem);
    createButton.disabled = locked() || !selected;
    createButton.textContent = selected ? `Create ${selected} subtask${selected === 1 ? "" : "s"}` : "Create subtasks";
    doneButton.disabled = applying || creating;
    closeButton.disabled = applying || creating;
    if (problem) statusNode.textContent = state === "loading" ? "Loading AI settings…" : "";
    else if (state === "generating") statusNode.textContent = "Checking task definition and planning subtasks…";
    else if (state === "applying") statusNode.textContent = "Saving answers to draft…";
    else if (state === "creating") statusNode.textContent = "Creating selected subtasks…";
    else statusNode.textContent = notice;
    statusNode.hidden = !statusNode.textContent;
  }

  function renderHeadline() {
    if (!planResult) {
      headlineNode.hidden = true;
      noSplitNode.hidden = true;
      return;
    }
    if (planResult.status === "needs_definition") {
      const count = gapCards.length;
      headlineNode.textContent = count
        ? `Fill ${count} gap${count === 1 ? "" : "s"} to split`
        : "Clarify the definition to split.";
      noSplitNode.hidden = true;
    } else {
      headlineNode.textContent = planResult.summary || "";
      noSplitNode.hidden = subtasks.length > 0;
    }
    headlineNode.hidden = !headlineNode.textContent;
  }

  function renderExisting() {
    const ready = planResult?.status === "ready";
    const children = ready ? (getRelated() || []).filter((item) => item.relation === "child") : [];
    existingNode.hidden = !children.length;
    existingNode.textContent = children.length
      ? `${children.length} existing subtask${children.length === 1 ? "" : "s"} kept as-is; duplicates excluded.`
      : "";
  }

  function syncGapAcceptance(index, card, label) {
    const row = gapTabs.querySelector(`[data-gap-tab-row="${index}"]`);
    const tab = gapTabs.querySelector(`[data-gap-tab="${index}"]`);
    const checkbox = row?.querySelector("[data-gap-accept]");
    if (checkbox) checkbox.checked = card.accepted;
    row?.classList.toggle("is-accepted", card.accepted);
    tab?.classList.toggle("is-accepted", card.accepted);
    tab?.setAttribute("aria-label", `${index + 1} ${label}${card.accepted ? ", accepted" : ""}`);
  }

  function renderGaps() {
    const show = planResult?.status === "needs_definition";
    definitionSection.hidden = !show;
    gapTabs.replaceChildren();
    gapCardsHost.replaceChildren();
    gapRefs = new Map();
    if (!show) {
      gapTabs.hidden = true;
      return;
    }
    activeGapIndex = Math.min(Math.max(activeGapIndex, 0), Math.max(gapCards.length - 1, 0));
    gapTabs.hidden = !gapCards.length;
    gapCards.forEach((card, index) => {
      const label = labelOf(card.field);
      const tab = el("button", {
        type: "button", class: `subtask-gap-tab${card.accepted ? " is-accepted" : ""}`,
        role: "tab", "data-gap-tab": String(index), "aria-selected": index === activeGapIndex ? "true" : "false",
        "aria-label": `${index + 1} ${label}${card.accepted ? ", accepted" : ""}`,
      }, [`${index + 1} ${label}`]);
      tab.disabled = locked();
      tab.addEventListener("click", () => {
        if (locked() || index === activeGapIndex) return;
        activeGapIndex = index;
        errorMessage = "";
        render();
      });
      const accept = el("input", {
        type: "checkbox", "data-gap-accept": card.field,
        "aria-label": `Mark ${label} answer OK`, checked: card.accepted,
      });
      accept.disabled = locked();
      accept.addEventListener("change", () => {
        card.accepted = accept.checked;
        errorMessage = "";
        syncGapAcceptance(index, card, label);
        renderFooter();
      });
      const checkLabel = el("label", { class: "subtask-gap-tab-check", title: `Mark ${label} answer OK` }, [
        accept,
        el("span", { "aria-hidden": "true" }, ["OK"]),
      ]);
      gapTabs.append(el("div", {
        class: `subtask-gap-tab-row${index === activeGapIndex ? " is-selected" : ""}${card.accepted ? " is-accepted" : ""}`,
        "data-gap-tab-row": String(index),
      }, [tab, checkLabel]));
    });
    const card = gapCards[activeGapIndex];
    if (!card) return;
    const label = labelOf(card.field);
    const textarea = el("textarea", {
      rows: 3, maxlength: limitOf(card.field), "data-gap-field": card.field,
      "aria-label": `${label} answer`, placeholder: `Write ${label.toLowerCase()}…`,
    }, [card.draft]);
    textarea.disabled = locked();
    textarea.addEventListener("input", () => {
      card.draft = textarea.value;
      gapEdits.set(card.field, card.draft);
      if (card.accepted) {
        card.accepted = false;
        syncGapAcceptance(activeGapIndex, card, label);
      }
      renderFooter();
    });
    const head = el("div", { class: "subtask-gap-head" }, [el("strong", {}, [label])]);
    if (card.note) head.append(el("span", { class: "subtask-gap-note" }, [card.note]));
    const children = [head];
    if (card.question) children.push(el("p", { class: "subtask-gap-question" }, [card.question]));
    children.push(textarea);
    gapCardsHost.append(el("section", { class: "subtask-gap-card", "data-gap-card": card.field }, children));
    gapRefs.set(card.field, { textarea });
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
      const outcome = el("p", { class: "subtask-plan-item-outcome" });
      const outcomeText = () => String(draft.description || "").trim().split(/\r?\n/)[0].trim();
      outcome.textContent = outcomeText();
      outcome.hidden = !outcome.textContent;

      const fieldLabel = (field) => el("label", {}, [labelOf(field)]);
      const description = el("textarea", { rows: 2, maxlength: 4000, "aria-label": `Subtask ${index + 1} description`, placeholder: "Context, ideas, or the next small step…" }, [draft.description]);
      description.disabled = locked();
      const descriptionLabel = fieldLabel("description");
      descriptionLabel.append(description);
      description.addEventListener("input", () => {
        draft.description = description.value;
        const next = outcomeText();
        outcome.textContent = next;
        outcome.hidden = !next;
      });
      const detailsChildren = [el("summary", {}, ["Details"]), descriptionLabel];
      for (const key of SUBTASK_CHECK_KEYS) {
        const field = `checks.${key}`;
        const textarea = el("textarea", { rows: 2, maxlength: 4000, "aria-label": `Subtask ${index + 1} ${labelOf(field)}` }, [draft.checks[key] || ""]);
        textarea.disabled = locked();
        textarea.addEventListener("input", () => { draft.checks[key] = textarea.value; });
        const label = fieldLabel(field);
        label.append(textarea);
        detailsChildren.push(label);
      }
      if (draft.rationale) detailsChildren.push(el("p", { class: "field-hint" }, [`Why: ${draft.rationale}`]));
      const details = el("details", { class: "subtask-plan-fields" }, detailsChildren);
      const node = el("div", { class: "ai-change-row subtask-plan-item", "data-subtask-index": String(index) }, [
        el("div", { class: "subtask-plan-item-head" }, [checkbox, titleInput]),
        outcome,
        details,
      ]);
      subtasksHost.append(node);
      subtaskRefs.set(String(index), { checkbox, titleInput, outcome, node });
    });
  }

  function render() {
    titleNode.textContent = "Plan subtasks";
    const problem = setupProblem();
    setup.hidden = !problem;
    if (problem) setupText.textContent = problem;
    errorNode.textContent = errorMessage;
    errorNode.hidden = !errorMessage;
    preview.hidden = !planResult;
    renderHeadline();
    renderExisting();
    renderGaps();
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
    gapCards = []; activeGapIndex = 0; gapEdits = new Map(); subtasks = []; warnings = [];
    plannedContextKey = null;
    gapRefs = new Map(); subtaskRefs = new Map();
    preview.hidden = true;
    headlineNode.textContent = ""; headlineNode.hidden = true;
    noSplitNode.hidden = true;
    existingNode.hidden = true; existingNode.textContent = "";
    gapCardsHost.replaceChildren();
    subtasksHost.replaceChildren();
    errorNode.textContent = "";
    errorNode.hidden = true;
    warningNode.hidden = true;
  }

  function applyPlanResponse(response, context, { requestId = response.request_id, responseTaskId = response.task_id } = {}) {
    const normalized = normalizeSubtaskPlanResponse(response, { requestId, taskId: responseTaskId || taskId });
    planResult = { status: normalized.status, summary: normalized.summary, gaps: normalized.gaps };
    warnings = normalized.warnings;
    if (normalized.status === "needs_definition") {
      gapCards = normalized.gaps.map((gap) => {
        const before = fieldValue(context, gap.field);
        const localEdit = gapEdits.get(gap.field);
        const draft = localEdit !== undefined ? localEdit : (gap.draft || before);
        return { ...gap, before, draft, accepted: false };
      });
      activeGapIndex = 0;
      subtasks = [];
    } else {
      gapCards = [];
      subtasks = normalized.subtasks.map((item) => ({ ...item, selected: true, checks: { ...item.checks } }));
    }
    plannedContextKey = contextSnapshotKey(context);
    state = "preview";
    notice = "";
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
    render();
    try {
      const response = await generatePlan(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      applyPlanResponse(response, context, { requestId, responseTaskId: taskId });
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

  async function applyGapsAndReplan() {
    if (busy || applying || creating || disposed) return;
    if (setupProblem()) { render(); return; }
    const accepted = gapCards.filter((card) => card.accepted);
    if (!accepted.length) {
      errorMessage = "Mark at least one answer OK, or use Accept all.";
      render();
      return;
    }
    const context = getContext();
    const updates = {}, expected = {};
    for (const card of accepted) {
      const label = labelOf(card.field);
      const value = String(card.draft ?? "").trim();
      if (!value) {
        errorMessage = `${label} needs an answer before saving.`;
        activeGapIndex = gapCards.indexOf(card);
        render();
        return;
      }
      if (value.length > limitOf(card.field)) {
        errorMessage = `${label} must be ${limitOf(card.field).toLocaleString()} characters or fewer.`;
        activeGapIndex = gapCards.indexOf(card);
        render();
        return;
      }
      if (fieldValue(context, card.field) !== card.before) {
        errorMessage = "The task changed after planning. Regenerate the plan.";
        render();
        return;
      }
      if (value !== card.before) {
        updates[card.field] = value;
        expected[card.field] = card.before;
      }
    }
    if (!Object.keys(updates).length) {
      await runPlan();
      return;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields(updates, expected);
      if (disposed) return;
      for (const field of Object.keys(updates)) gapEdits.delete(field);
      applying = false; busy = false;
      await runPlan();
    } catch (error) {
      if (disposed) return;
      applying = false; busy = false;
      if (error?.valuesApplied) {
        state = "save_failed";
        errorMessage = "Applied to draft, but saving failed. Your draft is still here; close this dialog and use Retry.";
      } else {
        state = "failed";
        errorMessage = error?.message || "The selected field answers could not be saved.";
      }
      render();
    }
  }

  async function createSelectedSubtasks() {
    if (busy || applying || creating || disposed) return;
    if (plannedContextKey !== contextSnapshotKey(getContext())) {
      errorMessage = "The task changed after planning. Regenerate the plan before creating subtasks.";
      render();
      return;
    }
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
        errorMessage = `Subtask ${index + 1} description must be 4,000 characters or fewer.`;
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
    creating = true; busy = true; state = "creating"; errorMessage = ""; notice = "";
    render();
    try {
      await createSubtasks(prepared);
      if (disposed) return;
      if (dialog.open) dialog.close();
      try { onCreated({ count: prepared.length }); } catch { /* best effort */ }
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
    if (projection?.configured && !locked() && !planResult) await runPlan();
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
  listen(recheckButton, "click", () => applyGapsAndReplan());
  listen(acceptAllButton, "click", () => {
    if (locked() || !gapCards.length) return;
    for (const card of gapCards) card.accepted = true;
    errorMessage = "";
    render();
  });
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

  async function openWithResult(response) {
    if (disposed) return;
    resetState();
    render();
    if (!dialog.open) dialog.showModal();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (disposed || !dialog.open) return;
    try {
      applyPlanResponse(response, getContext());
    } catch (error) {
      state = "failed"; errorMessage = error?.message || String(error);
    }
    render();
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

  return { open, openWithResult, close, dispose, refreshSettings, cancelGeneration: close };
}
