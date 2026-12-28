import { openDialog, showError } from "./ui.mjs";
import { loadAiSettings, saveAiSettings, testAiConnection } from "./ai-api.mjs";

const $ = (id) => document.getElementById(id);

/** Global Settings → AI: a sanitized connection profile, never board data or credentials. */
export function createAiSettings({ request = { load: loadAiSettings, save: saveAiSettings, test: testAiConnection }, onChange = () => {} } = {}) {
  const dialog = $("ai-settings-dialog"), form = $("ai-settings-form");
  let projection = null, busy = false;

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select")) control.disabled = value;
  }

  function candidate() {
    const fields = form.elements;
    return { protocol: fields.protocol.value, base_url: fields.base_url.value.trim(), model: fields.model.value.trim() };
  }

  function renderStatus() {
    $("ai-auth-status").textContent = projection?.auth_configured
      ? `Proxy auth: configured from the server environment (${projection.auth_env || "KANBAN_AI_API_KEY"}).`
      : `Proxy auth: not configured. If your proxy requires a key, set ${projection?.auth_env || "KANBAN_AI_API_KEY"} in the server environment before starting ./start.sh. No key is entered or stored here.`;
    const status = $("ai-test-status");
    if (projection?.verified) status.textContent = `Tested at ${projection.tested_at}. Changing the proxy or model requires another test.`;
    else if (projection?.configured) status.textContent = projection.config_error || "Saved profile is not verified. Test connection before generating.";
    else status.textContent = projection?.config_error || "No saved AI profile yet.";
    $("ai-test-button").disabled = busy;
  }

  function populate(next) {
    projection = next;
    const fields = form.elements;
    if (next?.settings) {
      fields.protocol.value = next.settings.protocol;
      fields.base_url.value = next.settings.base_url;
      fields.model.value = next.settings.model;
    } else if (!fields.base_url.value && !fields.model.value) {
      fields.protocol.value = "anthropic";
      fields.base_url.placeholder = "http://127.0.0.1:15721";
      fields.model.placeholder = "Model ID shown in CC Switch";
    }
    renderStatus();
  }

  async function load({ preserveForm = false } = {}) {
    showError("ai-settings-error");
    if (!preserveForm) $("ai-test-status").textContent = "Loading AI settings…";
    try {
      const next = await request.load();
      if (preserveForm && $("ai-settings-form").dataset.edited === "true") {
        projection = next;
        renderStatus();
      } else {
        populate(next);
      }
      return next;
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
      throw error;
    }
  }

  async function open() {
    if (dialog.open) { dialog.focus?.(); return; }
    showError("ai-settings-error");
    $("ai-test-status").textContent = "Loading AI settings…";
    form.dataset.edited = "false";
    openDialog("ai-settings-dialog");
    $("ai-test-button").disabled = true;
    try {
      const next = await request.load();
      projection = next;
      if (!dialog.open) return;
      if (form.dataset.edited !== "true") populate(next);
      else { projection = next; renderStatus(); }
      form.elements.protocol.focus();
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
    } finally {
      $("ai-test-button").disabled = busy;
    }
  }

  form.addEventListener("input", () => { form.dataset.edited = "true"; showError("ai-settings-error"); });
  form.addEventListener("change", () => { form.dataset.edited = "true"; showError("ai-settings-error"); });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    showError("ai-settings-error");
    setBusy(true);
    try {
      const next = await request.save(candidate());
      form.dataset.edited = "false";
      projection = next;
      populate(next);
      $("ai-test-status").textContent = "AI settings saved. Test connection to verify this profile before generating.";
      onChange(next);
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
    } finally { setBusy(false); }
  });

  $("ai-test-button").addEventListener("click", async () => {
    if (busy || !form.reportValidity()) return;
    showError("ai-settings-error");
    $("ai-test-status").textContent = "Testing the selected protocol and model with a synthetic prompt…";
    setBusy(true);
    try {
      const result = await request.test(candidate());
      if (result.saved_profile) {
        const next = await request.load();
        projection = next;
        if (dialog.open) { projection = next; renderStatus(); }
        onChange(next);
        $("ai-test-status").textContent = `Tested at ${result.tested_at}. Connection works and the saved profile is verified.`;
      } else {
        $("ai-test-status").textContent = "Connection works for this candidate, but it is not the saved profile. Save settings, then run Test connection again.";
      }
    } catch (error) {
      showError("ai-settings-error", error.message || String(error));
      $("ai-test-status").textContent = "Connection test failed. The saved profile is unchanged.";
    } finally { setBusy(false); }
  });

  for (const button of dialog.querySelectorAll("[data-ai-settings-close]")) {
    button.addEventListener("click", () => { if (!busy) dialog.close(); });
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
