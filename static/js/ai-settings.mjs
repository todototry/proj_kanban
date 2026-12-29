import { openDialog, showError } from "./ui.mjs";
import { loadAiSettings, saveAiSettings, testAiConnection } from "./ai-api.mjs";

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
export function createAiSettings({ request = { load: loadAiSettings, save: saveAiSettings, test: testAiConnection }, onChange = () => {} } = {}) {
  const dialog = $("ai-settings-dialog"), form = $("ai-settings-form");
  let projection = null, busy = false, dirty = false;
  let draft = null;
  let editing = null, aliasEditing = null;
  let newEndpointCounter = 0;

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

  function markDirty(value = true) {
    dirty = value;
    form.dataset.edited = String(value);
    renderGlobalStatus();
  }

  function defaultEndpoint() {
    if (!draft) return null;
    return draft.endpoints.find((item) => item.id === draft.default_endpoint_id) || null;
  }

  function endpointById(id) {
    return draft?.endpoints.find((item) => item.id === id) || null;
  }

  function nextEndpointId() {
    newEndpointCounter += 1;
    return `ep_local_${Date.now().toString(36)}_${newEndpointCounter}`;
  }

  function testStatusText(endpoint) {
    const test = endpoint.last_test;
    if (!test) return { text: "Never tested", className: "" };
    if (test.ok) return { text: `Tested at ${test.at}`, className: "ok" };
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
        draft.default_endpoint_id = endpoint.id;
        markDirty(true);
        renderEndpoints();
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
        button("Test", "button secondary", () => testRow(endpoint.id)),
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
      ? `Default: ${active ? active.name : "none"} — used for ✨ improvements and aliases.${dirty ? " Unsaved changes." : ""}`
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
    nameInput.value = endpoint?.name || "";
    protocolInput.value = endpoint?.protocol || "anthropic";
    baseUrlInput.value = endpoint?.base_url || "";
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

  function saveEndpointToDraft() {
    const result = validateEditorFields();
    if (result.error) { showError("ai-settings-error", result.error); return false; }
    const candidate = result.candidate;
    if (editing?.originalId) {
      const existing = endpointById(editing.originalId);
      if (!existing) { showError("ai-settings-error", "The endpoint being edited no longer exists."); return false; }
      const changed = ["protocol", "base_url", "model"].some((key) => existing[key] !== candidate[key]);
      Object.assign(existing, candidate);
      if (changed) existing.last_test = null;
    } else {
      const endpoint = { id: nextEndpointId(), ...candidate, last_test: null };
      draft.endpoints.push(endpoint);
      if (!draft.default_endpoint_id) draft.default_endpoint_id = endpoint.id;
    }
    markDirty(true);
    closeEndpointEditor();
    renderAll();
    return true;
  }

  function deleteEndpoint(endpointId) {
    const endpoint = endpointById(endpointId);
    if (!endpoint) return;
    draft.endpoints = draft.endpoints.filter((item) => item.id !== endpointId);
    if (draft.default_endpoint_id === endpointId) {
      draft.default_endpoint_id = draft.endpoints[0]?.id || null;
    }
    if (editing?.originalId === endpointId) closeEndpointEditor();
    markDirty(true);
    renderAll();
  }

  async function testRow(endpointId) {
    if (busy) return;
    const endpoint = endpointById(endpointId);
    if (!endpoint) return;
    showError("ai-settings-error");
    setBusy(true);
    $("ai-test-status").textContent = `Testing ${endpoint.name} with a synthetic prompt…`;
    try {
      const result = await request.test({ endpoint_id: endpointId });
      endpoint.last_test = { ok: true, at: result.tested_at };
      renderEndpoints();
      renderGlobalStatus();
    } catch (error) {
      endpoint.last_test = { ok: false, at: new Date().toISOString(), message: error?.message || String(error) };
      renderEndpoints();
      showError("ai-settings-error", error?.message || String(error));
    } finally {
      setBusy(false);
      renderGlobalStatus();
    }
  }

  async function testEditor() {
    if (busy) return;
    const result = validateEditorFields();
    if (result.error) { showError("ai-settings-error", result.error); return; }
    showError("ai-settings-error");
    const payload = { endpoint: result.candidate };
    if (editing?.originalId) payload.endpoint_id = editing.originalId;
    setBusy(true);
    editorStatus.textContent = "Testing the selected protocol and model with a synthetic prompt…";
    try {
      const response = await request.test(payload);
      if (response.saved_endpoint) {
        const endpoint = editing?.originalId ? endpointById(editing.originalId) : null;
        if (endpoint) {
          endpoint.last_test = { ok: true, at: response.tested_at };
          renderEndpoints();
        }
        editorStatus.textContent = `Tested at ${response.tested_at}. Connection works and the saved endpoint is verified.`;
      } else {
        editorStatus.textContent = "Connection works for this candidate. Save the endpoint to record this result.";
      }
    } catch (error) {
      editorStatus.textContent = "Connection test failed. The saved endpoint is unchanged.";
      showError("ai-settings-error", error?.message || String(error));
    } finally {
      setBusy(false);
    }
  }

  function openAliasEditor(name = null) {
    showError("ai-settings-error");
    aliasEditing = { originalName: name };
    aliasNameInput.value = name || "";
    aliasTargetInput.value = name ? draft.model_aliases[name] : "";
    aliasEditor.hidden = false;
    aliasNameInput.focus();
  }

  function closeAliasEditor() {
    aliasEditing = null;
    aliasEditor.hidden = true;
  }

  function saveAliasEditor() {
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
    const previousModel = editing ? currentEditorModel() : "";
    if (original && original !== name) {
      delete draft.model_aliases[original];
      for (const endpoint of draft.endpoints) {
        if (endpoint.model === `@${original}`) {
          endpoint.model = `@${name}`;
          endpoint.last_test = null;
        }
      }
    }
    const changingTarget = original && draft.model_aliases[original] !== undefined && draft.model_aliases[original] !== target;
    if (changingTarget) {
      for (const endpoint of draft.endpoints) {
        if (endpoint.model === `@${name}`) endpoint.last_test = null;
      }
    }
    draft.model_aliases[name] = target;
    if (editing) {
      let selected = previousModel;
      if (original && original !== name && previousModel === `@${original}`) selected = `@${name}`;
      syncModelOptions(selected);
    }
    markDirty(true);
    closeAliasEditor();
    renderAliases();
    renderGlobalStatus();
    return true;
  }

  function deleteAlias(name) {
    const usedBy = draft.endpoints.filter((endpoint) => endpoint.model === `@${name}`).map((endpoint) => endpoint.name);
    if (editing && currentEditorModel() === `@${name}`) usedBy.push("the endpoint being edited");
    if (usedBy.length) {
      showError("ai-settings-error", `Model alias @${name} is used by ${usedBy.join(", ")}. Change those endpoints first.`);
      return;
    }
    delete draft.model_aliases[name];
    if (editing) syncModelOptions(currentEditorModel());
    markDirty(true);
    renderAliases();
    renderGlobalStatus();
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
    dirty = false;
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
      if (preserveForm && dirty && dialog.open) {
        projection = next;
        renderGlobalStatus();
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

  async function saveAll() {
    if (busy) return;
    showError("ai-settings-error");
    if (!editor.hidden && !saveEndpointToDraft()) return;
    if (!aliasEditor.hidden && !saveAliasEditor()) return;
    if (draft.endpoints.length && !endpointById(draft.default_endpoint_id)) {
      draft.default_endpoint_id = draft.endpoints[0].id;
    }
    const payload = {
      default_endpoint_id: draft.default_endpoint_id,
      endpoints: draft.endpoints.map(({ id, name, protocol, base_url, model }) => ({ id, name, protocol, base_url, model })),
      model_aliases: { ...draft.model_aliases },
    };
    setBusy(true);
    try {
      const next = await request.save(payload);
      projection = next;
      draft = draftFrom(next);
      dirty = false;
      form.dataset.edited = "false";
      renderAll();
      $("ai-test-status").textContent = `AI settings saved. ${draft.endpoints.length ? `Default: ${defaultEndpoint()?.name}.` : "No endpoints configured."}`;
      onChange(next);
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
    } finally {
      setBusy(false);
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
    if (editor.hidden && aliasEditor.hidden) markDirty(true);
    showError("ai-settings-error");
  });
  form.addEventListener("change", () => {
    if (editor.hidden && aliasEditor.hidden) markDirty(true);
    showError("ai-settings-error");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveAll();
  });

  modelSelect.addEventListener("change", () => {
    modelCustom.hidden = modelSelect.value !== "__custom__";
    if (!modelCustom.hidden) modelCustom.focus();
    updateModelHint();
    showError("ai-settings-error");
  });

  $("ai-add-endpoint").addEventListener("click", () => openEndpointEditor(null));
  $("ai-endpoint-cancel").addEventListener("click", closeEndpointEditor);
  $("ai-endpoint-save").addEventListener("click", saveEndpointToDraft);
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
