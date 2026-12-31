import { improveTaskField, improveWholeTask, loadAiSettings, previewAiPrompt } from "./ai-api.mjs";
import { el } from "./ui.mjs";

const KIND_LABEL = { wording: "Wording only", evidence: "Makes evidence explicit", proposal: "New requirement — review" };
const STATUS_ORDER = ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"];
const STATUS_NAMES = {
  backlog: "Backlog", defining: "Defining", in_progress: "In progress",
  blocked: "Blocked", delivering: "Delivering", archived: "Archived",
};
const FALLBACK_LABELS = {
  title: "Title", description: "Description", attention_note: "Attention note",
  "checks.pain": "Pain", "checks.value": "Value", "checks.scope": "Scope",
  "checks.deliverable": "Deliverable", "checks.criteria": "Criteria", "checks.who": "Who",
  "checks.ship": "Ship", "checks.approach": "Approach", "checks.find": "Find",
  "checks.risk": "Risk", "checks.stuck": "Stuck", "checks.wait": "Dependency",
  "checks.verify": "Verify", "checks.fit": "Fit", "checks.next": "Next",
};
const FALLBACK_LIMITS = { title: 200, description: 4000, attention_note: 500 };
const FALLBACK_QUESTIONS = {
  title: "What is the task in one concise, actionable line?",
  description: "What context or next small step helps someone start?",
  attention_note: "What action or risk needs attention now?",
  "checks.pain": "Who is blocked by what, and what is the negative impact?",
  "checks.value": "Who benefits, what change, and what value?",
  "checks.scope": "What is in scope, and what is explicitly out?",
  "checks.deliverable": "What usable output will be provided, for whom?",
  "checks.criteria": "What observable evidence proves acceptance?",
  "checks.who": "Who owns it, and who supports which part?",
  "checks.ship": "What does this step deliver, advancing which outcome?",
  "checks.approach": "What approach is used, and what is tested first?",
  "checks.find": "What was learned, and how did it change the plan?",
  "checks.risk": "What could go wrong, and how is it mitigated?",
  "checks.stuck": "Where is it blocked, and why?",
  "checks.wait": "What input or condition is needed, from whom, to resume?",
  "checks.verify": "Does it meet Scope, Deliverable and Criteria, with what evidence?",
  "checks.fit": "How well are Pain and Value addressed, and what gaps remain?",
  "checks.next": "What is the next follow-up action, and who owns it?",
};
const FALLBACK_FIELDS = Object.keys(FALLBACK_LABELS).map((id) => ({
  id, label: FALLBACK_LABELS[id], limit: FALLBACK_LIMITS[id] || 4000, question: FALLBACK_QUESTIONS[id],
}));
const FALLBACK_STAGE_DEFAULTS = {
  backlog: ["title", "description", "checks.pain", "checks.value", "checks.verify"],
  defining: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify"],
  in_progress: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.ship", "checks.approach", "checks.find", "checks.risk", "checks.verify"],
  blocked: ["title", "description", "attention_note", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.stuck", "checks.wait", "checks.verify"],
  delivering: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
  archived: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
};

export function taskPayloadFields(taskContext) {
  const checks = Object.fromEntries(Object.entries(taskContext.checks || {}).map(([key, value]) => [key, String(value ?? "")]));
  return {
    status: taskContext.status,
    title: String(taskContext.title ?? ""),
    description: String(taskContext.description ?? ""),
    attention_action: taskContext.attention_action || "none",
    attention_note: String(taskContext.attention_note ?? ""),
    checks,
  };
}

export function relatedContextPayload(related = []) {
  return (related || []).map((item) => {
    const entry = { title: String(item.title ?? ""), status: item.status, relation: item.relation };
    const description = String(item.description ?? "").trim();
    if (description) entry.description = description;
    if (item.checks && typeof item.checks === "object" && !Array.isArray(item.checks)) {
      const checks = Object.fromEntries(Object.entries(item.checks).map(([key, value]) => [key, String(value ?? "")]));
      if (Object.keys(checks).length) entry.checks = checks;
    }
    return entry;
  });
}

export function buildFieldImproveRequest({ requestId, taskId, field, taskContext, projectTitle = "", related = [], refinement = "", previousValue = null }) {
  return {
    schema_version: 1,
    request_id: requestId,
    task_id: taskId,
    field,
    task: taskPayloadFields(taskContext),
    context: {
      project_title: String(projectTitle ?? ""),
      related: relatedContextPayload(related),
    },
    refinement: String(refinement ?? ""),
    previous_value: previousValue == null ? null : String(previousValue),
  };
}

export function buildTaskImproveRequest({ requestId, taskId, taskContext, projectTitle = "", related = [], refinement = "", previousChanges = [], targets = null }) {
  const payload = {
    schema_version: 1,
    request_id: requestId,
    task_id: taskId,
    task: taskPayloadFields(taskContext),
    context: {
      project_title: String(projectTitle ?? ""),
      related: relatedContextPayload(related),
    },
    refinement: String(refinement ?? ""),
    previous_changes: (previousChanges || []).map((item) => ({
      field: item.field,
      before: String(item.before ?? ""),
      after: String(item.after ?? ""),
      reason: String(item.reason ?? ""),
      kind: item.kind || "",
    })),
  };
  if (targets !== null) payload.targets = [...targets];
  return payload;
}

export const TASK_ENRICH_STATUSES = [...STATUS_ORDER];

/** Resolve a status's target field list from configured stage defaults, preserving contract order. */
export function resolveStatusDefaults(stageDefaults, status, fieldIds = null) {
  const ids = Array.isArray(fieldIds) && fieldIds.length ? fieldIds : FALLBACK_FIELDS.map((item) => item.id);
  const allowed = new Set(ids);
  const configured = Array.isArray(stageDefaults?.[status]) ? stageDefaults[status] : FALLBACK_STAGE_DEFAULTS[status] || [];
  const set = new Set(configured.filter((field) => allowed.has(field)));
  const ordered = ids.filter((field) => set.has(field));
  if (ordered.length) return ordered;
  const fallback = new Set(FALLBACK_STAGE_DEFAULTS[status] || []);
  return ids.filter((field) => fallback.has(field));
}

/** Default acceptance rule: wording/evidence start OK, proposals start unchecked. */
export function defaultAcceptedFields(changes) {
  return (changes || [])
    .filter((change) => change && typeof change.field === "string" && change.kind !== "proposal")
    .map((change) => change.field);
}

/** Field question shown above Current/Suggested and sent to the model metadata. */
export function questionForField(fieldId, contract) {
  const item = (contract || []).find((entry) => entry.id === fieldId);
  const question = item?.question;
  return typeof question === "string" && question.trim() ? question.trim() : FALLBACK_QUESTIONS[fieldId] || "";
}

/** Popup for one field (openField) or the whole task (openTask); opening generates immediately. */
export function createTaskEnrichPopup({
  taskId, projectTitle, getContext, getRelated, applyFields, isActive,
  openAiSettings = () => {},
  openPromptSettings = () => {},
  loadSettings = loadAiSettings,
  generateField = improveTaskField,
  generateTask = improveWholeTask,
  previewPrompt = previewAiPrompt,
  onApplied = () => {},
}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("task-enrich-dialog"), titleNode = $("task-enrich-title");
  const closeButton = $("task-enrich-close"), doneButton = $("task-enrich-done");
  const menuButton = $("task-enrich-menu-button"), menu = $("task-enrich-menu");
  const statusTabs = $("task-enrich-status-tabs");
  const statusNode = $("task-enrich-status"), errorNode = $("task-enrich-error");
  const setup = $("task-enrich-setup"), setupText = $("task-enrich-setup-text");
  const screenReview = $("task-enrich-screen-review"), screenFields = $("task-enrich-screen-fields"), screenPrompt = $("task-enrich-screen-prompt");
  const footerReview = $("task-enrich-footer-review"), footerFields = $("task-enrich-footer-fields"), footerPrompt = $("task-enrich-footer-prompt");
  const summaryNode = $("task-enrich-summary");
  const questionsNode = $("task-enrich-questions"), questionsSummary = $("task-enrich-questions-summary"), questionsList = $("task-enrich-questions-list");
  const reviewGrid = $("task-enrich-review-grid"), railNode = $("task-enrich-rail");
  const fieldLabel = $("task-enrich-field-label"), kindNode = $("task-enrich-kind");
  const questionNode = $("task-enrich-field-question"), diffNode = $("task-enrich-diff");
  const beforeNode = $("task-enrich-before"), afterInput = $("task-enrich-after");
  const reasonNode = $("task-enrich-reason"), fieldNote = $("task-enrich-field-note"), regenerateFieldButton = $("task-enrich-regenerate-field");
  const warningNode = $("task-enrich-warning");
  const fieldsNote = $("task-enrich-fields-note"), fieldsGrid = $("task-enrich-fields-grid");
  const fieldsBack = $("task-enrich-fields-back"), fieldsReset = $("task-enrich-fields-reset"), fieldsRegenerate = $("task-enrich-fields-regenerate");
  const promptBack = $("task-enrich-prompt-back"), promptSettings = $("task-enrich-prompt-settings");
  const promptCopy = $("task-enrich-prompt-copy"), promptRevision = $("task-enrich-prompt-revision");
  const promptStatus = $("task-enrich-prompt-status"), promptError = $("task-enrich-prompt-error");
  const promptSystem = $("task-enrich-prompt-system"), promptUser = $("task-enrich-prompt-user");
  const openSettingsButton = $("task-enrich-open-settings"), fieldsButton = $("task-enrich-fields-button");
  const acceptAllButton = $("task-enrich-accept-all"), regenerateButton = $("task-enrich-regenerate"), applyButton = $("task-enrich-apply");
  const refineDialog = $("task-enrich-refine-dialog"), refineForm = $("task-enrich-refine-form");
  const refineTitle = $("task-enrich-refine-title"), refineSubtitle = $("task-enrich-refine-subtitle");
  const refineText = $("task-enrich-refine-text"), refineError = $("task-enrich-refine-error");
  const refineClose = $("task-enrich-refine-close"), refineCancel = $("task-enrich-refine-cancel");
  const listeners = new AbortController();
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal: listeners.signal });

  let projection = null, settingsLoaded = false, busy = false, applying = false, disposed = false;
  let sequence = 0, requestController = null;
  let mode = "field", fieldId = null;
  let state = "idle", errorMessage = "", notice = "", applied = false;
  let screen = "review";
  let activeStatus = null, activeField = null;
  let statusEntries = new Map();
  let pendingScope = null;
  let singleResult = null, singleAfter = "";
  let pendingRefine = null;
  let previewResult = null, previewSequence = 0, previewController = null;
  let menuOpen = false;

  const fieldContract = () => {
    const raw = Array.isArray(projection?.field_contract) && projection.field_contract.length ? projection.field_contract : FALLBACK_FIELDS;
    return raw.map((item) => ({
      ...item,
      label: item.label || FALLBACK_LABELS[item.id] || item.id,
      limit: item.limit || FALLBACK_LIMITS[item.id] || 4000,
      question: questionForField(item.id, raw),
    }));
  };
  const fieldInfo = (id) => fieldContract().find((item) => item.id === id)
    || { id, label: FALLBACK_LABELS[id] || id, limit: FALLBACK_LIMITS[id] || 4000, question: FALLBACK_QUESTIONS[id] || "" };
  const contractIds = () => fieldContract().map((item) => item.id);
  const orderFields = (values) => {
    const order = contractIds();
    const set = new Set(values);
    const ordered = order.filter((field) => set.has(field));
    return ordered.length ? ordered : [...new Set(values)];
  };
  const statusDefaults = (status) => resolveStatusDefaults(projection?.stage_defaults, status, contractIds());
  const currentEntry = () => (activeStatus ? statusEntries.get(activeStatus) : null);
  const taskStatus = () => {
    const value = getContext()?.status;
    return STATUS_ORDER.includes(value) ? value : "defining";
  };
  const setupProblem = () => {
    if (hasAnyResult()) return ""; // Reviewing/applying saved data needs no AI provider.
    if (!settingsLoaded) return "Loading AI settings…";
    if (!projection) return "AI settings could not be loaded. Open AI settings and try again.";
    if (projection.config_error && !projection.configured) return projection.config_error;
    if (!projection.configured) return "AI is not configured yet. Click ✨ in the top bar to add a loopback endpoint.";
    return "";
  };
  const fieldValue = (context, field) => {
    if (field === "title") return String(context.title ?? "");
    if (field === "description") return String(context.description ?? "");
    if (field === "attention_note") return String(context.attention_note ?? "");
    if (field.startsWith("checks.")) return String(context.checks?.[field.slice("checks.".length)] ?? "");
    return "";
  };
  const activeChange = () => {
    if (mode === "field") return null;
    return currentEntry()?.result?.changes.find((item) => item.field === activeField) || null;
  };
  const acceptedTotal = () => {
    const selected = new Map();
    for (const status of STATUS_ORDER) {
      const entry = statusEntries.get(status);
      if (!entry?.result) continue;
      for (const change of entry.result.changes) {
        if (!entry.accepted.has(change.field)) continue;
        if (selected.has(change.field) && status !== activeStatus) continue;
        selected.set(change.field, { status, change });
      }
    }
    return selected;
  };
  const hasAnyResult = () => mode === "field" ? Boolean(singleResult) : [...statusEntries.values()].some((entry) => entry.result);

  function updateHeader() {
    if (mode === "field") titleNode.textContent = `Improve ${fieldInfo(fieldId).label}`;
    else if (screen === "fields") titleNode.textContent = `AI improve task · ${STATUS_NAMES[activeStatus] || ""} fields`;
    else if (screen === "prompt") titleNode.textContent = "AI improve task · View prompt";
    else titleNode.textContent = "AI improve task";
  }

  function closeMenu() {
    menuOpen = false;
    menu.hidden = true;
    menuButton.setAttribute("aria-expanded", "false");
  }

  function initializeStatusEntries() {
    const current = taskStatus();
    activeStatus = current;
    statusEntries = new Map();
    for (const status of STATUS_ORDER) {
      statusEntries.set(status, { scope: statusDefaults(status), result: null, accepted: new Set(), scopeCustomized: false });
    }
    activeField = statusEntries.get(activeStatus)?.scope[0] || null;
  }

  function currentPreviewPayload() {
    const context = getContext();
    const requestId = globalThis.crypto.randomUUID();
    const related = typeof getRelated === "function" ? getRelated() : [];
    if (mode === "field") {
      return { kind: "field", request: buildFieldImproveRequest({ requestId, taskId, field: fieldId, taskContext: context, projectTitle, related }) };
    }
    return {
      kind: "task",
      request: buildTaskImproveRequest({
        requestId, taskId, taskContext: context, projectTitle, related,
        targets: currentEntry()?.scope || [],
      }),
    };
  }

  function clearPromptPanel() {
    previewSequence += 1;
    previewController?.abort();
    previewController = null;
    previewResult = null;
    if (promptSystem) promptSystem.textContent = "";
    if (promptUser) promptUser.textContent = "";
    if (promptRevision) promptRevision.textContent = "";
    if (promptStatus) promptStatus.textContent = "";
    if (promptError) { promptError.textContent = ""; promptError.hidden = true; }
    if (promptCopy) promptCopy.disabled = true;
  }

  async function loadPromptPreview() {
    if (disposed || !dialog.open || screen !== "prompt") return;
    const active = ++previewSequence;
    const payload = currentPreviewPayload();
    previewController = new AbortController();
    previewResult = null;
    promptError.textContent = "";
    promptError.hidden = true;
    promptSystem.textContent = "";
    promptUser.textContent = "";
    promptRevision.textContent = "";
    promptCopy.disabled = true;
    promptStatus.textContent = "Loading prompt…";
    try {
      const response = await previewPrompt(payload.kind, payload.request, { signal: previewController.signal });
      if (disposed || active !== previewSequence || screen !== "prompt") return;
      previewResult = response;
      promptSystem.textContent = String(response.system_prompt ?? "");
      promptUser.textContent = String(response.user_prompt ?? "");
      promptRevision.textContent = `Prompt revision: ${response.prompt_revision || "current"}`;
      promptStatus.textContent = "";
      promptCopy.disabled = false;
    } catch (error) {
      if (disposed || active !== previewSequence) return;
      previewResult = null;
      promptStatus.textContent = "";
      promptError.textContent = error?.message || String(error);
      promptError.hidden = false;
    }
  }

  function renderStatusTabs() {
    const problem = Boolean(setupProblem());
    const show = mode === "task" && screen === "review" && !problem;
    statusTabs.hidden = !show;
    if (!show) { statusTabs.replaceChildren(); return; }
    const currentStatus = taskStatus();
    statusTabs.replaceChildren();
    for (const status of STATUS_ORDER) {
      const entry = statusEntries.get(status);
      const selected = status === activeStatus;
      const tab = el("button", {
        type: "button", class: "ai-status-tab", role: "tab",
        "aria-selected": String(selected), "data-status-tab": status,
        disabled: busy || applying,
      }, [
        STATUS_NAMES[status],
        el("span", { class: "ai-count" }, [String(entry?.scope.length || 0)]),
        status === currentStatus ? el("span", { class: "ai-star", title: "Current task status" }, ["★"]) : null,
      ]);
      tab.addEventListener("click", () => switchStatus(status));
      statusTabs.append(tab);
    }
  }

  function renderRail() {
    if (mode !== "task") {
      railNode.hidden = true;
      railNode.replaceChildren();
      reviewGrid.classList.add("is-single");
      return;
    }
    reviewGrid.classList.remove("is-single");
    railNode.hidden = false;
    railNode.replaceChildren();
    const entry = currentEntry();
    if (!entry) return;
    railNode.append(el("p", { class: "ai-rail-title" }, [`Fields · ${STATUS_NAMES[activeStatus]} (${entry.scope.length})`]));
    const changes = new Map((entry.result?.changes || []).map((change) => [change.field, change]));
    for (const field of entry.scope) {
      const item = fieldInfo(field);
      const change = changes.get(field);
      const accepted = Boolean(change && entry.accepted.has(field));
      const row = el("div", {
        class: `ai-rail-row${field === activeField ? " is-selected" : ""}${accepted ? " is-accepted" : ""}${change ? "" : " is-nosuggestion"}`,
        "data-field-row": field,
        title: item.question,
      });
      const tab = el("button", {
        type: "button", class: "ai-rail-tab", role: "tab", "aria-selected": String(field === activeField),
        "data-field-tab": field, title: item.question, "aria-label": `${item.label}: ${item.question}`,
        disabled: busy || applying,
      }, [item.label]);
      tab.addEventListener("click", () => {
        if (busy || applying) return;
        activeField = field;
        renderRail();
        renderDetail();
      });
      row.append(tab);
      if (change) {
        const check = el("input", {
          type: "checkbox", checked: accepted,
          "aria-label": `Accept ${item.label} suggestion`,
          disabled: busy || applying || applied,
        });
        check.addEventListener("change", () => {
          if (check.checked) entry.accepted.add(field); else entry.accepted.delete(field);
          renderRail();
          renderFooter();
        });
        row.append(el("label", { class: "ai-rail-check", title: `Mark ${item.label} as accepted` }, [check]));
      } else {
        row.append(el("span", {
          class: "ai-rail-nosuggestion",
          title: entry.result ? "No useful change suggested" : "Not generated yet",
        }, [entry.result ? "no change" : "·"]));
      }
      railNode.append(row);
    }
  }

  function renderDetail() {
    const problem = Boolean(setupProblem());
    const context = getContext();
    const isField = mode === "field";
    const field = isField ? fieldId : activeField;
    if (!field) {
      fieldLabel.textContent = isField ? "" : "No field selected";
      kindNode.hidden = true;
      questionNode.hidden = true;
      beforeNode.textContent = "";
      afterInput.value = "";
      afterInput.disabled = true;
      reasonNode.hidden = true;
      regenerateFieldButton.hidden = true;
      fieldNote.hidden = false;
      fieldNote.textContent = "No fields selected for this status. Open Fields… to choose fields.";
      return;
    }
    const item = fieldInfo(field);
    const entry = isField ? null : currentEntry();
    const statusName = isField ? "" : STATUS_NAMES[activeStatus];
    const change = isField
      ? (singleResult ? { field, before: singleResult.before, after: singleAfter, reason: "", kind: "" } : null)
      : entry?.result?.changes.find((row) => row.field === field) || null;
    const hasResult = isField ? Boolean(singleResult) : Boolean(entry?.result);
    fieldLabel.textContent = item.label;
    if (change && change.kind) {
      kindNode.textContent = KIND_LABEL[change.kind] || "Review";
      kindNode.hidden = false;
    } else {
      kindNode.hidden = true;
      kindNode.textContent = "";
    }
    questionNode.replaceChildren(el("strong", {}, ["Answers: "]), document.createTextNode(item.question || ""));
    questionNode.hidden = false;
    const beforeValue = change ? String(change.before ?? "") : fieldValue(context, field);
    beforeNode.textContent = beforeValue || "Not answered";
    const desiredAfter = change ? String(change.after ?? "") : "";
    if (afterInput.value !== desiredAfter) afterInput.value = desiredAfter;
    afterInput.maxLength = item.limit;
    afterInput.setAttribute("aria-label", `Suggested ${item.label}`);
    afterInput.disabled = !change || busy || applying || applied;
    if (!hasResult && !isField) {
      afterInput.placeholder = `Not generated for ${statusName} yet.`;
    } else {
      afterInput.placeholder = "";
    }
    if (change && !isField) {
      reasonNode.textContent = change.reason || "Review this suggestion.";
      reasonNode.hidden = false;
    } else {
      reasonNode.hidden = true;
      reasonNode.textContent = "";
    }
    if (!isField && !hasResult) {
      fieldNote.hidden = false;
      fieldNote.textContent = `Not generated for ${statusName} yet. Use Generate ${entry?.scope.length || 0} fields below.`;
    } else if (!isField && !change) {
      fieldNote.hidden = false;
      fieldNote.textContent = `No useful change suggested for ${item.label}.`;
    } else {
      fieldNote.hidden = true;
      fieldNote.textContent = "";
    }
    regenerateFieldButton.hidden = isField || !change || problem;
    regenerateFieldButton.disabled = busy || applying || applied;
  }

  function renderStatusLine() {
    const problem = Boolean(setupProblem());
    if (problem) {
      summaryNode.hidden = true;
      questionsNode.hidden = true;
      warningNode.hidden = true;
      return;
    }
    if (mode === "field") {
      summaryNode.hidden = true;
      const questions = Array.isArray(singleResult?.questions) ? singleResult.questions : [];
      questionsNode.hidden = !questions.length;
      if (questions.length) questionsNode.open = true;
      questionsSummary.textContent = `Questions for you (${questions.length})`;
      questionsList.replaceChildren(...questions.map((question) => el("li", {}, [question])));
      const warnings = Array.isArray(singleResult?.warnings) ? singleResult.warnings : [];
      warningNode.hidden = !warnings.length;
      warningNode.textContent = warnings.join(" ");
      return;
    }
    const entry = currentEntry();
    const hasResult = Boolean(entry?.result);
    const changes = entry?.result?.changes || [];
    const statusName = STATUS_NAMES[activeStatus] || "";
    if (!hasResult) {
      summaryNode.hidden = false;
      summaryNode.textContent = `${statusName} uses ${entry?.scope.length || 0} default fields. Generate to see suggestions.`;
      questionsNode.hidden = true;
      questionsList.replaceChildren();
      warningNode.hidden = true;
      warningNode.textContent = "";
      return;
    }
    const summary = entry.result.summary || (changes.length ? "" : `No useful changes suggested for ${statusName}.`);
    summaryNode.hidden = !summary;
    summaryNode.textContent = summary;
    const questions = Array.isArray(entry.result.questions) ? entry.result.questions : [];
    questionsNode.hidden = !questions.length;
    if (questions.length) questionsNode.open = true;
    questionsSummary.textContent = `Questions for you (${questions.length})`;
    questionsList.replaceChildren(...questions.map((question) => el("li", {}, [question])));
    const warnings = Array.isArray(entry.result.warnings) ? entry.result.warnings : [];
    warningNode.hidden = !warnings.length;
    warningNode.textContent = warnings.join(" ");
  }

  function renderFields() {
    if (mode !== "task") return;
    const entry = currentEntry();
    if (!entry) return;
    const statusName = STATUS_NAMES[activeStatus];
    const selected = pendingScope || [...entry.scope];
    const defaults = statusDefaults(activeStatus);
    fieldsNote.textContent = `${statusName} fields to improve (${selected.length} selected; defaults use ${defaults.length} fields). Changes apply only to this session; Back discards them, Regenerate applies them and requires fresh results.`;
    fieldsGrid.replaceChildren();
    for (const item of fieldContract()) {
      const input = el("input", {
        type: "checkbox", value: item.id, "data-target-field": item.id,
        checked: selected.includes(item.id),
        disabled: busy || applying,
      });
      input.addEventListener("change", () => {
        const current = new Set(pendingScope || entry.scope);
        if (input.checked) current.add(item.id); else current.delete(item.id);
        pendingScope = orderFields([...current]);
        renderFields();
        renderFooter();
      });
      fieldsGrid.append(el("label", { title: item.question }, [input, el("span", {}, [item.label])]));
    }
  }

  function renderFooter() {
    const problem = Boolean(setupProblem());
    const effectiveScreen = problem ? "review" : screen;
    footerReview.hidden = effectiveScreen !== "review";
    footerFields.hidden = effectiveScreen !== "fields";
    footerPrompt.hidden = effectiveScreen !== "prompt";
    openSettingsButton.hidden = !(problem && settingsLoaded);
    openSettingsButton.disabled = false;
    doneButton.disabled = applying;
    closeButton.disabled = applying;
    menuButton.disabled = applying;
    if (problem) {
      fieldsButton.hidden = true;
      acceptAllButton.hidden = true;
      regenerateButton.hidden = true;
      applyButton.hidden = true;
    } else if (mode === "field") {
      fieldsButton.hidden = true;
      acceptAllButton.hidden = true;
      const value = singleAfter.trim();
      const unchanged = Boolean(singleResult) && value === String(singleResult.before ?? "").trim();
      regenerateButton.hidden = !(singleResult || state === "failed");
      regenerateButton.disabled = busy || applying || applied;
      regenerateButton.textContent = "Regenerate";
      applyButton.hidden = !singleResult;
      applyButton.disabled = !value || unchanged || busy || applying || applied || state === "save_failed";
      applyButton.textContent = "Apply";
    } else {
      const entry = currentEntry();
      const hasResult = Boolean(entry?.result);
      const changes = entry?.result?.changes || [];
      fieldsButton.hidden = false;
      fieldsButton.disabled = busy || applying;
      fieldsButton.textContent = `Fields (${entry?.scope.length || 0})…`;
      acceptAllButton.hidden = !hasResult;
      const acceptedHere = entry ? [...entry.accepted].filter((field) => changes.some((change) => change.field === field)).length : 0;
      const allAccepted = changes.length > 0 && changes.every((change) => entry.accepted.has(change.field));
      acceptAllButton.textContent = allAccepted ? "All accepted" : "Accept all";
      acceptAllButton.disabled = busy || applying || applied || changes.length === 0 || allAccepted;
      regenerateButton.hidden = !hasResult;
      regenerateButton.disabled = busy || applying || applied || !entry?.scope.length;
      regenerateButton.textContent = acceptedHere ? `Regenerate accepted (${acceptedHere})…` : "Regenerate…";
      if (!hasResult) {
        const count = entry?.scope.length || 0;
        applyButton.hidden = false;
        applyButton.textContent = `Generate ${count} field${count === 1 ? "" : "s"}`;
        applyButton.disabled = busy || applying || applied || count === 0;
      } else {
        const total = acceptedTotal().size;
        applyButton.hidden = false;
        applyButton.textContent = `Apply ${total} field${total === 1 ? "" : "s"}`;
        applyButton.disabled = total === 0 || busy || applying || applied;
      }
    }
    if (mode === "task" && effectiveScreen === "fields") {
      const entry = currentEntry();
      const selected = pendingScope || [...(entry?.scope || [])];
      fieldsBack.disabled = busy || applying;
      fieldsReset.disabled = busy || applying;
      fieldsRegenerate.disabled = busy || applying || !selected.length;
      fieldsRegenerate.textContent = `${entry?.result ? "Regenerate" : "Generate"} ${selected.length} field${selected.length === 1 ? "" : "s"}`;
    }
    if (effectiveScreen === "prompt") promptBack.disabled = busy || applying;
    // Status line text.
    if (problem || state === "loading") statusNode.textContent = "";
    else if (state === "generating") statusNode.textContent = "Generating suggestions…";
    else if (state === "applying") statusNode.textContent = "Applying to draft and saving…";
    else statusNode.textContent = notice;
    if (mode === "field" && !problem && state !== "generating" && state !== "applying" && singleResult && singleAfter.trim() === String(singleResult.before ?? "").trim()) {
      statusNode.textContent = "No useful change suggested.";
    }
    statusNode.hidden = !statusNode.textContent;
  }

  function render() {
    updateHeader();
    const problemMessage = setupProblem();
    const problem = Boolean(problemMessage);
    const effectiveScreen = problem ? "review" : screen;
    setup.hidden = !problem;
    setupText.textContent = problemMessage;
    errorNode.textContent = errorMessage;
    errorNode.hidden = !errorMessage;
    screenReview.hidden = Boolean(problem) || effectiveScreen !== "review";
    screenFields.hidden = Boolean(problem) || effectiveScreen !== "fields";
    screenPrompt.hidden = Boolean(problem) || effectiveScreen !== "prompt";
    renderStatusTabs();
    if (!problem && effectiveScreen === "review") {
      renderStatusLine();
      renderRail();
      renderDetail();
    }
    if (!problem && effectiveScreen === "fields") renderFields();
    renderFooter();
  }

  function resetState() {
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false; state = "idle";
    errorMessage = ""; notice = ""; applied = false;
    screen = "review";
    activeStatus = null; activeField = null;
    statusEntries = new Map();
    pendingScope = null;
    singleResult = null; singleAfter = "";
    pendingRefine = null;
    closeMenu();
    closeRefineDialog();
    clearPromptPanel();
    if (afterInput) afterInput.value = "";
    if (railNode) railNode.replaceChildren();
    if (statusTabs) statusTabs.replaceChildren();
    if (fieldsGrid) fieldsGrid.replaceChildren();
    if (questionsList) questionsList.replaceChildren();
  }

  async function runFieldGeneration({ regenerate = false, refinement: refinementInstruction = "" } = {}) {
    if (busy || applying || disposed) return;
    if (setupProblem()) { render(); return; }
    const context = getContext();
    const requestId = globalThis.crypto.randomUUID();
    const related = typeof getRelated === "function" ? getRelated() : [];
    const refinement = regenerate ? String(refinementInstruction ?? "").trim() : "";
    const payload = buildFieldImproveRequest({
      requestId, taskId, field: fieldId, taskContext: context, projectTitle, related,
      refinement, previousValue: regenerate && singleResult ? singleAfter : null,
    });
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "generating"; errorMessage = ""; notice = "";
    render();
    try {
      const response = await generateField(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      if (!response || response.request_id !== requestId || response.task_id !== taskId) {
        throw new Error("The AI response did not match this task request.");
      }
      if (response.field !== fieldId || typeof response.before !== "string" || typeof response.after !== "string") {
        throw new Error("The AI response did not match this field request.");
      }
      singleResult = {
        before: response.before, after: response.after, reason: "", kind: "",
        questions: Array.isArray(response.questions) ? response.questions : [],
        warnings: Array.isArray(response.warnings) ? response.warnings : [],
      };
      singleAfter = response.after;
      state = "preview"; applied = false; errorMessage = ""; notice = "";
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

  function applyResponseToStatus(statusId, response, { targets, regenerate = false, singleFieldNotice = null } = {}) {
    const entry = statusEntries.get(statusId);
    if (!entry) return;
    const targetSet = new Set(targets);
    if (regenerate && entry.result) {
      const map = new Map(entry.result.changes.map((change) => [change.field, change]));
      for (const field of targetSet) {
        map.delete(field);
        entry.accepted.delete(field);
      }
      const acceptedFields = new Set(defaultAcceptedFields((response.changes || []).filter((raw) => raw && targetSet.has(raw.field))));
      for (const raw of response.changes || []) {
        if (!raw || typeof raw.field !== "string" || !targetSet.has(raw.field)) continue;
        const change = { ...raw };
        map.set(change.field, change);
        if (acceptedFields.has(change.field)) entry.accepted.add(change.field);
      }
      entry.result = {
        summary: response.summary || entry.result.summary || "",
        changes: entry.scope.map((field) => map.get(field)).filter(Boolean),
        questions: Array.isArray(response.questions) ? response.questions : entry.result.questions || [],
        warnings: Array.isArray(response.warnings) ? response.warnings : [],
      };
    } else {
      const changes = (response.changes || [])
        .filter((change) => change && typeof change.field === "string" && targetSet.has(change.field))
        .map((change) => ({ ...change }));
      entry.result = {
        summary: response.summary || "",
        changes,
        questions: Array.isArray(response.questions) ? response.questions : [],
        warnings: Array.isArray(response.warnings) ? response.warnings : [],
      };
      entry.accepted = new Set(defaultAcceptedFields(changes));
      if (!activeField || !entry.scope.includes(activeField)) {
        activeField = entry.scope.find((field) => changes.some((change) => change.field === field)) || entry.scope[0] || null;
      } else if (!changes.some((change) => change.field === activeField)) {
        activeField = entry.scope.find((field) => changes.some((change) => change.field === field)) || entry.scope[0] || activeField;
      }
    }
    if (singleFieldNotice !== null) {
      const hasChange = entry.result.changes.some((change) => change.field === targets[0]);
      notice = hasChange ? `Regenerated ${fieldInfo(targets[0]).label}.` : `No useful change suggested for ${fieldInfo(targets[0]).label}.`;
    } else if (regenerate) {
      notice = "Regenerated suggestions.";
    } else {
      notice = "";
    }
  }

  async function generateStatus(statusId, { targets = null, regenerate = false, refinement = "", previousChanges = [], singleFieldNotice = null } = {}) {
    if (busy || applying || disposed) return;
    if (setupProblem()) { render(); return; }
    const entry = statusEntries.get(statusId);
    if (!entry) return;
    const targetList = (targets || entry.scope).slice();
    if (!targetList.length) { errorMessage = "Select at least one field to improve."; render(); return; }
    const context = getContext();
    const requestId = globalThis.crypto.randomUUID();
    const related = typeof getRelated === "function" ? getRelated() : [];
    const payload = buildTaskImproveRequest({
      requestId, taskId, taskContext: context, projectTitle, related,
      refinement: String(refinement ?? "").trim(),
      targets: targetList,
      previousChanges: regenerate ? (previousChanges || []) : [],
    });
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "generating"; errorMessage = ""; notice = "";
    render();
    try {
      const response = await generateTask(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      if (!response || response.request_id !== requestId || response.task_id !== taskId) {
        throw new Error("The AI response did not match this task request.");
      }
      if (!Array.isArray(response.changes) || typeof response.summary !== "string") {
        throw new Error("The AI returned an unexpected task review.");
      }
      applyResponseToStatus(statusId, response, { targets: targetList, regenerate, singleFieldNotice });
      state = "preview"; applied = false; errorMessage = "";
    } catch (error) {
      if (disposed || active !== sequence) return;
      state = "failed";
      errorMessage = error?.message || String(error);
    } finally {
      if (!disposed && active === sequence) {
        busy = false; requestController = null;
        if (statusId === activeStatus) render();
      }
    }
  }

  async function regenerateTaskField(field, instruction) {
    const entry = currentEntry();
    const change = entry?.result?.changes.find((item) => item.field === field);
    if (!change || busy || applying || mode !== "task") return;
    await generateStatus(activeStatus, {
      targets: [field],
      regenerate: true,
      refinement: instruction,
      previousChanges: [{
        field, before: change.before, after: change.after, reason: change.reason, kind: change.kind,
      }],
      singleFieldNotice: true,
    });
  }

  function regenerateSelected(instruction) {
    const entry = currentEntry();
    if (!entry?.result || mode !== "task") return;
    const accepted = [...entry.accepted].filter((field) => entry.result.changes.some((change) => change.field === field));
    const targets = accepted.length ? orderFields(accepted) : [...entry.scope];
    const targetSet = new Set(targets);
    const previousChanges = entry.result.changes
      .filter((change) => targetSet.has(change.field))
      .map((change) => ({
        field: change.field, before: change.before, after: change.after,
        reason: change.reason, kind: change.kind,
      }));
    return generateStatus(activeStatus, {
      targets, regenerate: true, refinement: instruction, previousChanges,
    });
  }

  function acceptAll() {
    const entry = currentEntry();
    if (!entry?.result || busy || applying || applied) return;
    for (const change of entry.result.changes) entry.accepted.add(change.field);
    renderRail();
    renderFooter();
  }

  function openFields() {
    if (mode !== "task" || busy || applying) return;
    const entry = currentEntry();
    if (!entry) return;
    pendingScope = [...entry.scope];
    screen = "fields";
    render();
  }

  function leaveFields() {
    if (busy || applying) return;
    pendingScope = null;
    screen = "review";
    render();
  }

  function resetFieldsDefaults() {
    if (busy || applying) return;
    pendingScope = statusDefaults(activeStatus);
    renderFields();
    renderFooter();
  }

  async function regenerateFields() {
    if (mode !== "task" || busy || applying) return;
    const entry = currentEntry();
    if (!entry || !pendingScope?.length) return;
    entry.scope = orderFields(pendingScope);
    entry.scopeCustomized = true;
    entry.result = null;
    entry.accepted = new Set();
    pendingScope = null;
    activeField = entry.scope[0] || null;
    screen = "review";
    state = "idle";
    errorMessage = ""; notice = "";
    render();
    await generateStatus(activeStatus, { targets: entry.scope });
  }

  function openPrompt() {
    if (applying) return;
    screen = "prompt";
    render();
    loadPromptPreview();
  }

  function leavePrompt() {
    if (busy || applying) return;
    previewSequence += 1;
    previewController?.abort();
    previewController = null;
    screen = "review";
    render();
  }

  function openRefineDialog({ title, subtitle, confirm }) {
    if (applying || disposed) return;
    pendingRefine = confirm;
    refineTitle.textContent = title;
    refineSubtitle.textContent = subtitle;
    refineText.value = "";
    refineText.disabled = false;
    refineError.textContent = "";
    refineError.hidden = true;
    if (!refineDialog.open) refineDialog.showModal();
    refineText.focus();
  }

  function closeRefineDialog() {
    pendingRefine = null;
    if (refineDialog.open) refineDialog.close();
  }

  function validateApplyValue(field, value) {
    const item = fieldInfo(field);
    if (!value) return `${item.label} cannot be empty.`;
    if (value.length > item.limit) return `${item.label} must be ${item.limit.toLocaleString()} characters or fewer.`;
    return "";
  }

  async function applyAccepted() {
    if (busy || applying || applied || mode !== "task") return;
    const selected = acceptedTotal();
    if (!selected.size) return;
    const context = getContext();
    const updates = {};
    const expected = {};
    for (const [field, { change }] of selected) {
      const value = String(change.after ?? "").trim();
      const problem = validateApplyValue(field, value);
      if (problem) { errorMessage = problem; state = "failed"; render(); return; }
      if (value === String(change.before ?? "").trim()) continue;
      if (fieldValue(context, field) !== String(change.before ?? "")) {
        errorMessage = "A selected field changed after generation. Regenerate before applying it.";
        state = "failed";
        render();
        return;
      }
      updates[field] = value;
      expected[field] = change.before;
    }
    if (!Object.keys(updates).length) {
      notice = "No useful change selected.";
      render();
      return;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields(updates, expected);
      if (disposed) return;
      applied = true; state = "saved";
      if (dialog.open) dialog.close();
      try { onApplied({ mode, fields: Object.keys(updates) }); } catch { /* best effort */ }
    } catch (error) {
      if (disposed) return;
      if (error?.valuesApplied) {
        applied = true; state = "save_failed";
        errorMessage = "Applied to draft, but saving failed. Your draft is still here; close this dialog and use Retry.";
      } else {
        state = "failed";
        errorMessage = error?.message || "The selected suggestions could not be applied.";
      }
    } finally {
      applying = false; busy = false;
      if (!disposed && dialog.open) render();
    }
  }

  async function applySingleField() {
    if (busy || applying || applied || mode !== "field" || !singleResult) return;
    const context = getContext();
    const value = singleAfter.trim();
    const problem = validateApplyValue(fieldId, value);
    if (problem) { errorMessage = problem; render(); return; }
    if (value === String(singleResult.before ?? "").trim()) { renderFooter(); return; }
    if (fieldValue(context, fieldId) !== String(singleResult.before ?? "")) {
      errorMessage = "This field changed after generation. Regenerate before applying.";
      state = "failed";
      render();
      return;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields({ [fieldId]: value }, { [fieldId]: singleResult.before });
      if (disposed) return;
      if (dialog.open) dialog.close();
      try { onApplied({ mode, fields: [fieldId] }); } catch { /* best effort */ }
    } catch (error) {
      if (disposed) return;
      if (error?.valuesApplied) {
        applied = true; state = "save_failed";
        errorMessage = "Applied to draft, but saving failed. Your draft is still here; close this dialog and use Retry.";
      } else {
        state = "failed";
        errorMessage = error?.message || "The suggestion could not be applied.";
      }
    } finally {
      applying = false; busy = false;
      if (!disposed && dialog.open) render();
    }
  }

  function switchStatus(status) {
    if (busy || applying || disposed || status === activeStatus) return;
    activeStatus = status;
    const entry = currentEntry();
    activeField = entry?.result?.changes.find((change) => entry.scope.includes(change.field))?.field
      || entry?.scope[0] || null;
    errorMessage = "";
    notice = "";
    if (state === "failed") state = entry?.result ? "preview" : "idle";
    render();
  }

  async function loadSettingsAndMaybeGenerate({ autoGenerate = true, guideSetup = false, preloadedResult = null } = {}) {
    state = "loading"; errorMessage = ""; notice = "";
    render();
    if (!preloadedResult) {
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
    }
    if (disposed || !dialog.open) return;
    if (mode === "task") {
      if (!statusEntries.size) initializeStatusEntries();
      else {
        for (const [status, entry] of statusEntries) {
          if (!entry.result && !entry.scopeCustomized) entry.scope = statusDefaults(status);
        }
      }
    }
    if (mode === "task" && preloadedResult && Array.isArray(preloadedResult.changes)) {
      const status = taskStatus();
      activeStatus = status;
      const entry = statusEntries.get(status);
      if (entry) {
        const changes = preloadedResult.changes.filter((change) => change && typeof change.field === "string" && contractIds().includes(change.field)).map((change) => ({ ...change }));
        const changeFields = changes.map((change) => change.field);
        entry.scope = orderFields(changeFields);
        entry.result = {
          summary: preloadedResult.summary || "",
          changes: changes.filter((change) => entry.scope.includes(change.field)),
          questions: Array.isArray(preloadedResult.questions) ? preloadedResult.questions : [],
          warnings: Array.isArray(preloadedResult.warnings) ? preloadedResult.warnings : [],
        };
        entry.accepted = new Set(defaultAcceptedFields(entry.result.changes));
        activeField = entry.scope.find((field) => changes.some((change) => change.field === field)) || entry.scope[0] || null;
        state = "preview"; errorMessage = ""; notice = ""; render();
        return;
      }
    }
    if (autoGenerate && projection?.configured) {
      if (mode === "task") await generateStatus(activeStatus, { targets: currentEntry()?.scope || [] });
      else await runFieldGeneration();
    } else {
      state = "idle"; render();
      if (guideSetup && setupProblem()) openAiSettings();
    }
  }

  async function refreshSettings() {
    if (disposed || !dialog.open) return;
    await loadSettingsAndMaybeGenerate({ autoGenerate: !hasAnyResult() && !busy });
    if (!disposed && dialog.open && screen === "prompt" && !busy) await loadPromptPreview();
  }

  function close() {
    if (applying) return;
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false;
    closeMenu();
    if (dialog.open) dialog.close();
  }

  listen(closeButton, "click", close);
  listen(doneButton, "click", close);
  listen(openSettingsButton, "click", () => openAiSettings());
  listen(menuButton, "click", (event) => {
    event.stopPropagation();
    menuOpen = !menuOpen;
    menu.hidden = !menuOpen;
    menuButton.setAttribute("aria-expanded", String(menuOpen));
  });
  listen(menu, "click", (event) => {
    const action = event.target?.closest?.("[data-enrich-action]")?.dataset.enrichAction;
    closeMenu();
    if (action === "prompt") openPrompt();
    else if (action === "prompt-settings") openPromptSettings();
    else if (action === "ai-settings") openAiSettings();
  });
  listen(document, "click", () => { if (menuOpen) closeMenu(); });
  listen(document, "keydown", (event) => {
    if (event.key !== "Escape" || !menuOpen) return;
    event.preventDefault();
    closeMenu();
  });
  listen(screenReview, "click", () => { if (menuOpen) closeMenu(); });
  listen(screenFields, "click", () => { if (menuOpen) closeMenu(); });
  listen(screenPrompt, "click", () => { if (menuOpen) closeMenu(); });
  listen(fieldsButton, "click", openFields);
  listen(fieldsBack, "click", leaveFields);
  listen(fieldsReset, "click", resetFieldsDefaults);
  listen(fieldsRegenerate, "click", () => { regenerateFields(); });
  listen(acceptAllButton, "click", acceptAll);
  listen(statusTabs, "keydown", (event) => {
    const tab = event.target?.closest?.("[data-status-tab]");
    if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (busy || applying) return;
    const current = STATUS_ORDER.indexOf(tab.dataset.statusTab);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? STATUS_ORDER.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + STATUS_ORDER.length) % STATUS_ORDER.length;
    const nextStatus = STATUS_ORDER[next];
    switchStatus(nextStatus);
    statusTabs.querySelector(`[data-status-tab="${nextStatus}"]`)?.focus();
  });
  listen(railNode, "keydown", (event) => {
    const tab = event.target?.closest?.("[data-field-tab]");
    if (!tab || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (busy || applying) return;
    const entry = currentEntry();
    if (!entry?.scope.length) return;
    const current = entry.scope.indexOf(tab.dataset.fieldTab);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? entry.scope.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + entry.scope.length) % entry.scope.length;
    activeField = entry.scope[next];
    renderRail();
    renderDetail();
    railNode.querySelector(`[data-field-tab="${activeField}"]`)?.focus();
  });
  listen(regenerateButton, "click", () => {
    if (mode === "field") {
      const item = fieldInfo(fieldId);
      openRefineDialog({
        title: `Regenerate ${item.label}`,
        subtitle: `Use the current suggestion and your instruction to improve only ${item.label}.`,
        confirm: (instruction) => {
          if (singleResult) return runFieldGeneration({ regenerate: true, refinement: instruction });
          return runFieldGeneration();
        },
      });
    } else {
      const entry = currentEntry();
      const accepted = [...(entry?.accepted || [])].filter((field) => entry?.result?.changes.some((change) => change.field === field));
      const targetLabel = accepted.length
        ? `${accepted.length} accepted fields`
        : `all ${STATUS_NAMES[activeStatus] || ""} fields`;
      openRefineDialog({
        title: accepted.length ? "Regenerate accepted fields" : "Regenerate status fields",
        subtitle: `Use the current suggestions and your instruction to update ${targetLabel}.`,
        confirm: (instruction) => regenerateSelected(instruction),
      });
    }
  });
  listen(regenerateFieldButton, "click", () => {
    if (mode !== "task" || !activeField) return;
    const item = fieldInfo(activeField);
    openRefineDialog({
      title: `Regenerate ${item.label}`,
      subtitle: `Use the current suggestion and your instruction to improve only ${item.label}.`,
      confirm: (instruction) => regenerateTaskField(activeField, instruction),
    });
  });
  listen(applyButton, "click", () => {
    if (mode === "field") return applySingleField();
    const entry = currentEntry();
    if (!entry?.result) return generateStatus(activeStatus, { targets: entry?.scope || [] });
    return applyAccepted();
  });
  listen(afterInput, "input", () => {
    if (busy || applying || applied) return;
    if (mode === "field") {
      if (!singleResult) return;
      singleAfter = afterInput.value;
      renderFooter();
      return;
    }
    const entry = currentEntry();
    const change = activeChange();
    if (!entry || !change) return;
    change.after = afterInput.value;
    entry.accepted.delete(change.field);
    renderRail();
    renderFooter();
  });
  listen(dialog, "cancel", (event) => {
    event.preventDefault();
    if (menuOpen) { closeMenu(); return; }
    if (screen !== "review" && !applying) { previewSequence += 1; previewController?.abort(); previewController = null; pendingScope = null; screen = "review"; render(); return; }
    if (!applying) close();
  });
  listen(promptSettings, "click", () => openPromptSettings());
  listen(promptCopy, "click", async () => {
    if (!previewResult) return;
    const text = `=== System prompt ===\n${previewResult.system_prompt}\n\n=== User prompt ===\n${previewResult.user_prompt}`;
    try {
      await navigator.clipboard.writeText(text);
      promptStatus.textContent = "Prompt copied.";
    } catch {
      promptStatus.textContent = "Copy failed; select the prompt text manually.";
    }
  });
  listen(promptBack, "click", leavePrompt);
  listen(refineClose, "click", closeRefineDialog);
  listen(refineCancel, "click", closeRefineDialog);
  listen(refineDialog, "cancel", (event) => { event.preventDefault(); closeRefineDialog(); });
  listen(refineForm, "submit", async (event) => {
    event.preventDefault();
    const action = pendingRefine;
    const instruction = refineText.value;
    pendingRefine = null;
    if (refineDialog.open) refineDialog.close();
    if (action) await action(instruction);
  });

  async function open(nextMode, field = null) {
    if (disposed) return;
    mode = nextMode;
    fieldId = field;
    resetState();
    updateHeader();
    if (!dialog.open) dialog.showModal();
    await Promise.resolve();
    if (disposed) return;
    await loadSettingsAndMaybeGenerate({ autoGenerate: true, guideSetup: true });
  }

  async function openTaskResult(result) {
    if (disposed) return;
    mode = "task";
    fieldId = null;
    resetState();
    updateHeader();
    if (!dialog.open) dialog.showModal();
    await Promise.resolve();
    if (disposed) return;
    await loadSettingsAndMaybeGenerate({ autoGenerate: false, guideSetup: false, preloadedResult: result });
  }

  function dispose() {
    disposed = true;
    sequence += 1;
    previewSequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false;
    closeMenu();
    listeners.abort();
    closeRefineDialog();
    if (dialog.open) dialog.close();
  }

  return {
    openField: (field) => open("field", field),
    openTask: () => open("task", null),
    openTaskResult,
    close, dispose, refreshSettings, cancelGeneration: close,
  };
}
