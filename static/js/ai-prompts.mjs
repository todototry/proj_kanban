import { openDialog, showError } from "./ui.mjs";
import { loadAiPrompts, saveAiPrompts } from "./ai-api.mjs";

const $ = (id) => document.getElementById(id);

function draftFrom(projection) {
  const config = projection?.config || {};
  return {
    schema_version: 1,
    global_instructions: String(config.global_instructions || ""),
    field_instructions: { ...(config.field_instructions || {}) },
    field_templates: structuredClone(config.field_templates || {}),
  };
}

function templateEditable(field) {
  return field !== "title" && field !== "attention_note";
}

/** Prompt settings for the Git-tracked editable instruction layer, separate from private endpoint config. */
export function createAiPromptSettings({
  request = { load: loadAiPrompts, save: saveAiPrompts },
  onChange = () => {},
} = {}) {
  const dialog = $("ai-prompts-dialog"), form = $("ai-prompts-form");
  const pathNode = $("ai-prompts-path"), lockedList = $("ai-prompts-locked");
  const globalInput = $("ai-prompts-global");
  const fieldSelect = $("ai-prompts-field"), fieldInstructions = $("ai-prompts-field-instructions");
  const fieldTemplate = $("ai-prompts-field-template"), templateLabel = $("ai-prompts-template-label");
  const templateHint = $("ai-prompts-template-hint");
  const fieldReset = $("ai-prompts-field-reset");
  const statusNode = $("ai-prompts-status");
  let projection = null, draft = null, currentField = "description", busy = false, dirty = false;

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select, textarea")) control.disabled = value;
    if (!value) updateTemplateControl();
  }

  function markDirty() {
    dirty = true;
    form.dataset.edited = "true";
    statusNode.textContent = "Unsaved prompt changes. Saving writes the repository file; it does not create a Git commit.";
  }

  function updateTemplateControl() {
    const editable = templateEditable(currentField);
    fieldTemplate.disabled = busy || !editable;
    fieldTemplate.placeholder = editable ? "" : "Not editable here";
    if (currentField === "title") {
      templateHint.textContent = "Title has no bracket template; edit its field instructions instead.";
    } else if (currentField === "attention_note") {
      templateHint.textContent = "Attention note uses category templates. Edit field instructions here; edit the JSON file to override per category.";
    } else if (editable) {
      templateHint.textContent = "Optional override for this field's shadow-comment output template. Leave empty to keep the built-in template.";
    }
  }

  function syncFieldToDraft() {
    if (!draft || !currentField) return;
    const instructions = fieldInstructions.value.trim();
    if (instructions) draft.field_instructions[currentField] = instructions;
    else delete draft.field_instructions[currentField];
    if (templateEditable(currentField)) {
      const template = fieldTemplate.value.trim();
      if (template) draft.field_templates[currentField] = template;
      else delete draft.field_templates[currentField];
    }
  }

  function renderField() {
    if (!draft) return;
    fieldSelect.value = currentField;
    fieldInstructions.value = draft.field_instructions[currentField] || "";
    const template = draft.field_templates[currentField];
    fieldTemplate.value = typeof template === "string" ? template : "";
    updateTemplateControl();
  }

  function populate(next, message = "") {
    projection = next;
    draft = draftFrom(next);
    dirty = false;
    form.dataset.edited = "false";
    pathNode.textContent = next.path || "prompts/task-ai-enrichment.json";
    lockedList.replaceChildren(...(next.locked_rules || []).map((rule) => {
      const item = document.createElement("li");
      item.textContent = rule;
      return item;
    }));
    const contract = next.field_contract || [];
    fieldSelect.replaceChildren(...contract.map((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.label;
      return option;
    }));
    if (!contract.some((item) => item.id === currentField)) currentField = contract.find((item) => item.id === "description")?.id || contract[0]?.id || "description";
    globalInput.value = draft.global_instructions;
    renderField();
    statusNode.textContent = message || `Revision ${next.revision || "current"} · ${next.path || "prompts/task-ai-enrichment.json"}`;
    if (next.error) showError("ai-prompts-error", next.error);
    else showError("ai-prompts-error");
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
        draft = draftFrom(null);
        globalInput.value = "";
      }
      if (dialog.open) showError("ai-prompts-error", error?.message || String(error));
      statusNode.textContent = "";
    } finally {
      setBusy(false);
    }
  }

  async function saveAll() {
    if (busy) return;
    showError("ai-prompts-error");
    syncFieldToDraft();
    const cleanedInstructions = {};
    for (const [field, value] of Object.entries(draft.field_instructions || {})) {
      const text = String(value ?? "").trim();
      if (text) cleanedInstructions[field] = text;
    }
    const cleanedTemplates = {};
    for (const [field, value] of Object.entries(draft.field_templates || {})) {
      if (typeof value === "string") {
        const text = value.trim();
        if (text) cleanedTemplates[field] = text;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const nested = {};
        for (const [key, raw] of Object.entries(value)) {
          const text = String(raw ?? "").trim();
          if (text) nested[key] = text;
        }
        if (Object.keys(nested).length) cleanedTemplates[field] = nested;
      }
    }
    const payload = {
      schema_version: 1,
      global_instructions: draft.global_instructions.trim(),
      field_instructions: cleanedInstructions,
      field_templates: cleanedTemplates,
    };
    setBusy(true);
    try {
      const next = await request.save(payload);
      populate(next, `Saved to ${next.path || "prompts/task-ai-enrichment.json"}. Review with git diff and commit when ready.`);
      onChange(next);
    } catch (error) {
      showError("ai-prompts-error", error?.message || String(error));
    } finally {
      setBusy(false);
    }
  }

  form.addEventListener("input", (event) => {
    if (event.target === globalInput) draft.global_instructions = globalInput.value;
    markDirty();
    showError("ai-prompts-error");
  });
  form.addEventListener("change", (event) => {
    if (!busy && event.target !== fieldSelect) markDirty();
  });
  fieldSelect.addEventListener("change", () => {
    syncFieldToDraft();
    currentField = fieldSelect.value;
    renderField();
    showError("ai-prompts-error");
  });
  fieldReset.addEventListener("click", () => {
    syncFieldToDraft();
    delete draft.field_instructions[currentField];
    delete draft.field_templates[currentField];
    fieldInstructions.value = "";
    fieldTemplate.value = "";
    markDirty();
    renderField();
  });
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
