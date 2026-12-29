import { openDialog, showError } from "./ui.mjs";
import { loadAiPrompts, saveAiPrompts } from "./ai-api.mjs";

const $ = (id) => document.getElementById(id);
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
const FALLBACK_FIELDS = Object.keys(FALLBACK_LABELS);
const FALLBACK_STAGE_DEFAULTS = {
  backlog: ["title", "description", "checks.pain", "checks.value", "checks.verify"],
  defining: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify"],
  in_progress: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.ship", "checks.approach", "checks.find", "checks.risk", "checks.verify"],
  blocked: ["title", "description", "attention_note", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.stuck", "checks.wait", "checks.verify"],
  delivering: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
  archived: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
};

function fallbackDraft() {
  const fields = {};
  for (const field of FALLBACK_FIELDS) {
    fields[field] = { question: "", instructions: "", template: field === "title" ? null : null };
  }
  return {
    schema_version: 2,
    system_prompts: { task: "", field: "" },
    global_instructions: "",
    fields,
    status_defaults: structuredClone(FALLBACK_STAGE_DEFAULTS),
  };
}

function templateEditable(field) {
  return field !== "title" && field !== "attention_note";
}

function orderFields(fieldIds, values) {
  const set = new Set(values);
  return fieldIds.filter((field) => set.has(field));
}

function cleanTemplateValue(field, value) {
  if (field === "title") return null;
  if (field === "attention_note" && value && typeof value === "object" && !Array.isArray(value)) {
    const nested = {};
    for (const [key, raw] of Object.entries(value)) {
      const text = String(raw ?? "").trim();
      if (text) nested[key] = text;
    }
    return Object.keys(nested).length ? nested : null;
  }
  if (typeof value === "string") return value.trim() || null;
  return null;
}

/** Prompt settings for the Git-tracked v2 prompt configuration, separate from private endpoint config. */
export function createAiPromptSettings({
  request = { load: loadAiPrompts, save: saveAiPrompts },
  onChange = () => {},
} = {}) {
  const dialog = $("ai-prompts-dialog"), form = $("ai-prompts-form");
  const pathNode = $("ai-prompts-path"), lockedList = $("ai-prompts-locked");
  const systemTask = $("ai-prompts-system-task"), systemField = $("ai-prompts-system-field");
  const systemTaskReset = $("ai-prompts-system-task-reset"), systemFieldReset = $("ai-prompts-system-field-reset");
  const globalInput = $("ai-prompts-global");
  const fieldSelect = $("ai-prompts-field"), fieldQuestion = $("ai-prompts-field-question");
  const fieldInstructions = $("ai-prompts-field-instructions");
  const fieldTemplate = $("ai-prompts-field-template"), templateHint = $("ai-prompts-template-hint");
  const fieldReset = $("ai-prompts-field-reset");
  const statusDefaultsHost = $("ai-prompts-status-defaults");
  const resetButton = $("ai-prompts-reset");
  const statusNode = $("ai-prompts-status");
  const tabs = [...dialog.querySelectorAll("[data-ai-prompts-tab]")];
  const panels = {
    system: $("ai-prompts-panel-system"),
    fields: $("ai-prompts-panel-fields"),
    statuses: $("ai-prompts-panel-statuses"),
  };
  let projection = null, draft = null, defaults = null, currentField = "description", busy = false, dirty = false;
  let section = "system";

  function contract() {
    const raw = Array.isArray(projection?.field_contract) && projection.field_contract.length ? projection.field_contract : [];
    const list = raw.map((item) => ({
      ...item,
      label: item.label || FALLBACK_LABELS[item.id] || item.id,
    }));
    if (!list.length) return FALLBACK_FIELDS.map((id) => ({ id, label: FALLBACK_LABELS[id] || id }));
    return list;
  }
  const fieldIds = () => contract().map((item) => item.id);

  function draftFrom(next) {
    const baseDefaults = structuredClone(next?.defaults || fallbackDraft());
    const config = next?.config || {};
    const ids = contract().map((item) => item.id);
    const fields = {};
    const configFields = config.fields && typeof config.fields === "object" ? config.fields : {};
    for (const field of ids) {
      const base = baseDefaults.fields?.[field] || { question: "", instructions: "", template: null };
      let source = configFields[field];
      if (!source && config.schema_version === 1) {
        source = {};
        if (config.field_instructions?.[field]) source.instructions = config.field_instructions[field];
        if (config.field_templates?.[field] !== undefined) source.template = config.field_templates[field];
      }
      source = source && typeof source === "object" ? source : {};
      fields[field] = {
        question: source.question !== undefined ? String(source.question ?? "") : String(base.question ?? ""),
        instructions: source.instructions !== undefined ? String(source.instructions ?? "") : String(base.instructions ?? ""),
        template: source.template !== undefined ? structuredClone(source.template) : structuredClone(base.template ?? null),
      };
    }
    const statusDefaults = {};
    const baseStatuses = config.schema_version === 2 && config.status_defaults && typeof config.status_defaults === "object"
      ? config.status_defaults : (baseDefaults.status_defaults || next?.stage_defaults || FALLBACK_STAGE_DEFAULTS);
    for (const status of STATUS_ORDER) {
      const base = (baseDefaults.status_defaults?.[status] || FALLBACK_STAGE_DEFAULTS[status]).filter((field) => ids.includes(field));
      const values = Array.isArray(baseStatuses?.[status]) ? baseStatuses[status].filter((field) => ids.includes(field)) : base;
      statusDefaults[status] = orderFields(ids, values.length ? values : base);
    }
    const configSystem = config.schema_version === 2 && config.system_prompts && typeof config.system_prompts === "object"
      ? config.system_prompts : {};
    return {
      schema_version: 2,
      system_prompts: {
        task: String(configSystem.task ?? baseDefaults.system_prompts?.task ?? ""),
        field: String(configSystem.field ?? baseDefaults.system_prompts?.field ?? ""),
      },
      global_instructions: String(config.global_instructions ?? baseDefaults.global_instructions ?? ""),
      fields,
      status_defaults: statusDefaults,
    };
  }

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select, textarea")) control.disabled = value;
    if (!value) applyFieldControlState();
  }

  function markDirty() {
    dirty = true;
    form.dataset.edited = "true";
    statusNode.textContent = "Unsaved prompt changes. Saving writes the repository file; it does not create a Git commit.";
  }

  function renderTabs() {
    for (const tab of tabs) {
      const selected = tab.dataset.aiPromptsTab === section;
      tab.classList.toggle("is-selected", selected);
      tab.setAttribute("aria-selected", String(selected));
    }
    for (const [key, panel] of Object.entries(panels)) {
      if (panel) panel.hidden = key !== section;
    }
  }

  function applyFieldControlState() {
    const editable = templateEditable(currentField);
    fieldTemplate.disabled = busy || !editable;
    fieldTemplate.placeholder = currentField === "title"
      ? "Not editable here"
      : currentField === "attention_note" ? "Category templates live in the prompt file" : "";
    if (currentField === "title") {
      templateHint.textContent = "Title has no bracket template; edit its field instructions instead.";
    } else if (currentField === "attention_note") {
      templateHint.textContent = "Attention note uses category templates. Edit field instructions here; edit the JSON file to override per category.";
    } else {
      templateHint.textContent = "Optional override for this field's shadow-comment output template. Leave empty to keep the built-in template.";
    }
  }

  function renderField() {
    if (!draft || !currentField) return;
    fieldSelect.value = currentField;
    const meta = draft.fields[currentField] || { question: "", instructions: "", template: null };
    fieldQuestion.value = meta.question || "";
    fieldInstructions.value = meta.instructions || "";
    if (currentField === "title") fieldTemplate.value = "";
    else if (currentField === "attention_note") {
      fieldTemplate.value = typeof meta.template === "string" ? meta.template : "";
    } else {
      fieldTemplate.value = typeof meta.template === "string" ? meta.template : "";
    }
    applyFieldControlState();
  }

  function renderStatusDefaults() {
    if (!draft) return;
    const ids = fieldIds();
    statusDefaultsHost.replaceChildren();
    for (const status of STATUS_ORDER) {
      const selected = new Set((draft.status_defaults[status] || []).filter((field) => ids.includes(field)));
      const row = document.createElement("div");
      row.className = "ai-ps-block";
      const title = document.createElement("label");
      title.dataset.statusCount = status;
      title.textContent = `${STATUS_NAMES[status]} (${selected.size} fields)`;
      const grid = document.createElement("div");
      grid.className = "ai-scope-grid";
      for (const item of contract()) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = item.id;
        input.dataset.statusField = item.id;
        input.dataset.status = status;
        input.checked = selected.has(item.id);
        input.disabled = busy;
        input.addEventListener("change", () => {
          const next = new Set(draft.status_defaults[status] || []);
          if (input.checked) next.add(item.id); else next.delete(item.id);
          draft.status_defaults[status] = orderFields(ids, [...next]);
          title.textContent = `${STATUS_NAMES[status]} (${draft.status_defaults[status].length} fields)`;
          markDirty();
          showError("ai-prompts-error");
        });
        label.append(input, document.createTextNode(item.label));
        grid.append(label);
      }
      row.append(title, grid);
      statusDefaultsHost.append(row);
    }
  }

  function renderInputs() {
    systemTask.value = draft.system_prompts.task;
    systemField.value = draft.system_prompts.field;
    globalInput.value = draft.global_instructions;
    renderField();
    renderStatusDefaults();
    renderTabs();
  }

  function populate(next, message = "") {
    projection = next;
    defaults = structuredClone(next.defaults || fallbackDraft());
    draft = draftFrom(next);
    dirty = false;
    form.dataset.edited = "false";
    pathNode.textContent = next.path || "prompts/task-ai-enrichment.json";
    lockedList.replaceChildren(...(next.locked_rules || []).map((rule) => {
      const item = document.createElement("li");
      item.textContent = rule;
      return item;
    }));
    const options = contract();
    fieldSelect.replaceChildren(...options.map((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.label;
      return option;
    }));
    if (!options.some((item) => item.id === currentField)) currentField = options.find((item) => item.id === "description")?.id || options[0]?.id || "description";
    renderInputs();
    if (next.error) showError("ai-prompts-error", next.error);
    else showError("ai-prompts-error");
    const source = next.is_default ? "Default config" : "Custom config";
    statusNode.textContent = message || `${source} · ${next.path || "prompts/task-ai-enrichment.json"} · Revision ${next.revision || "current"}`;
  }

  async function open() {
    if (dialog.open) return;
    openDialog("ai-prompts-dialog");
    statusNode.textContent = "Loading prompt settings…";
    showError("ai-prompts-error");
    setBusy(true);
    try {
      const next = await request.load();
      if (!dialog.open) return;
      populate(next);
    } catch (error) {
      if (!draft) {
        draft = draftFrom({ defaults: fallbackDraft() });
        defaults = structuredClone(fallbackDraft());
        renderInputs();
      }
      if (dialog.open) showError("ai-prompts-error", error?.message || String(error));
      statusNode.textContent = "";
    } finally {
      setBusy(false);
    }
  }

  function cleanedPayload() {
    const ids = fieldIds();
    const fields = {};
    for (const field of ids) {
      const meta = draft.fields[field] || { question: "", instructions: "", template: null };
      fields[field] = {
        question: String(meta.question ?? "").trim(),
        instructions: String(meta.instructions ?? "").trim(),
        template: cleanTemplateValue(field, meta.template),
      };
    }
    const statusDefaults = {};
    for (const status of STATUS_ORDER) {
      const selected = new Set(draft.status_defaults[status] || []);
      statusDefaults[status] = orderFields(ids, [...selected]);
    }
    return {
      schema_version: 2,
      system_prompts: {
        task: String(draft.system_prompts.task ?? "").trim(),
        field: String(draft.system_prompts.field ?? "").trim(),
      },
      global_instructions: String(draft.global_instructions ?? "").trim(),
      fields,
      status_defaults: statusDefaults,
    };
  }

  async function saveAll() {
    if (busy || !draft) return;
    showError("ai-prompts-error");
    const payload = cleanedPayload();
    setBusy(true);
    try {
      const next = await request.save(payload);
      populate(next, `Saved to ${next.path || "prompts/task-ai-enrichment.json"} · Revision ${next.revision || "current"}. Review with git diff and commit when ready.`);
      onChange(next);
    } catch (error) {
      showError("ai-prompts-error", error?.message || String(error));
      statusNode.textContent = "Save failed. Your edits are still here; fix the issue and retry.";
    } finally {
      setBusy(false);
    }
  }

  function resetAllDefaults() {
    if (busy || !projection) return;
    draft = draftFrom({ defaults: defaults || structuredClone(fallbackDraft()), config: structuredClone(defaults || fallbackDraft()) });
    dirty = true;
    form.dataset.edited = "true";
    renderInputs();
    showError("ai-prompts-error");
    statusNode.textContent = "Restored the default configuration. Save to write the repository file; it does not create a Git commit.";
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => { section = tab.dataset.aiPromptsTab; renderTabs(); });
  }
  systemTask.addEventListener("input", () => { if (!draft) return; draft.system_prompts.task = systemTask.value; markDirty(); showError("ai-prompts-error"); });
  systemField.addEventListener("input", () => { if (!draft) return; draft.system_prompts.field = systemField.value; markDirty(); showError("ai-prompts-error"); });
  globalInput.addEventListener("input", () => { if (!draft) return; draft.global_instructions = globalInput.value; markDirty(); showError("ai-prompts-error"); });
  fieldQuestion.addEventListener("input", () => { if (!draft) return; draft.fields[currentField].question = fieldQuestion.value; markDirty(); showError("ai-prompts-error"); });
  fieldInstructions.addEventListener("input", () => { if (!draft) return; draft.fields[currentField].instructions = fieldInstructions.value; markDirty(); showError("ai-prompts-error"); });
  fieldTemplate.addEventListener("input", () => {
    if (!draft || !templateEditable(currentField)) return;
    draft.fields[currentField].template = fieldTemplate.value;
    markDirty();
    showError("ai-prompts-error");
  });
  fieldSelect.addEventListener("change", () => {
    currentField = fieldSelect.value;
    renderField();
    showError("ai-prompts-error");
  });
  fieldReset.addEventListener("click", () => {
    if (!draft || busy) return;
    const base = defaults?.fields?.[currentField] || fallbackDraft().fields[currentField] || { question: "", instructions: "", template: null };
    draft.fields[currentField] = {
      question: String(base.question ?? ""),
      instructions: String(base.instructions ?? ""),
      template: structuredClone(base.template ?? null),
    };
    renderField();
    markDirty();
    showError("ai-prompts-error");
  });
  systemTaskReset.addEventListener("click", () => {
    if (!draft || busy) return;
    draft.system_prompts.task = String(defaults?.system_prompts?.task ?? "");
    systemTask.value = draft.system_prompts.task;
    markDirty();
    showError("ai-prompts-error");
  });
  systemFieldReset.addEventListener("click", () => {
    if (!draft || busy) return;
    draft.system_prompts.field = String(defaults?.system_prompts?.field ?? "");
    systemField.value = draft.system_prompts.field;
    markDirty();
    showError("ai-prompts-error");
  });
  resetButton.addEventListener("click", resetAllDefaults);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveAll();
  });
  for (const closeButton of dialog.querySelectorAll("[data-ai-prompts-close]")) {
    closeButton.addEventListener("click", () => { if (!busy) dialog.close(); });
  }
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); if (!busy) dialog.close(); });
  dialog.addEventListener("close", () => { showError("ai-prompts-error"); });

  return {
    open,
    get isOpen() { return dialog.open; },
    get busy() { return busy; },
    get dirty() { return dirty; },
    get projection() { return projection; },
  };
}
