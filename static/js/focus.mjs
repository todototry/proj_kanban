/** Board-wide Focus note: pure view/editor helpers plus the native dialog adapter. */
import { openDialog, showError } from "./ui.mjs";
import { historyRows } from "./history.mjs";

export const FOCUS_STALE_DAYS = 7;
export const FOCUS_MAX_LENGTH = 8000;

export function focusState(focus, now = new Date()) {
  const raw = typeof focus?.text === "string" ? focus.text : "";
  const text = raw.trim() ? raw : "";
  const hasFocus = Boolean(text.trim());
  let updated = null;
  if (typeof focus?.updated_at === "string" && focus.updated_at.trim()) {
    const parsed = new Date(focus.updated_at);
    if (Number.isFinite(parsed.getTime())) updated = parsed;
  }
  const elapsed = updated ? Math.max(0, Math.floor((now.getTime() - updated.getTime()) / 86400000)) : null;
  const days = hasFocus ? elapsed : null;
  const stale = Boolean(hasFocus && days !== null && days >= FOCUS_STALE_DAYS);
  const metaLabel = !hasFocus ? "Not written yet"
    : days === null ? "Updated date unknown"
      : days === 0 ? "Updated just now"
        : `Updated ${days}d ago`;
  return {
    text,
    hasFocus,
    updated_at: hasFocus && typeof focus?.updated_at === "string" ? focus.updated_at : null,
    days,
    stale,
    metaLabel,
    title: hasFocus
      ? `Focus note · applies to all projects · ${metaLabel}`
      : "Focus note · applies to all projects · Add a note",
  };
}

export function focusEntryView(focus, now = new Date()) {
  const state = focusState(focus, now);
  return { label: "Focus", title: state.title, hasFocus: state.hasFocus, stale: state.stale };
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
export function createFocusEditor({ getText = () => "", onSave = async () => ({}) } = {}) {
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

export const FOCUS_HISTORY_FILTER = { entity_type: "focus", entity_id: "global" };

export function focusHistoryView(events = []) {
  return {
    eyebrow: "GLOBAL · ALL PROJECTS",
    title: "Focus note · history",
    note: "One board-wide note shared by every project. Saved changes, newest first.",
    rows: historyRows(events),
  };
}

export function createFocusDialog({ store, onHistory = () => {} } = {}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("focus-dialog"), form = $("focus-form"), input = $("focus-input");
  const closeButton = $("focus-close"), cancelButton = $("focus-cancel"), clearButton = $("focus-clear"), historyButton = $("focus-history");
  let busy = false;

  const editor = createFocusEditor({
    getText: () => store?.state?.focus?.text ?? "",
    onSave: async (text) => store.mutate("/api/focus", { method: "PUT", body: { text } }),
  });

  function setBusy(value) {
    busy = value;
    for (const button of [closeButton, cancelButton, clearButton, historyButton, $("focus-done")]) {
      if (button) button.disabled = value;
    }
    if (form) form.dataset.busy = value ? "true" : "false";
  }

  function close() {
    if (busy) return;
    editor.cancel();
    showError("focus-error");
    if (dialog?.open) dialog.close();
  }

  async function persist(text, { restore = null } = {}) {
    if (busy) return;
    setBusy(true);
    showError("focus-error");
    try {
      await store.mutate("/api/focus", { method: "PUT", body: { text } });
      editor.cancel();
      if (dialog?.open) dialog.close();
    } catch (error) {
      if (restore !== null && input) input.value = restore;
      showError("focus-error", error?.message || String(error));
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
      showError("focus-error");
    }
  });

  return {
    open() {
      const value = editor.open();
      if (input) input.value = value;
      showError("focus-error");
      openDialog("focus-dialog");
      input?.focus();
    },
    close,
  };
}
