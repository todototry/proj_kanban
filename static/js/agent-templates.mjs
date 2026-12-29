import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { setActiveAgentTab } from "./agent-tabs.mjs";

const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const DEFAULT_REQUEST = "按任务信息判断并推进；信息不足先询问。";
const DEFAULT_ARTIFACT_KINDS = ["commit", "file", "test_result", "benchmark", "dataset", "report", "metric", "command", "note", "link", "other"];
const STAGE_LABELS = { backlog: "Backlog", defining: "Defining", in_progress: "In progress", blocked: "Blocked", delivering: "Delivering", specialist: "Specialist" };

export function templateDraft(template = {}) {
  const targetFields = Array.isArray(template.target_fields)
    ? template.target_fields.map(String)
    : [String(template.target_field || template.target_fields || "description")];
  return {
    id: String(template.id ?? ""),
    label: String(template.label ?? ""),
    hint: String(template.hint ?? ""),
    stage: String(template.stage ?? "specialist"),
    objective: String(template.objective ?? template.hint ?? ""),
    target_fields: targetFields.filter(Boolean),
    expected_artifacts: Array.isArray(template.expected_artifacts)
      ? template.expected_artifacts.map(String)
      : ["note"],
    prompt: String(template.prompt ?? ""),
  };
}

export function templatesPayload(templates = []) {
  return {
    templates: templates.map((item) => ({
      id: String(item.id ?? ""),
      label: String(item.label ?? ""),
      hint: String(item.hint ?? ""),
      stage: String(item.stage ?? "specialist"),
      objective: String(item.objective ?? ""),
      target_fields: [...(item.target_fields || [])].map(String),
      expected_artifacts: [...(item.expected_artifacts || [])].map(String),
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

export function renderOutputContract(targetFields = null, expectedArtifacts = null) {
  let fields = targetFields;
  if (fields && typeof fields === "object" && !Array.isArray(fields)) fields = fields.target_fields;
  if (typeof fields === "string") fields = [fields];
  fields = (Array.isArray(fields) ? fields : []).filter((field) => field && field !== "class");
  if (!fields.length) fields = ["description", "next"];
  const exampleFields = fields.slice(0, 2);
  const proposals = exampleFields.map((field, index) => ({
    field,
    content: index === 0 ? "建议写入该字段的完整文本" : "……",
    reason: index === 0 ? "为什么建议这样修改" : "……",
    evidence: index === 0 ? ["path:line", "commit 4a91c2e"] : [],
  }));
  const example = {
    schema: "kanban.result.v2",
    summary: "一句话总结这个阶段的结果",
    field_proposals: proposals,
    artifacts: [
      { kind: "commit", subtype: "fix", label: "修复重试逻辑", location: "4a91c2e", summary: "修复重试文件句柄复用问题", metrics: [] },
      { kind: "benchmark", subtype: "failure_rate", label: "Benchmark run", location: "benchmarks/export-retry.json", summary: "大项目重试失败率从 8% 降到 0%", metrics: [{ name: "failure_rate", value: 0, unit: "ratio" }] },
    ],
    evidence: ["path:line", "commit 4a91c2e"],
    open_questions: ["待确认问题"],
  };
  return `## Output\n最终回复末尾输出一个 kanban.result.v2 JSON 代码块（field_proposals 可返回多个字段，artifacts 可带 subtype/metrics）：\n\`\`\`json\n${JSON.stringify(example, null, 2)}\n\`\`\`\n`;
}

/** Render Request / stage objective / Task snapshot / fields / artifacts / Output plus the footer. */
export function renderLaunchPrompt(taskSnapshot, template = null, footer = "") {
  const task = String(taskSnapshot ?? "").trimEnd();
  const request = String(template?.prompt ?? DEFAULT_REQUEST).trim() || DEFAULT_REQUEST;
  let base;
  if (template) {
    const objective = String(template.objective ?? template.hint ?? "").trim();
    const fields = Array.isArray(template.target_fields) ? template.target_fields : [];
    const expected = Array.isArray(template.expected_artifacts) ? template.expected_artifacts : [];
    base = `## Request\n${request}\n\n`;
    if (objective) base += `## 阶段目标\n${objective}\n\n`;
    base += `${task}\n\n`;
    base += `## 期望处理的字段（target_fields，可额外返回合理建议；最终按字段白名单校验）\n${fields.join(", ") || "(none)"}\n\n`;
    base += `## 期望产物（expected_artifacts，按 kind 匹配；subtype/metrics 可选）\n${expected.join(", ") || "(none)"}\n\n`;
    base += renderOutputContract(fields, expected);
  } else {
    base = `## Request\n${request}\n\n${task}\n\n${renderOutputContract(null)}`;
  }
  const foot = String(footer ?? "");
  return foot.trim() ? `${base}\n\n${foot}\n` : base;
}

export function stageLabel(stage) {
  return STAGE_LABELS[stage] || stage || "—";
}

export function createAgentTemplates({ request = api, onChange = () => {}, onNavigate = () => {} } = {}) {
  const dialog = $("agent-templates-dialog");
  const form = $("agent-template-form");
  const listNode = $("agent-template-list");
  const labelInput = $("agent-template-label");
  const stageSelect = $("agent-template-stage");
  const objectiveInput = $("agent-template-objective");
  const hintInput = $("agent-template-hint");
  const targetFieldsHost = $("agent-template-target-fields");
  const expectedArtifactsHost = $("agent-template-expected-artifacts");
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

  function checkedValues(host) {
    if (!host) return [];
    return [...host.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
  }

  function buildOptions(host, values, selected, labelFor = (value) => value) {
    if (!host) return;
    const selectedSet = new Set(selected || []);
    host.querySelectorAll("label").forEach((node) => node.remove());
    for (const value of values) {
      const input = el("input", { type: "checkbox", value, checked: selectedSet.has(value), "data-option-value": value });
      host.append(el("label", { class: "template-option" }, [input, el("span", {}, [labelFor(value)])]));
    }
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
    item.stage = stageSelect?.value || "specialist";
    item.objective = objectiveInput?.value ?? "";
    item.target_fields = checkedValues(targetFieldsHost);
    item.expected_artifacts = checkedValues(expectedArtifactsHost);
    item.prompt = promptInput.value;
    session.update(draft);
    statusNode.textContent = session.dirty ? "Unsaved changes." : "";
  }

  function fillForm() {
    const item = currentTemplate();
    if (!item) {
      for (const input of [labelInput, hintInput, objectiveInput, promptInput]) if (input) input.value = "";
      if (stageSelect) stageSelect.value = "specialist";
      idNode.textContent = "";
      targetFieldsHost?.querySelectorAll("input[type=checkbox]").forEach((input) => { input.checked = false; });
      expectedArtifactsHost?.querySelectorAll("input[type=checkbox]").forEach((input) => { input.checked = false; });
      updateDelete();
      return;
    }
    labelInput.value = item.label;
    hintInput.value = item.hint;
    if (stageSelect) stageSelect.value = item.stage;
    if (objectiveInput) objectiveInput.value = item.objective;
    promptInput.value = item.prompt;
    const targetSet = new Set(item.target_fields || []);
    targetFieldsHost?.querySelectorAll("input[type=checkbox]").forEach((input) => { input.checked = targetSet.has(input.value); });
    const artifactSet = new Set(item.expected_artifacts || []);
    expectedArtifactsHost?.querySelectorAll("input[type=checkbox]").forEach((input) => { input.checked = artifactSet.has(input.value); });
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
        el("small", {}, [`${stageLabel(item.stage)} · ${(item.target_fields || []).length} fields · ${(item.expected_artifacts || []).length} artifacts`]),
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
    const fields = (next.fields || []).filter((field) => field !== "class");
    const artifactKinds = next.artifact_kinds || DEFAULT_ARTIFACT_KINDS;
    buildOptions(targetFieldsHost, fields, [], (field) => field);
    buildOptions(expectedArtifactsHost, artifactKinds, [], (kind) => kind);
    if (!session.draft.some((item) => item.id === currentId)) currentId = session.draft[0]?.id || null;
    renderList();
    fillForm();
    statusNode.textContent = message || `Result contract: ${next.result_schema || "kanban.result.v2"}. Templates prefill a prompt only; they are not modes or gates.`;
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
    for (const control of [labelInput, stageSelect, objectiveInput, hintInput, promptInput, footerInput].filter(Boolean)) {
      control.addEventListener("input", capture);
      control.addEventListener("change", capture);
    }
    for (const host of [targetFieldsHost, expectedArtifactsHost].filter(Boolean)) {
      host.addEventListener("change", capture);
    }
    $("agent-template-new").addEventListener("click", () => {
      if (busy || !session) return;
      capture();
      const draft = session.draft;
      const id = templateIdFromLabel("new-template", draft.map((item) => item.id));
      draft.push({ id, label: "", hint: "", stage: "specialist", objective: "", target_fields: ["description"], expected_artifacts: ["note"], prompt: "" });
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
