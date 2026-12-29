import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { setActiveAgentTab } from "./agent-tabs.mjs";

const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const DEFAULT_REQUEST = "按任务信息判断并推进；信息不足先询问。";

export function templateDraft(template = {}) {
  return {
    id: String(template.id ?? ""),
    label: String(template.label ?? ""),
    hint: String(template.hint ?? ""),
    target_field: String(template.target_field ?? "description"),
    prompt: String(template.prompt ?? ""),
  };
}

export function templatesPayload(templates = []) {
  return {
    templates: templates.map((item) => ({
      id: String(item.id ?? ""),
      label: String(item.label ?? ""),
      hint: String(item.hint ?? ""),
      target_field: String(item.target_field ?? ""),
      prompt: String(item.prompt ?? ""),
    })),
  };
}

export function templateIdFromLabel(label, existingIds = []) {
  const base = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "template";
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

/** Session keeps the original projection for dirty detection and failed-save retry. */
export function createAgentTemplateSession(projection) {
  const initial = (projection?.templates || []).map(templateDraft);
  const initialFooter = String(projection?.footer ?? projection?.prompt_footer ?? "");
  let draft = clone(initial);
  let footer = initialFooter;
  return {
    get draft() { return clone(draft); },
    get footer() { return footer; },
    get dirty() { return JSON.stringify(draft) !== JSON.stringify(initial) || footer !== initialFooter; },
    update(next) { draft = clone(next); },
    updateFooter(next) { footer = String(next ?? ""); },
    payload() { return { ...templatesPayload(draft), footer }; },
  };
}

export function renderOutputContract(targetField = "description") {
  const example = {
    schema: "kanban.result.v1",
    target_field: targetField || "description",
    summary: "一句话结论",
    content: "建议写入该字段的完整文本",
    evidence: ["path:line", "commit"],
    open_questions: ["待确认问题"],
  };
  return `## Output\n最终回复末尾输出一个 kanban.result.v1 JSON 代码块：\n\`\`\`json\n${JSON.stringify(example, null, 2)}\n\`\`\`\n`;
}

/** Render Request / Task / Output plus the configured footer as the complete editable Prompt. */
export function renderLaunchPrompt(taskSnapshot, template = null, footer = "") {
  const task = String(taskSnapshot ?? "").trimEnd();
  const request = String(template?.prompt ?? DEFAULT_REQUEST).trim() || DEFAULT_REQUEST;
  const base = `## Request\n${request}\n\n${task}\n\n${renderOutputContract(template?.target_field || "description")}`;
  const foot = String(footer ?? "");
  return foot.trim() ? `${base}\n\n${foot}\n` : base;
}

export function createAgentTemplates({ request = api, onChange = () => {}, onNavigate = () => {} } = {}) {
  const dialog = $("agent-templates-dialog");
  const form = $("agent-template-form");
  const listNode = $("agent-template-list");
  const labelInput = $("agent-template-label");
  const targetSelect = $("agent-template-target");
  const hintInput = $("agent-template-hint");
  const promptInput = $("agent-template-prompt");
  const footerInput = $("agent-templates-footer");
  const idNode = $("agent-template-id");
  const deleteButton = $("agent-template-delete");
  const statusNode = $("agent-templates-status");
  const pathNode = $("agent-templates-config-file");
  let projection = null;
  let session = null;
  let currentId = null;
  let busy = false;

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select, textarea")) control.disabled = value;
    if (!value) updateDelete();
  }

  function currentTemplate() {
    return session?.draft.find((item) => item.id === currentId) || null;
  }

  function updateDelete() {
    deleteButton.hidden = !currentTemplate();
    deleteButton.disabled = busy;
  }

  function capture() {
    if (!session) return;
    session.updateFooter(footerInput?.value ?? "");
    if (!currentId) return;
    const draft = session.draft;
    const item = draft.find((entry) => entry.id === currentId);
    if (!item) return;
    item.label = labelInput.value;
    item.hint = hintInput.value;
    item.target_field = targetSelect.value;
    item.prompt = promptInput.value;
    session.update(draft);
    statusNode.textContent = session.dirty ? "Unsaved changes." : "";
  }

  function fillForm() {
    const item = currentTemplate();
    if (!item) {
      for (const input of [labelInput, hintInput, promptInput]) input.value = "";
      idNode.textContent = "";
      updateDelete();
      return;
    }
    labelInput.value = item.label;
    targetSelect.value = item.target_field;
    hintInput.value = item.hint;
    promptInput.value = item.prompt;
    idNode.textContent = `id: ${item.id}`;
    updateDelete();
  }

  function renderList() {
    const draft = session?.draft || [];
    listNode.replaceChildren(...draft.map((item) => {
      const button = el("button", {
        type: "button",
        class: "agent-template-item",
        "data-template-id": item.id,
        "aria-pressed": String(item.id === currentId),
      }, [
        el("span", { class: "agent-template-item-label" }, [item.label || "(untitled)"]),
        el("small", {}, [`→ ${item.target_field || "—"}`]),
      ]);
      button.addEventListener("click", () => {
        capture();
        currentId = item.id;
        renderList();
        fillForm();
        statusNode.textContent = session.dirty ? "Unsaved changes." : "";
      });
      return button;
    }));
  }

  function populate(next, message = "") {
    projection = next;
    session = createAgentTemplateSession(next);
    if (footerInput) footerInput.value = session.footer;
    setActiveAgentTab(dialog, "templates");
    pathNode.textContent = `Shared config: ${next.config_file || "config/agent-prompts.json"}. Saving writes this tracked file; review and commit the diff in git.`;
    const fields = next.fields || [];
    targetSelect.replaceChildren(...fields.map((field) => el("option", { value: field }, [field])));
    if (!fields.includes(targetSelect.value) && fields.length) targetSelect.value = fields[0];
    if (!session.draft.some((item) => item.id === currentId)) currentId = session.draft[0]?.id || null;
    renderList();
    fillForm();
    statusNode.textContent = message || `Result contract: ${next.result_schema || "kanban.result.v1"}. Templates prefill a prompt only; they are not modes or gates.`;
    showError("agent-templates-error");
  }

  async function open() {
    if (busy || !dialog) return false;
    if (dialog.open) statusNode.textContent = "Loading templates…";
    showError("agent-templates-error");
    setBusy(true);
    try {
      const next = await request("/api/agent-templates");
      populate(next);
      openDialog("agent-templates-dialog");
      setActiveAgentTab(dialog, "templates");
      return true;
    } catch (error) {
      showError("agent-templates-error", error.message);
      statusNode.textContent = "";
      openDialog("agent-templates-dialog");
      setActiveAgentTab(dialog, "templates");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function requestClose() {
    if (busy) return false;
    capture();
    if (session?.dirty && !window.confirm("Discard unsaved Agent template changes?")) return false;
    dialog.close();
    return true;
  }

  function bind() {
    for (const button of dialog.querySelectorAll("[data-agent-templates-close]")) {
      button.addEventListener("click", () => requestClose());
    }
    for (const button of dialog.querySelectorAll("[data-agent-tab]")) {
      button.addEventListener("click", () => {
        const tab = button.dataset.agentTab;
        if (tab === "templates") {
          setActiveAgentTab(dialog, "templates");
          return;
        }
        if (busy || !requestClose()) return;
        onNavigate(tab);
      });
    }
    dialog.addEventListener("cancel", (event) => {
      if (busy || (session?.dirty && !window.confirm("Discard unsaved Agent template changes?"))) event.preventDefault();
    });
    for (const control of [labelInput, targetSelect, hintInput, promptInput, footerInput].filter(Boolean)) {
      control.addEventListener("input", capture);
      control.addEventListener("change", capture);
    }
    $("agent-template-new").addEventListener("click", () => {
      if (busy || !session) return;
      capture();
      const draft = session.draft;
      const id = templateIdFromLabel("new-template", draft.map((item) => item.id));
      draft.push({ id, label: "", hint: "", target_field: (projection?.fields || ["description"])[0] || "description", prompt: "" });
      session.update(draft);
      currentId = id;
      renderList();
      fillForm();
      statusNode.textContent = "Unsaved changes.";
      labelInput.focus();
    });
    deleteButton.addEventListener("click", () => {
      if (busy || !session || !currentId) return;
      const item = currentTemplate();
      if (item?.label && !window.confirm(`Delete template "${item.label}"?`)) return;
      const draft = session.draft.filter((entry) => entry.id !== currentId);
      session.update(draft);
      currentId = draft[0]?.id || null;
      renderList();
      fillForm();
      statusNode.textContent = "Unsaved changes.";
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || !session) return;
      capture();
      for (const item of session.draft) {
        if (!item.id) item.id = templateIdFromLabel(item.label, session.draft.filter((entry) => entry !== item).map((entry) => entry.id));
      }
      session.update(session.draft);
      if (!form.reportValidity()) return;
      showError("agent-templates-error");
      setBusy(true);
      try {
        const saved = await request("/api/agent-templates", { method: "PUT", body: session.payload() });
        const keepId = currentId;
        populate(saved, "Saved. Review and commit the tracked config/agent-prompts.json diff in git.");
        if (saved.templates?.some((item) => item.id === keepId)) {
          currentId = keepId;
          renderList();
          fillForm();
        }
        onChange(saved);
      } catch (error) {
        showError("agent-templates-error", error.message);
      } finally {
        setBusy(false);
      }
    });
  }

  bind();

  return {
    open,
    requestClose,
    get isOpen() { return dialog.open; },
    get busy() { return busy; },
  };
}
