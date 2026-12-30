/** Board-wide Cares note: pure view/editor helpers plus the native dialog adapter. */
import { openDialog, showError } from "./ui.mjs";
import { historyRows } from "./history.mjs";

export const CARES_STALE_DAYS = 7;
export const CARES_MAX_LENGTH = 8000;

export function caresState(cares, now = new Date()) {
  const raw = typeof cares?.text === "string" ? cares.text : "";
  const text = raw.trim() ? raw : "";
  const hasCares = Boolean(text.trim());
  let updated = null;
  if (typeof cares?.updated_at === "string" && cares.updated_at.trim()) {
    const parsed = new Date(cares.updated_at);
    if (Number.isFinite(parsed.getTime())) updated = parsed;
  }
  const elapsed = updated ? Math.max(0, Math.floor((now.getTime() - updated.getTime()) / 86400000)) : null;
  const days = hasCares ? elapsed : null;
  const stale = Boolean(hasCares && days !== null && days >= CARES_STALE_DAYS);
  const metaLabel = !hasCares ? "Not written yet"
    : days === null ? "Updated date unknown"
      : days === 0 ? "Updated just now"
        : `Updated ${days}d ago`;
  return {
    text,
    hasCares,
    updated_at: hasCares && typeof cares?.updated_at === "string" ? cares.updated_at : null,
    days,
    stale,
    metaLabel,
    title: hasCares
      ? `Cares · applies to all projects · ${metaLabel}`
      : "Cares · applies to all projects · Add a note",
  };
}

export function caresEntryView(cares, now = new Date()) {
  const state = caresState(cares, now);
  return { label: "Cares", title: state.title, hasCares: state.hasCares, stale: state.stale };
}

export function readsSummary(reads) {
  const labels = [["cares", "cares"], ["worries", "worries"], ["hopes", "hopes"], ["open_questions", "open questions"]];
  const parts = [];
  for (const [key, label] of labels) {
    const values = Array.isArray(reads?.[key]) ? reads[key].map((item) => String(item || "").trim()).filter(Boolean) : [];
    if (values.length) parts.push(`${label}: ${values.join("; ")}`);
  }
  return parts.join(" · ");
}

/** Pure single-field editor state: cancel never saves; clear saves an empty note. */
export function createCaresEditor({ getText = () => "", onSave = async () => ({}) } = {}) {
  let draft = "";
  let open = false;
  return {
    get isOpen() { return open; },
    get draft() { return draft; },
    open() {
      draft = String(getText() ?? "");
      open = true;
      return draft;
    },
    setDraft(value) { draft = String(value ?? ""); },
    cancel() { open = false; draft = ""; },
    async save() {
      const text = draft.trim();
      const result = await onSave(text);
      open = false;
      return result;
    },
    async clear() {
      draft = "";
      const result = await onSave("");
      open = false;
      return result;
    },
  };
}

export const CARES_HISTORY_FILTER = { entity_type: "cares", entity_id: "global" };

export function caresHistoryView(events = []) {
  return {
    eyebrow: "GLOBAL · ALL PROJECTS",
    title: "Cares · history",
    note: "One board-wide note shared by every project. Saved changes, newest first.",
    rows: historyRows(events),
  };
}

export function createCaresDialog({ store, onHistory = () => {} } = {}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("cares-dialog"), form = $("cares-form"), input = $("cares-input");
  const closeButton = $("cares-close"), cancelButton = $("cares-cancel"), clearButton = $("cares-clear"), historyButton = $("cares-history");
  let busy = false;

  const editor = createCaresEditor({
    getText: () => store?.state?.cares?.text ?? "",
    onSave: async (text) => store.mutate("/api/cares", { method: "PUT", body: { text } }),
  });

  function setBusy(value) {
    busy = value;
    for (const button of [closeButton, cancelButton, clearButton, historyButton, $("cares-done")]) {
      if (button) button.disabled = value;
    }
    if (form) form.dataset.busy = value ? "true" : "false";
  }

  function close() {
    if (busy) return;
    editor.cancel();
    showError("cares-error");
    if (dialog?.open) dialog.close();
  }

  async function persist(text, { restore = null } = {}) {
    if (busy) return;
    setBusy(true);
    showError("cares-error");
    try {
      await store.mutate("/api/cares", { method: "PUT", body: { text } });
      editor.cancel();
      if (dialog?.open) dialog.close();
    } catch (error) {
      if (restore !== null && input) input.value = restore;
      showError("cares-error", error?.message || String(error));
    } finally {
      setBusy(false);
    }
  }

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return;
    editor.setDraft(input.value);
    persist(editor.draft);
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  closeButton?.addEventListener("click", close);
  cancelButton?.addEventListener("click", close);
  historyButton?.addEventListener("click", () => onHistory?.());
  clearButton?.addEventListener("click", () => {
    if (busy) return;
    const previous = input.value;
    input.value = "";
    editor.setDraft("");
    persist("", { restore: previous });
  });
  dialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog?.addEventListener("close", () => {
    if (!busy) {
      editor.cancel();
      showError("cares-error");
    }
  });

  return {
    open() {
      const value = editor.open();
      if (input) input.value = value;
      showError("cares-error");
      openDialog("cares-dialog");
      input?.focus();
    },
    close,
  };
}
