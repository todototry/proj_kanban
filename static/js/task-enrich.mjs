import { improveTaskField, improveWholeTask, loadAiSettings, previewAiPrompt } from "./ai-api.mjs";
import { el } from "./ui.mjs";

const KIND_LABEL = { wording: "Wording only", evidence: "Makes evidence explicit", proposal: "New requirement — review" };
const FALLBACK_LABELS = {
  title: "Title", description: "Description", attention_note: "Attention note",
  "checks.pain": "Pain", "checks.value": "Value", "checks.scope": "Scope",
  "checks.deliverable": "Deliverable", "checks.criteria": "Criteria", "checks.who": "Who",
  "checks.ship": "Ship", "checks.approach": "Approach", "checks.find": "Find",
  "checks.risk": "Risk", "checks.stuck": "Stuck", "checks.wait": "Dependency",
  "checks.verify": "Verify", "checks.fit": "Fit", "checks.next": "Next",
};
const FALLBACK_LIMITS = { title: 200, description: 4000, attention_note: 500 };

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

export function buildFieldImproveRequest({ requestId, taskId, field, taskContext, projectTitle = "", related = [], refinement = "", previousValue = null }) {
  return {
    schema_version: 1,
    request_id: requestId,
    task_id: taskId,
    field,
    task: taskPayloadFields(taskContext),
    context: {
      project_title: String(projectTitle ?? ""),
      related: (related || []).map((item) => ({ title: String(item.title ?? ""), status: item.status, relation: item.relation })),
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
      related: (related || []).map((item) => ({ title: String(item.title ?? ""), status: item.status, relation: item.relation })),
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

/** Popup for one field (openField) or the whole task (openTask); opening generates immediately. */
export function createTaskEnrichPopup({
  taskId, projectTitle, getContext, getRelated, applyFields, isActive,
  openAiSettings = () => {},
  openPromptSettings = () => {},
  loadSettings = loadAiSettings,
  generateField = improveTaskField,
  generateTask = improveWholeTask,
  previewPrompt = previewAiPrompt,
}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("task-enrich-dialog"), titleNode = $("task-enrich-title");
  const closeButton = $("task-enrich-close"), doneButton = $("task-enrich-done");
  const statusNode = $("task-enrich-status"), errorNode = $("task-enrich-error");
  const setup = $("task-enrich-setup"), setupText = $("task-enrich-setup-text");
  const targetFieldset = $("task-enrich-targets"), targetGrid = $("task-enrich-target-grid");
  const preview = $("task-enrich-preview"), summaryHost = $("task-enrich-summary");
  const singleHost = $("task-enrich-single"), beforeNode = $("task-enrich-before"), afterInput = $("task-enrich-after");
  const rowsHost = $("task-enrich-rows"), questionsHost = $("task-enrich-questions"), warningNode = $("task-enrich-warning");
  const refineDialog = $("task-enrich-refine-dialog"), refineForm = $("task-enrich-refine-form");
  const refineTitle = $("task-enrich-refine-title"), refineSubtitle = $("task-enrich-refine-subtitle");
  const refineText = $("task-enrich-refine-text"), refineError = $("task-enrich-refine-error");
  const refineClose = $("task-enrich-refine-close"), refineCancel = $("task-enrich-refine-cancel");
  const openSettingsButton = $("task-enrich-open-settings"), regenerateButton = $("task-enrich-regenerate"), applyButton = $("task-enrich-apply");
  const promptDetails = $("task-enrich-prompt-details"), promptMeta = $("task-enrich-prompt-meta");
  const promptStatus = $("task-enrich-prompt-status"), promptError = $("task-enrich-prompt-error");
  const promptSystem = $("task-enrich-prompt-system"), promptUser = $("task-enrich-prompt-user");
  const promptCopy = $("task-enrich-prompt-copy"), promptSettings = $("task-enrich-prompt-settings");
  const listeners = new AbortController();
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal: listeners.signal });

  let projection = null, settingsLoaded = false, busy = false, applying = false, disposed = false;
  let sequence = 0, requestController = null;
  let mode = "field", fieldId = null, hasResult = false;
  let fieldResult = null, afterValue = "", summary = "";
  let selectedTargets = new Set(), targetsInitialized = false;
  let rows = [], questions = [], warnings = [];
  let errorMessage = "", notice = "", state = "idle", applied = false;
  let pendingRefine = null;
  let rowRefs = new Map();
  let lastPreviewPayload = null, previewResult = null, previewSequence = 0, previewController = null;

  const fieldContract = () => projection?.field_contract || [];
  const fieldInfo = (id) => fieldContract().find((item) => item.id === id)
    || { id, label: FALLBACK_LABELS[id] || id, limit: FALLBACK_LIMITS[id] || 4000 };

  function setupProblem() {
    if (!settingsLoaded) return "Loading AI settings…";
    if (!projection) return "AI settings could not be loaded. Open AI settings and try again.";
    if (projection.config_error && !projection.configured) return projection.config_error;
    if (!projection.configured) return "AI is not configured yet. Click ✨ in the top bar to add a loopback endpoint.";
    return "";
  }

  function updateHeader() {
    titleNode.textContent = mode === "task" ? "AI improve task" : `Improve ${fieldInfo(fieldId).label}`;
  }

  function currentPreviewPayload() {
    if (lastPreviewPayload) return lastPreviewPayload;
    const context = getContext();
    const requestId = globalThis.crypto.randomUUID();
    const related = typeof getRelated === "function" ? getRelated() : [];
    if (mode === "field") {
      return {
        kind: "field",
        request: buildFieldImproveRequest({ requestId, taskId, field: fieldId, taskContext: context, projectTitle, related }),
      };
    }
    return {
      kind: "task",
      request: buildTaskImproveRequest({
        requestId, taskId, taskContext: context, projectTitle, related,
        targets: [...selectedTargets],
      }),
    };
  }

  function clearPromptPanel() {
    previewSequence += 1;
    previewController?.abort();
    previewController = null;
    previewResult = null;
    if (promptDetails) promptDetails.open = false;
    if (promptSystem) promptSystem.textContent = "";
    if (promptUser) promptUser.textContent = "";
    if (promptMeta) promptMeta.textContent = "";
    if (promptStatus) promptStatus.textContent = "";
    if (promptError) { promptError.textContent = ""; promptError.hidden = true; }
    if (promptCopy) promptCopy.disabled = true;
  }

  async function loadPromptPreview() {
    if (disposed || !dialog.open || !promptDetails?.open) return;
    const active = ++previewSequence;
    const payload = currentPreviewPayload();
    previewController = new AbortController();
    previewResult = null;
    promptError.textContent = "";
    promptError.hidden = true;
    promptMeta.textContent = "";
    promptSystem.textContent = "";
    promptUser.textContent = "";
    promptCopy.disabled = true;
    promptStatus.textContent = "Loading prompt…";
    try {
      const response = await previewPrompt(payload.kind, payload.request, { signal: previewController.signal });
      if (disposed || active !== previewSequence || !promptDetails.open) return;
      previewResult = response;
      promptSystem.textContent = String(response.system_prompt ?? "");
      promptUser.textContent = String(response.user_prompt ?? "");
      const endpoint = response.endpoint;
      const endpointText = endpoint
        ? `${endpoint.protocol} · ${endpoint.model} · ${endpoint.base_url}`
        : "No endpoint configured";
      promptMeta.textContent = `Prompt ${response.prompt_version} · revision ${response.prompt_revision} · ${endpointText}`;
      promptStatus.textContent = `Editable config: ${response.prompt_path || "prompts/task-ai-enrichment.json"}`;
      promptCopy.disabled = false;
    } catch (error) {
      if (disposed || active !== previewSequence) return;
      previewResult = null;
      promptStatus.textContent = "";
      promptError.textContent = error?.message || String(error);
      promptError.hidden = false;
    }
  }

  function refreshPromptPreview() {
    lastPreviewPayload = null;
    if (promptDetails?.open) loadPromptPreview();
  }

  function renderFooter() {
    const problem = setupProblem();
    openSettingsButton.hidden = !(problem && settingsLoaded);
    regenerateButton.hidden = Boolean(problem) || state === "loading" || state === "idle";
    regenerateButton.disabled = busy || applying || (mode === "task" && !selectedTargets.size);
    applyButton.hidden = Boolean(problem) || !hasResult || mode !== "field";
    if (mode === "field") {
      const value = afterValue.trim();
      const unchanged = Boolean(fieldResult) && value === String(fieldResult.before ?? "").trim();
      applyButton.disabled = !value || unchanged || busy || applying || applied;
    }
    applyButton.textContent = "Apply";
    regenerateButton.textContent = mode === "task" ? "Regenerate selected" : "Regenerate";
    doneButton.disabled = applying;
    closeButton.disabled = applying;
    if (problem || state === "loading") statusNode.textContent = "";
    else if (state === "generating") statusNode.textContent = "Generating suggestions…";
    else if (state === "applying") statusNode.textContent = "Applying to draft and saving…";
    else statusNode.textContent = notice;
    const fieldUnchanged = mode === "field" && fieldResult && afterValue.trim() === String(fieldResult.before ?? "").trim();
    if (!problem && state !== "generating" && state !== "applying" && fieldUnchanged) {
      statusNode.textContent = "No useful change suggested.";
    }
    statusNode.hidden = !statusNode.textContent;
    if (mode === "field" && fieldResult) {
      afterInput.maxLength = fieldInfo(fieldId).limit;
      afterInput.disabled = busy || applying || applied;
    }
  }

  function renderRows() {
    rowsHost.replaceChildren();
    rowRefs = new Map();
    for (const row of rows) {
      const item = fieldInfo(row.change.field);
      const before = el("div", { class: "ai-before", tabindex: "0", "aria-label": `Current ${item.label}` }, [row.change.before || "Not answered"]);
      const after = el("textarea", { rows: 2, maxlength: item.limit, "aria-label": `Suggested ${item.label}` }, [row.after]);
      const reason = el("p", { class: "field-hint" }, [row.change.reason || "Review this suggestion."]);
      const kind = el("span", { class: "ai-kind" }, [KIND_LABEL[row.change.kind] || "Review"]);
      const applyRowButton = el("button", { type: "button", class: "button secondary ai-row-apply", "aria-label": `Apply ${item.label} suggestion` }, ["Apply"]);
      const regenerateRowButton = el("button", { type: "button", class: "button quiet ai-row-regenerate", "aria-label": `Regenerate ${item.label} suggestion` }, ["Regenerate"]);
      const rowActions = el("div", { class: "ai-row-actions" }, [applyRowButton, regenerateRowButton]);
      const node = el("div", { class: "ai-change-row", "data-ai-field": row.change.field }, [
        el("div", { class: "ai-change-head" }, [el("strong", {}, [item.label]), kind]),
        el("div", { class: "ai-diff" }, [
          el("div", { class: "ai-side" }, [el("span", { class: "field-hint" }, ["Current"]), before]),
          el("div", { class: "ai-side ai-suggested-side" }, [
            el("div", { class: "ai-suggested-head" }, [el("span", { class: "field-hint" }, ["Suggested"]), rowActions]),
            after,
          ]),
        ]),
        reason,
      ]);
      applyRowButton.addEventListener("click", () => applyRow(row));
      regenerateRowButton.addEventListener("click", () => openRefineDialog({
        title: `Regenerate ${item.label}`,
        subtitle: `Use the current suggestion and your instruction to improve only ${item.label}.`,
        confirm: (instruction) => regenerateRow(row, instruction),
      }));
      after.addEventListener("input", () => { row.after = after.value; });
      rowsHost.append(node);
      rowRefs.set(row.change.field, { applyRowButton, regenerateRowButton, after, node });
    }
  }

  function initializeTargets() {
    const contract = fieldContract().map((item) => item.id);
    const status = getContext()?.status;
    const defaults = projection?.stage_defaults?.[status] || projection?.stage_defaults?.defining || contract;
    selectedTargets = new Set(defaults.filter((field) => contract.includes(field)));
    targetsInitialized = true;
  }

  function renderTargets() {
    const show = mode === "task" && !setupProblem();
    targetFieldset.hidden = !show;
    if (!show) return;
    targetGrid.replaceChildren();
    const legend = targetFieldset.querySelector("legend");
    if (legend) legend.textContent = `Fields to improve (${selectedTargets.size} selected)`;
    for (const item of fieldContract()) {
      const checkbox = el("input", { type: "checkbox", value: item.id, "data-target-field": item.id, checked: selectedTargets.has(item.id) });
      checkbox.disabled = busy || applying;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedTargets.add(item.id); else selectedTargets.delete(item.id);
        if (legend) legend.textContent = `Fields to improve (${selectedTargets.size} selected)`;
        if (hasResult) notice = "Field selection changed. Click Regenerate to update suggestions.";
        refreshPromptPreview();
        renderFooter();
      });
      targetGrid.append(el("label", { class: "checkbox-field" }, [checkbox, el("span", {}, [item.label])]));
    }
  }

  function render() {
    updateHeader();
    const problem = setupProblem();
    setup.hidden = !problem;
    setupText.textContent = problem;
    errorNode.textContent = errorMessage;
    errorNode.hidden = !errorMessage;
    renderTargets();
    preview.hidden = !hasResult;
    if (mode === "field") {
      summaryHost.hidden = true;
      summaryHost.replaceChildren();
      singleHost.hidden = !fieldResult;
      rowsHost.hidden = true;
      if (fieldResult) {
        beforeNode.textContent = fieldResult.before || "Not answered";
        if (afterInput.value !== afterValue) afterInput.value = afterValue;
      }
    } else {
      singleHost.hidden = true;
      rowsHost.hidden = !rows.length;
      summaryHost.hidden = false;
      summaryHost.replaceChildren();
      if (summary) summaryHost.append(el("p", { class: "ai-main-issue" }, [summary]));
      if (hasResult && !rows.length) summaryHost.append(el("p", { class: "ai-no-change" }, ["No useful changes suggested."]));
      for (const row of rows) {
        const local = rowRefs.get(row.change.field);
        if (!local) continue;
        local.applyRowButton.disabled = busy || applying || row.applied;
        local.applyRowButton.textContent = row.applied ? "Applied" : "Apply";
        local.regenerateRowButton.disabled = busy || applying || row.applied;
        local.after.disabled = busy || applying || row.applied;
        local.node.classList.toggle("is-applied", row.applied);
      }
    }
    questionsHost.replaceChildren();
    questionsHost.hidden = !questions.length;
    if (questions.length) {
      questionsHost.append(el("h4", {}, ["Questions for you"]), el("ul", {}, questions.map((question) => el("li", {}, [question]))));
    }
    warningNode.hidden = !warnings.length;
    warningNode.textContent = warnings.join(" ");
    renderFooter();
  }

  function resetState() {
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false; state = "idle";
    hasResult = false; fieldResult = null; afterValue = ""; summary = "";
    selectedTargets = new Set(); targetsInitialized = false;
    rows = []; questions = []; warnings = [];
    errorMessage = ""; notice = ""; applied = false; pendingRefine = null;
    rowRefs = new Map();
    lastPreviewPayload = null;
    rowsHost.replaceChildren();
    questionsHost.replaceChildren();
    summaryHost.replaceChildren();
    afterInput.value = "";
    clearPromptPanel();
    if (refineDialog.open) refineDialog.close();
  }

  async function runImprovement({ regenerate = false, refinement: refinementInstruction = "" } = {}) {
    if (busy || applying || disposed) return;
    if (setupProblem()) { render(); return; }
    const context = getContext();
    const requestId = globalThis.crypto.randomUUID();
    const related = typeof getRelated === "function" ? getRelated() : [];
    const refinement = regenerate ? String(refinementInstruction ?? "").trim() : "";
    if (mode === "task" && !selectedTargets.size) {
      errorMessage = "Select at least one field to improve.";
      render();
      return;
    }
    const payload = mode === "field"
      ? buildFieldImproveRequest({
        requestId, taskId, field: fieldId, taskContext: context, projectTitle, related,
        refinement, previousValue: regenerate && hasResult ? afterValue : null,
      })
      : buildTaskImproveRequest({
        requestId, taskId, taskContext: context, projectTitle, related,
        refinement,
        targets: [...selectedTargets],
        previousChanges: regenerate && hasResult
          ? rows.filter((row) => selectedTargets.has(row.change.field)).map((row) => ({ field: row.change.field, before: row.change.before, after: row.after, reason: row.change.reason, kind: row.change.kind }))
          : [],
      });
    lastPreviewPayload = { kind: mode, request: structuredClone(payload) };
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "generating"; errorMessage = ""; notice = "";
    render();
    try {
      const response = mode === "field"
        ? await generateField(payload, { signal: requestController.signal })
        : await generateTask(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      if (!response || response.request_id !== requestId || response.task_id !== taskId) {
        throw new Error("The AI response did not match this task request.");
      }
      if (mode === "field") {
        if (response.field !== fieldId || typeof response.before !== "string" || typeof response.after !== "string") {
          throw new Error("The AI response did not match this field request.");
        }
        fieldResult = { before: response.before, after: response.after };
        afterValue = response.after;
        summary = "";
      } else {
        if (!Array.isArray(response.changes) || typeof response.summary !== "string") {
          throw new Error("The AI returned an unexpected task review.");
        }
        summary = response.summary;
        rows = response.changes.map((change) => ({
          change: { ...change },
          after: change.after,
          applied: false,
        }));
        renderRows();
      }
      questions = Array.isArray(response.questions) ? response.questions : [];
      warnings = Array.isArray(response.warnings) ? response.warnings : [];
      hasResult = true; state = "preview"; applied = false;
      errorMessage = ""; notice = "";
    } catch (error) {
      if (disposed || active !== sequence) return;
      state = "failed";
      errorMessage = error?.message || String(error);
    } finally {
      if (!disposed && active === sequence) {
        busy = false; requestController = null;
        render();
        if (promptDetails?.open) loadPromptPreview();
      }
    }
  }

  async function loadSettingsAndMaybeGenerate({ autoGenerate = true, guideSetup = false } = {}) {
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
    if (mode === "task" && !targetsInitialized) initializeTargets();
    if (autoGenerate && projection?.configured) await runImprovement();
    else {
      state = "idle"; render();
      if (guideSetup && setupProblem()) openAiSettings();
    }
  }

  async function refreshSettings() {
    if (disposed || !dialog.open) return;
    await loadSettingsAndMaybeGenerate({ autoGenerate: !hasResult && !busy });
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

  async function regenerateRow(row, instruction) {
    if (busy || applying || row.applied || mode !== "task") return;
    const context = getContext();
    const field = row.change.field;
    const item = fieldInfo(field);
    const requestId = globalThis.crypto.randomUUID();
    const payload = buildTaskImproveRequest({
      requestId, taskId, taskContext: context, projectTitle,
      related: typeof getRelated === "function" ? getRelated() : [],
      refinement: String(instruction ?? "").trim(),
      targets: [field],
      previousChanges: [{
        field, before: row.change.before, after: row.after,
        reason: row.change.reason, kind: row.change.kind,
      }],
    });
    lastPreviewPayload = { kind: "task", request: structuredClone(payload) };
    requestController = new AbortController();
    const active = ++sequence;
    busy = true; state = "generating"; errorMessage = ""; notice = "";
    render();
    try {
      const response = await generateTask(payload, { signal: requestController.signal });
      if (disposed || active !== sequence || !isActive()) return;
      if (!response || response.request_id !== requestId || response.task_id !== taskId || !Array.isArray(response.changes)) {
        throw new Error("The AI response did not match this field request.");
      }
      const change = response.changes.find((item) => item.field === field);
      if (change) {
        row.change = { ...change };
        row.after = change.after;
        row.applied = false;
        notice = `Regenerated ${item.label}.`;
      } else {
        notice = `No useful change suggested for ${item.label}.`;
      }
      questions = Array.isArray(response.questions) ? response.questions : questions;
      warnings = Array.isArray(response.warnings) ? response.warnings : [];
      state = "preview";
    } catch (error) {
      if (disposed || active !== sequence) return;
      state = "failed";
      errorMessage = error?.message || String(error);
    } finally {
      if (!disposed && active === sequence) {
        busy = false; requestController = null;
        renderRows();
        render();
        if (promptDetails?.open) loadPromptPreview();
      }
    }
  }

  async function applyRow(row) {
    if (busy || applying || row.applied || mode !== "task") return;
    const context = getContext();
    const field = row.change.field;
    const item = fieldInfo(field);
    const value = String(row.after ?? "").trim();
    if (!value) { errorMessage = `A suggestion for ${item.label} cannot be empty.`; render(); return; }
    if (value.length > item.limit) {
      errorMessage = `${item.label} must be ${item.limit.toLocaleString()} characters or fewer.`;
      render();
      return;
    }
    if (fieldValue(context, field) !== String(row.change.before ?? "")) {
      errorMessage = "This field changed after generation. Regenerate before applying.";
      render();
      return;
    }
    if (value === String(row.change.before ?? "").trim()) {
      notice = `No useful change suggested for ${item.label}.`;
      render();
      return;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields({ [field]: value }, { [field]: row.change.before });
      if (disposed) return;
      row.applied = true; state = "preview";
      notice = `Applied ${item.label} to draft and saved.`;
    } catch (error) {
      if (disposed) return;
      if (error?.valuesApplied) {
        row.applied = true; state = "save_failed";
        errorMessage = "Applied to draft, but saving failed. Your draft is still here; close this dialog and use Retry.";
      } else {
        state = "failed";
        errorMessage = error?.message || `The ${item.label} suggestion could not be applied.`;
      }
    } finally {
      applying = false; busy = false;
      if (!disposed && dialog.open) render();
    }
  }

  async function applySelection() {
    if (busy || applying || applied || mode !== "field" || !fieldResult) return;
    const context = getContext();
    const value = afterValue.trim();
    if (!value) { errorMessage = "The suggestion cannot be empty."; render(); return; }
    const item = fieldInfo(fieldId);
    if (value.length > item.limit) {
      errorMessage = `${item.label} must be ${item.limit.toLocaleString()} characters or fewer.`;
      render();
      return;
    }
    if (value === String(fieldResult.before ?? "").trim()) { renderFooter(); return; }
    if (fieldValue(context, fieldId) !== String(fieldResult.before ?? "")) {
      errorMessage = "This field changed after generation. Regenerate before applying.";
      render();
      return;
    }
    applying = true; busy = true; state = "applying"; errorMessage = ""; notice = "";
    render();
    try {
      await applyFields({ [fieldId]: value }, { [fieldId]: fieldResult.before });
      if (disposed) return;
      if (dialog.open) dialog.close();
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

  function fieldValue(context, field) {
    if (field === "title") return String(context.title ?? "");
    if (field === "description") return String(context.description ?? "");
    if (field === "attention_note") return String(context.attention_note ?? "");
    if (field.startsWith("checks.")) return String(context.checks?.[field.slice("checks.".length)] ?? "");
    return "";
  }

  function close() {
    if (applying) return;
    sequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false;
    if (dialog.open) dialog.close();
  }

  listen(closeButton, "click", close);
  listen(doneButton, "click", close);
  listen(openSettingsButton, "click", () => openAiSettings());
  listen(promptDetails, "toggle", () => {
    if (promptDetails.open) loadPromptPreview();
    else { previewSequence += 1; previewController?.abort(); previewController = null; }
  });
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
  listen(promptSettings, "click", () => openPromptSettings());
  listen(regenerateButton, "click", () => {
    if (mode === "field") {
      const item = fieldInfo(fieldId);
      openRefineDialog({
        title: `Regenerate ${item.label}`,
        subtitle: `Use the current suggestion and your instruction to improve only ${item.label}.`,
        confirm: (instruction) => {
          if (hasResult) return runImprovement({ regenerate: true, refinement: instruction });
          return runImprovement();
        },
      });
    } else {
      openRefineDialog({
        title: "Regenerate selected fields",
        subtitle: "Use the current suggestions and your instruction to update the checked fields.",
        confirm: (instruction) => runImprovement({ regenerate: true, refinement: instruction }),
      });
    }
  });
  listen(applyButton, "click", () => applySelection());
  listen(afterInput, "input", () => { afterValue = afterInput.value; renderFooter(); });
  listen(dialog, "cancel", (event) => { event.preventDefault(); close(); });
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
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (disposed) return;
    await loadSettingsAndMaybeGenerate({ autoGenerate: true, guideSetup: true });
  }

  function dispose() {
    disposed = true;
    sequence += 1;
    previewSequence += 1;
    requestController?.abort();
    requestController = null;
    busy = false; applying = false;
    listeners.abort();
    if (refineDialog.open) refineDialog.close();
    if (dialog.open) dialog.close();
  }

  return {
    openField: (field) => open("field", field),
    openTask: () => open("task", null),
    close, dispose, refreshSettings, cancelGeneration: close,
  };
}
