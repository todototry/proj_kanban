export const AGREEMENT_FIELDS = ["class", "who", "scope", "deliverable", "criteria"];
export const agreementValues = (checks = {}) => Object.fromEntries(AGREEMENT_FIELDS.map((key) => [key, checks[key] || ""]));
export function alignmentNote(task) {
  if (Object.hasOwn(task, "agreement_note")) return task.agreement_note || "";
  const pending = task.agreement_pending || task.scope_pending || {};
  return [pending.change, pending.resolution].filter(Boolean).join("\n");
}

/** Legacy scope evidence remains visible without inventing missing commitments. */
export function agreementState(task, checks = task.checks || {}) {
  const before = { ...agreementValues(task.checks), ...(task.agreement_reference || { scope: task.scope_reference ?? task.scope_pending?.before ?? task.checks?.scope ?? "" }) };
  const after = agreementValues(checks);
  for (const key of AGREEMENT_FIELDS) if (!before[key] && !task.checks?.[key] && after[key]) before[key] = after[key];
  const changed = AGREEMENT_FIELDS.filter((key) => before[key] !== after[key]);
  return { before, after, changed, pending: changed.length > 0 };
}

/** Scope decisions and task execution are independent; never inspect children here. */
export function scopeSummary(task, now = Date.now()) {
  const rows = agreementHistoryRows(task.action_log);
  const pending = Boolean(task.agreement_pending || task.scope_pending || alignmentNote(task));
  const cutoff = now - 7 * 86400000;
  const recent = rows.filter((row) => ["Agreement alignment", "Work agreement confirmation", "Scope confirmation"].includes(row.field_name) && Date.parse(row.timestamp) >= cutoff).length;
  const initial = task.scope_initial;
  return {
    visible: Boolean(pending || task.history_summary?.has_agreement_history || rows.length), pending,
    recent: task.history_summary ? Number(Date.parse(task.history_summary.latest_alignment_at) >= cutoff) : recent,
    label: pending ? "Work agreement · Awaiting alignment" : "Work agreement history",
    comparison: initial == null ? "Initial scope unknown" : initial === (task.checks?.scope || "") ? "Matches initial scope" : "Different from initial scope",
  };
}
import { agreementHistoryRows } from "./history.mjs";

/** Recorded reflection is evidence of review, not proof of stakeholder consent. */
export function matchesScopeFilter(task, filter = "") {
  if (!filter) return true;
  const summary = scopeSummary(task);
  if (filter === "pending") return summary.pending;
  if (filter === "history") return summary.visible;
  if (filter === "none") return !summary.visible;
  if (filter === "recorded") return !summary.pending && (task.history_summary ? task.history_summary.alignment_recorded : agreementHistoryRows(task.action_log).some((row) => ["Agreement alignment", "Work agreement confirmation", "Scope confirmation"].includes(row.field_name)));
  return false;
}
