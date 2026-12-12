import { el } from "./ui.mjs";
import { scopeSummary } from "./scope.mjs";

/** One inline editor; drafts are saved by the detail's serialized save session. */
export function createScopePanel({ task, readScope, onEdit, onOperation }) {
  const initialScope = task.checks?.scope || "";
  let currentTask = task;
  let actual = task.scope_pending?.kind === "actual";
  const note = (label, name, value, placeholder) => el("label", {}, [label, el("textarea", { name, rows: 2, placeholder }, [value || ""])]);
  const explanation = note("Change explanation · Required to confirm", "scope_explanation", task.scope_pending?.change, "What changed and why?");
  const resolution = note("Impact & coordination result · Required to confirm", "scope_resolution", task.scope_pending?.resolution, "Delivery, acceptance, time or resources; who agreed to what? State explicitly if no impact or coordination is needed.");
  const reference = el("p", { class: "field-hint scope-reference" });
  const toggle = el("summary", { class: "scope-notice" });
  const details = el("details", { class: "scope-change", open: Boolean(task.scope_pending) });
  const warning = el("p", { class: "scope-warning" }, ["Scope changes affect the delivery commitment. Confirm the impact and any coordination; use subtasks for follow-up work."]);
  const before = el("div", { class: "scope-before" });
  const fields = el("div", { class: "scope-fields" }, [explanation, resolution]);
  const error = el("p", { class: "field-error", role: "alert", hidden: true });
  const wording = el("button", { type: "button", class: "button quiet" }, ["Wording only"]);
  const substantive = el("button", { type: "button", class: "button quiet" }, ["Actual scope change"]);
  const confirm = el("button", { type: "button", class: "button primary" }, ["Confirm change"]);
  const controls = el("div", { class: "scope-controls" }, [wording, substantive]);
  const history = el("details", { class: "scope-history" });
  details.append(toggle, warning, before, controls, fields, confirm, error);
  const node = el("div", { class: "scope-management" }, [reference, details, history]);
  const getNotes = () => ({ actual, change: explanation.querySelector("textarea").value, resolution: resolution.querySelector("textarea").value });
  async function operate(operation) {
    for (const button of [wording, substantive, confirm]) button.disabled = true;
    error.hidden = true;
    try {
      await onOperation(operation, getNotes());
      actual = false;
      explanation.querySelector("textarea").value = "";
      resolution.querySelector("textarea").value = "";
      refresh(currentTask);
    } catch (failure) { error.textContent = failure.message; error.hidden = false; }
    finally { for (const button of [wording, substantive, confirm]) button.disabled = false; }
  }
  wording.addEventListener("click", () => operate("wording"));
  confirm.addEventListener("click", () => operate("confirm"));
  substantive.addEventListener("click", () => { actual = true; refresh(currentTask); onEdit(); });
  function refresh(next) {
    currentTask = next;
    const scope = readScope();
    const referenceScope = next.scope_reference ?? initialScope;
    const changed = scope !== referenceScope;
    const summary = scopeSummary({ ...next, checks: { ...next.checks, scope } });
    reference.textContent = `${summary.comparison}${summary.recent ? ` · ${summary.recent} changes in 7 days` : ""}`;
    details.hidden = !changed && !next.scope_pending;
    if (changed && !details.hidden) details.open = true;
    toggle.textContent = "Scope changed · Confirm needed";
    before.replaceChildren(el("p", {}, ["Before: ", next.scope_pending?.before ?? referenceScope]), el("p", {}, ["Now: ", scope || "(Empty)"]));
    fields.hidden = !actual; confirm.hidden = !actual;
    substantive.setAttribute("aria-pressed", String(actual));
    const shifts = next.scope_shifts || [];
    history.hidden = !shifts.length;
    history.replaceChildren(el("summary", {}, [`Scope history · ${shifts.length}`]));
    for (const shift of shifts) history.append(el("article", { class: "scope-history-row" }, [
      el("p", { class: "field-hint" }, [shift.confirmed_at ? `Confirmed · ${shift.confirmed_at}` : `Legacy note · ${shift.at || "Unknown date"}`]),
      shift.before != null ? el("p", {}, [`${shift.before} → ${shift.after}`]) : null,
      el("p", {}, [shift.change || "No explanation"]),
      el("p", {}, [shift.resolution || [shift.trade, shift.confirm].filter(Boolean).join(" · ") || "No coordination note"]),
    ]));
  }
  refresh(task);
  return { node, getNotes, refresh, focus() { details.open = true; node.scrollIntoView({ block: "nearest" }); toggle.focus(); } };
}
