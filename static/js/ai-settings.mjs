import { openDialog, showError } from "./ui.mjs";
import { loadAiSettings, changeAiSettings, testAiConnection } from "./ai-api.mjs";

const $ = (id) => document.getElementById(id);
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROTOCOL_LABELS = { anthropic: "Anthropic Messages", openai_responses: "OpenAI Responses", openai_chat: "OpenAI Chat Completions" };

function text(tag, value, className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

function button(label, className, onClick) {
  const node = text("button", label, className);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

function cleanTest(test) {
  return test && typeof test === "object" ? { ...test } : null;
}

/** Global Settings → AI: loopback endpoints, a default selection and editable model aliases. */
export function createAiSettings({ request = { load: loadAiSettings, change: changeAiSettings, test: testAiConnection }, onChange = () => {} } = {}) {
  const dialog = $("ai-settings-dialog"), form = $("ai-settings-form");
  let projection = null, busy = false;
  let draft = null;
  let editing = null, aliasEditing = null;

  const endpointList = $("ai-endpoint-list"), endpointEmpty = $("ai-endpoint-empty");
  const editor = $("ai-endpoint-editor"), editorTitle = $("ai-endpoint-editor-title");
  const nameInput = $("ai-endpoint-name"), protocolInput = $("ai-endpoint-protocol"), baseUrlInput = $("ai-endpoint-base-url");
  const modelSelect = $("ai-endpoint-model-select"), modelCustom = $("ai-endpoint-model-custom"), modelHint = $("ai-endpoint-model-hint");
  const editorStatus = $("ai-editor-status");
  const aliasList = $("ai-alias-list"), aliasEmpty = $("ai-alias-empty"), aliasEditor = $("ai-alias-editor");
  const aliasNameInput = $("ai-alias-name"), aliasTargetInput = $("ai-alias-target");

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select")) control.disabled = value;
  }

  function defaultEndpoint() {
    if (!draft) return null;
    return draft.endpoints.find((item) => item.id === draft.default_endpoint_id) || null;
  }

  function endpointById(id) {
    return draft?.endpoints.find((item) => item.id === id) || null;
  }

  function testStatusText(endpoint) {
    const test = endpoint.last_test;
    if (!test) return { text: "Never tested", className: "" };
    if (test.ok) return { text: `Connected · Saved · ${test.at}`, className: "ok" };
    return { text: `Last test failed${test.message ? `: ${test.message}` : ""}`, className: "fail" };
  }

  function renderEndpoints() {
    endpointList.innerHTML = "";
    const endpoints = draft?.endpoints || [];
    endpointEmpty.hidden = endpoints.length > 0;
    for (const endpoint of endpoints) {
      const isDefault = endpoint.id === draft.default_endpoint_id;
      const row = document.createElement("div");
      row.className = `ai-endpoint-row${isDefault ? " ai-default" : ""}`;
      row.dataset.endpointId = endpoint.id;

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "ai-default-endpoint";
      radio.className = "ai-endpoint-radio";
      radio.value = endpoint.id;
      radio.checked = isDefault;
      radio.setAttribute("aria-label", `Use ${endpoint.name} as the default endpoint`);
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        changeSettings({ action: "set_default", endpoint_id: endpoint.id });
      });
      row.appendChild(radio);

      const content = document.createElement("div");
      const nameLine = document.createElement("div");
      nameLine.className = "ai-endpoint-name";
      nameLine.appendChild(text("span", endpoint.name));
      if (isDefault) nameLine.appendChild(text("span", "Default", "ai-badge"));
      const meta = document.createElement("div");
      meta.className = "ai-endpoint-meta";
      meta.appendChild(text("span", PROTOCOL_LABELS[endpoint.protocol] || endpoint.protocol));
      meta.appendChild(document.createTextNode(" · "));
      meta.appendChild(text("span", endpoint.model, "ai-badge alias"));
      meta.appendChild(document.createTextNode(` · ${endpoint.base_url}`));
      const testStatus = testStatusText(endpoint);
      const testNode = text("div", testStatus.text, `ai-endpoint-test${testStatus.className ? ` ${testStatus.className}` : ""}`);
      content.append(nameLine, meta, testNode);
      row.appendChild(content);

      const actions = document.createElement("div");
      actions.className = "ai-row-actions";
      actions.append(
        button("Test & Save", "button secondary", () => testRow(endpoint.id)),
        button("Edit", "button secondary", () => openEndpointEditor(endpoint.id)),
        button("Delete", "button quiet danger-link", () => deleteEndpoint(endpoint.id)),
      );
      row.appendChild(actions);
      endpointList.appendChild(row);
    }
  }

  function renderAliases() {
    aliasList.innerHTML = "";
    const entries = Object.entries(draft?.model_aliases || {});
    aliasEmpty.hidden = entries.length > 0;
    for (const [name, target] of entries) {
      const row = document.createElement("div");
      row.className = "ai-alias-row";
      row.appendChild(text("span", `@${name}`, "ai-alias-name"));
      row.appendChild(text("span", target, "ai-alias-target"));
      const actions = document.createElement("div");
      actions.className = "ai-row-actions";
      actions.append(
        button("Edit", "button quiet", () => openAliasEditor(name)),
        button("Delete", "button quiet danger-link", () => deleteAlias(name)),
      );
      row.appendChild(actions);
      aliasList.appendChild(row);
    }
  }

  function renderGlobalStatus() {
    const active = defaultEndpoint();
    $("ai-test-status").textContent = draft?.endpoints?.length
      ? `Default: ${active ? active.name : "none"} — used for ✨ improvements and aliases.`
      : "No endpoints configured yet.";
    $("ai-auth-status").textContent = projection?.auth_configured
      ? `Proxy auth: configured from the server environment (${projection.auth_env || "KANBAN_AI_API_KEY"}). No key is stored in AI settings.`
      : `Proxy auth: optional. Let CC Switch forward credentials, or set ${projection?.auth_env || "KANBAN_AI_API_KEY"} on the server before starting ./start.sh. No key is entered or stored here.`;
  }

  function renderAll() {
    renderEndpoints();
    renderAliases();
    renderGlobalStatus();
  }

  function currentEditorModel() {
    if (modelSelect.value === "__custom__") return modelCustom.value.trim();
    return modelSelect.value;
  }

  function updateModelHint() {
    const alias = modelSelect.value !== "__custom__";
    modelHint.textContent = alias
      ? "Alias only. Its full model ID is managed in Model aliases below."
      : "Enter a full model ID.";
  }

  function syncModelOptions(selectedModel = "") {
    const aliases = draft?.model_aliases || {};
    modelSelect.innerHTML = "";
    for (const name of Object.keys(aliases)) {
      const option = document.createElement("option");
      option.value = `@${name}`;
      option.textContent = `@${name}`;
      modelSelect.appendChild(option);
    }
    const custom = document.createElement("option");
    custom.value = "__custom__";
    custom.textContent = "Custom model ID…";
    modelSelect.appendChild(custom);
    if (selectedModel && selectedModel.startsWith("@") && aliases[selectedModel.slice(1)]) {
      modelSelect.value = selectedModel;
      modelCustom.value = "";
      modelCustom.hidden = true;
    } else {
      modelSelect.value = "__custom__";
      modelCustom.value = selectedModel || "";
      modelCustom.hidden = false;
    }
    updateModelHint();
  }

  function openEndpointEditor(endpointId = null) {
    showError("ai-settings-error");
    const endpoint = endpointId ? endpointById(endpointId) : null;
    if (endpointId && !endpoint) return;
    editing = { originalId: endpoint ? endpoint.id : null };
    editorTitle.textContent = endpoint ? `Edit endpoint · ${endpoint.name}` : "Add endpoint";
    nameInput.value = endpoint?.name || "CC Switch Codex";
    protocolInput.value = endpoint?.protocol || "openai_chat";
    baseUrlInput.value = endpoint?.base_url || "http://127.0.0.1:6555";
    const initialModel = endpoint?.model || (Object.keys(draft.model_aliases)[0] ? `@${Object.keys(draft.model_aliases)[0]}` : "");
    syncModelOptions(initialModel);
    editorStatus.textContent = "";
    editor.hidden = false;
    nameInput.focus();
  }

  function closeEndpointEditor() {
    editing = null;
    editor.hidden = true;
    editorStatus.textContent = "";
  }

  function validateEditorFields() {
    const name = nameInput.value.trim();
    const baseUrl = baseUrlInput.value.trim();
    const model = currentEditorModel();
    if (!name) return { error: "Enter an endpoint name." };
    if (!baseUrl) return { error: "Enter a loopback proxy base URL such as http://127.0.0.1:15721." };
    if (!model) return { error: "Enter a model ID or choose a model alias." };
    if (model.startsWith("@") && !draft.model_aliases[model.slice(1)]) {
      return { error: `Model alias ${model} is not defined. Add it in Model aliases first.` };
    }
    return { candidate: { name, protocol: protocolInput.value, base_url: baseUrl, model } };
  }

  function deleteEndpoint(endpointId) {
    const endpoint = endpointById(endpointId);
    if (!endpoint) return;
    changeSettings({ action: "delete_endpoint", endpoint_id: endpointId }).then((saved) => {
      if (saved && editing?.originalId === endpointId) closeEndpointEditor();
    });
  }

  async function testRow(endpointId) {
    if (busy) return;
    const endpoint = endpointById(endpointId);
    if (!endpoint) return;
    showError("ai-settings-error");
    setBusy(true);
    $("ai-test-status").textContent = `Testing ${endpoint.name} with a synthetic prompt…`;
    try {
      const result = await request.test({ ...testPayload(endpoint, endpointId), save_endpoint: true });
      adoptSavedEndpoint(result.settings, result.endpoint_id);
    } catch (error) {
      endpoint.last_test = { ok: false, at: new Date().toISOString(), message: error?.message || String(error), draft: true };
      renderEndpoints();
      showError("ai-settings-error", error?.message || String(error));
    } finally {
      setBusy(false);
      renderGlobalStatus();
    }
  }

  function testPayload(candidate, endpointId = null) {
    const { name, protocol, base_url, model } = candidate;
    const payload = { endpoint: { name, protocol, base_url, model }, model_aliases: { ...draft.model_aliases } };
    // Local IDs identify draft rows, not necessarily persisted endpoints.
    if (projection?.endpoints?.some((item) => item.id === endpointId)) payload.endpoint_id = endpointId;
    return payload;
  }

  function adoptSavedEndpoint(next, savedId) {
    const saved = next?.endpoints?.find((item) => item.id === savedId);
    if (!saved) throw new Error("The server did not confirm the endpoint was saved. Your input is still here.");
    adoptSettings(next);
    return saved;
  }

  function adoptSettings(next, selectedModel = null) {
    const model = selectedModel ?? (editing ? currentEditorModel() : "");
    projection = next;
    draft = draftFrom(next);
    renderAll();
    if (editing) syncModelOptions(model);
    onChange(next);
  }

  async function changeSettings(payload, selectedModel = null) {
    if (busy) return false;
    showError("ai-settings-error");
    setBusy(true);
    try {
      adoptSettings(await request.change(payload), selectedModel);
      return true;
    } catch (error) {
      showError("ai-settings-error", error?.message || String(error));
      renderEndpoints();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function testEditor() {
    if (busy) return;
    const result = validateEditorFields();
    if (result.error) { showError("ai-settings-error", result.error); return; }
    showError("ai-settings-error");
    const originalId = editing?.originalId;
    const payload = { ...testPayload(result.candidate, originalId), save_endpoint: true };
    setBusy(true);
    editorStatus.textContent = "Testing the selected protocol and model with a synthetic prompt…";
    try {
      const response = await request.test(payload);
      const saved = adoptSavedEndpoint(response.settings, response.endpoint_id);
      editing.originalId = saved.id;
      nameInput.value = saved.name;
      protocolInput.value = saved.protocol;
      baseUrlInput.value = saved.base_url;
      syncModelOptions(saved.model);
      editorStatus.textContent = "Connected · Saved";
    } catch (error) {
      editorStatus.textContent = "Connection test failed. The saved endpoint is unchanged.";
      showError("ai-settings-error", error?.message || String(error));
    } finally {
      setBusy(false);
    }
  }

  function openAliasEditor(name = null) {
    showError("ai-settings-error");
    aliasEditing = { originalName: name, expectedTarget: name ? draft.model_aliases[name] : null };
    aliasNameInput.value = name || "";
    aliasTargetInput.value = name ? draft.model_aliases[name] : "";
    aliasEditor.hidden = false;
    aliasNameInput.focus();
  }

  function closeAliasEditor() {
    aliasEditing = null;
    aliasEditor.hidden = true;
  }

  async function saveAliasEditor() {
    if (busy) return false;
    const original = aliasEditing?.originalName || null;
    const name = aliasNameInput.value.trim().replace(/^@/, "");
    const target = aliasTargetInput.value.trim();
    if (!name || name.length > 40 || !ALIAS_RE.test(name)) {
      showError("ai-settings-error", "Enter an alias name of letters, digits, dots, underscores or dashes (no spaces).");
      return false;
    }
    if (!target) { showError("ai-settings-error", "Enter the full model ID for this alias."); return false; }
    if (target.startsWith("@")) { showError("ai-settings-error", "A model alias must point to a full model ID, not another alias."); return false; }
    if (name !== original && Object.prototype.hasOwnProperty.call(draft.model_aliases, name)) {
      showError("ai-settings-error", `Model alias @${name} already exists.`);
      return false;
    }
    const model = editing ? currentEditorModel() : "";
    const payload = { action: "save_alias", name, target, original_name: original, expected_target: aliasEditing?.expectedTarget };
    if (!await changeSettings(payload, original && model === `@${original}` ? `@${name}` : model)) return false;
    closeAliasEditor();
    editorStatus.textContent = "";
    return true;
  }

  function deleteAlias(name) {
    const usedBy = draft.endpoints.filter((endpoint) => endpoint.model === `@${name}`).map((endpoint) => endpoint.name);
    if (editing && currentEditorModel() === `@${name}`) usedBy.push("the endpoint being edited");
    if (usedBy.length) {
      showError("ai-settings-error", `Model alias @${name} is used by ${usedBy.join(", ")}. Change those endpoints first.`);
      return;
    }
    changeSettings({ action: "delete_alias", name, expected_target: draft.model_aliases[name] });
  }

  function draftFrom(next) {
    return {
      default_endpoint_id: next?.default_endpoint_id || null,
      endpoints: (next?.endpoints || []).map((endpoint) => ({ ...endpoint, last_test: cleanTest(endpoint.last_test) })),
      model_aliases: { ...(next?.model_aliases || {}) },
    };
  }

  function populate(next) {
    projection = next;
    draft = draftFrom(next);
    form.dataset.edited = "false";
    editing = null; aliasEditing = null;
    editor.hidden = true;
    aliasEditor.hidden = true;
    editorStatus.textContent = "";
    showError("ai-settings-error");
    renderAll();
  }

  async function load({ preserveForm = false } = {}) {
    showError("ai-settings-error");
    if (!preserveForm) renderGlobalStatus();
    try {
      const next = await request.load();
      if (preserveForm && dialog.open && (editing || aliasEditing || busy)) {
        return next;
      } else if (dialog.open) {
        populate(next);
      } else {
        projection = next;
        draft = draftFrom(next);
      }
      return next;
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
      throw error;
    }
  }

  async function open() {
    if (dialog.open) return;
    form.dataset.edited = "false";
    $("ai-test-status").textContent = "Loading AI settings…";
    openDialog("ai-settings-dialog");
    setBusy(true);
    try {
      const next = await request.load();
      if (!dialog.open) return;
      populate(next);
      if (!next.endpoints?.length) openEndpointEditor(null);
    } catch (error) {
      if (!draft) { draft = draftFrom(null); renderAll(); }
      if (dialog.open) showError("ai-settings-error", error.message || String(error));
    } finally {
      setBusy(false);
    }
  }

  form.addEventListener("input", () => {
    if (!editor.hidden) editorStatus.textContent = "";
    showError("ai-settings-error");
  });
  form.addEventListener("change", () => {
    if (!editor.hidden) editorStatus.textContent = "";
    showError("ai-settings-error");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!aliasEditor.hidden) saveAliasEditor();
    else if (!editor.hidden) testEditor();
  });

  modelSelect.addEventListener("change", () => {
    modelCustom.hidden = modelSelect.value !== "__custom__";
    if (!modelCustom.hidden) modelCustom.focus();
    updateModelHint();
    showError("ai-settings-error");
  });

  $("ai-add-endpoint").addEventListener("click", () => openEndpointEditor(null));
  $("ai-endpoint-cancel").addEventListener("click", closeEndpointEditor);
  $("ai-endpoint-test").addEventListener("click", testEditor);
  $("ai-add-alias").addEventListener("click", () => openAliasEditor(null));
  $("ai-alias-cancel").addEventListener("click", closeAliasEditor);
  $("ai-alias-save").addEventListener("click", saveAliasEditor);

  for (const closeButton of dialog.querySelectorAll("[data-ai-settings-close]")) {
    closeButton.addEventListener("click", () => { if (!busy) dialog.close(); });
  }
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); if (!busy) dialog.close(); });
  dialog.addEventListener("close", () => { showError("ai-settings-error"); });

  return {
    open,
    refresh: () => load({ preserveForm: true }).catch(() => {}),
    get isOpen() { return dialog.open; },
    get busy() { return busy; },
    get projection() { return projection; },
  };
}
