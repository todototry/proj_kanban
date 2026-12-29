import { el } from "./ui.mjs";
import { agreementState, alignmentNote } from "./scope.mjs";
import { agreementHistoryRows, historyTable } from "./history.mjs";

const ALIGNMENT_PROMPTS = [
  "Goal: Has the problem or intended delivery changed?",
  "Cost: What changes in time, resources, quality or other work?",
  "Consensus: Who needs to know or agree? What remains unresolved?",
  "Next: What happens next, and who will move it forward?",
].join("\n");
const ALIGNMENT_TEMPLATE = "Goal-changed: \nCost-changed: \nConsensus-aligned: \nNext Actions: ";

/** Optional reflection; drafts use the same serialized task save as every other field. */
export function createScopePanel({ task, onOperation, onRecorded = () => {}, onHistoryOpen = async () => true, onLoadHistory = null }) {
  let currentTask = task, expanded = false, operating = false;
  let loadedRows = null;
  const input = el("textarea", { name: "agreement_note", rows: 7, maxlength: 4000,
    placeholder: ALIGNMENT_PROMPTS, "aria-label": "Alignment note (optional)" }, [alignmentNote(task)]);
  const getNote = () => input.value.trim() === ALIGNMENT_TEMPLATE.trim() ? "" : input.value;
  function prepareNote() {
    if (input.value.trim()) return;
    input.value = ALIGNMENT_TEMPLATE;
    input.setSelectionRange("Goal-changed: ".length, "Goal-changed: ".length);
  }
  input.addEventListener("click", prepareNote);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !input.value.trim()) { event.preventDefault(); prepareNote(); }
  });
  const error = el("p", { class: "field-error", role: "alert", hidden: true });
  const record = el("button", { type: "button", class: "button primary" }, ["Record alignment"]);
  const later = el("button", { type: "button", class: "button quiet" }, ["Later"]);
  const panel = el("section", { id: "agreement-alignment", class: "agreement-alignment", hidden: true, "aria-label": "Re-align work agreement" }, [
    el("label", {}, [el("span", { class: "alignment-label-row" }, [
      el("span", {}, ["Alignment note · Optional"]),
      el("span", { class: "alignment-heading" }, ["Re-align the goal, cost and consensus, then decide the next step."]),
    ]), input]),
    el("div", { class: "scope-controls" }, [record, later]), error,
  ]);
  const realignButton = el("button", { type: "button", class: "button quiet agreement-realign-button",
    "aria-controls": "agreement-alignment", "aria-expanded": "false" }, ["Re-align"]);
  const history = el("section", { id: "agreement-history", class: "scope-history", hidden: true, "aria-label": "Work agreement history" });
  const historyButton = el("button", { type: "button", class: "button quiet agreement-history-button",
    "aria-controls": "agreement-history", "aria-expanded": "false" }, ["History"]);
  const node = el("div", { class: "scope-management" }, [panel, history]);
  function showPanel(open) {
    expanded = open;
    panel.hidden = !open;
    realignButton.setAttribute("aria-expanded", String(open));
    node.hidden = panel.hidden && history.hidden;
  }
  realignButton.addEventListener("click", () => { showPanel(!expanded); if (expanded) input.focus({ preventScroll: true }); });
  later.addEventListener("click", () => { showPanel(false); realignButton.focus(); });
  historyButton.addEventListener("click", async () => {
    if (history.hidden) {
      if (!await onHistoryOpen()) return;
      if (onLoadHistory) {
        historyButton.disabled = true;
        try { loadedRows = await onLoadHistory(); refresh(currentTask); }
        catch (failure) { history.hidden = false; node.hidden = false; historyButton.setAttribute("aria-expanded", "true"); history.replaceChildren(el("p", { role: "alert", class: "field-error" }, [failure.message])); return; }
        finally { historyButton.disabled = false; }
      }
    }
    history.hidden = !history.hidden;
    node.hidden = panel.hidden && history.hidden;
    historyButton.setAttribute("aria-expanded", String(!history.hidden));
  });
  record.addEventListener("click", async () => {
    if (operating) return;
    operating = true; record.disabled = true; later.disabled = true; error.hidden = true;
    try {
      await onOperation(getNote());
      input.value = "";
      onRecorded();
      showPanel(false);
      refresh(currentTask);
      historyButton.focus();
    } catch (failure) { error.textContent = failure.message; error.hidden = false; }
    finally { operating = false; record.disabled = false; later.disabled = false; }
  });
  function refresh(next) {
    currentTask = next;
    const saved = agreementState(next);
    realignButton.hidden = !saved.pending && !getNote().trim();
    // Never auto-expand or collapse during typing, autosave, or deferral.
    const rows = agreementHistoryRows(loadedRows || next.action_log);
    historyButton.hidden = !rows.length && !saved.pending && !next.history_summary?.has_agreement_history;
    history.replaceChildren(historyTable(rows, "Work agreement history"));
    node.hidden = panel.hidden && history.hidden;
  }
  refresh(task);
  return { node, historyButton, realignButton, getNote, refresh,
    focus() { if (!realignButton.hidden) { showPanel(true); input.focus(); panel.scrollIntoView({ block: "nearest" }); }
      else node.closest(".work-agreement").querySelector("[data-check]")?.focus(); } };
}
