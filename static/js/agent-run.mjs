/** Presentation helpers for Agent runs, template provenance and result adoption. */
import { fieldName } from "./workflow.mjs";

export function runTemplateLabel(run = {}) {
  if (run.template_label) return run.template_label;
  if (run.template_id) return run.template_id;
  if (run.legacy || run.phase || run.mode || run.agent_phase || run.agent_operation) return "Legacy run";
  return "Free prompt";
}

export function adoptionStatus(run = {}) {
  const status = run.decision_status || run.adoption_status;
  if (status) return status;
  if (run.adopted_fields?.length) return "adopted";
  return "pending";
}

export function adoptionSummary(run = {}) {
  const status = adoptionStatus(run);
  const fields = run.adopted_fields || [];
  if (status === "adopted") {
    return fields.length ? `Adopted → ${fields.map(fieldName).join(", ")}` : "Adopted";
  }
  if (status === "partially_adopted") {
    return fields.length ? `Partially adopted → ${fields.map(fieldName).join(", ")}` : "Partially adopted";
  }
  if (status === "dismissed") return "Not adopted · task unchanged";
  if (run.review_status === "reviewed") return "Legacy review recorded";
  return "Awaiting decision";
}

export function decisionLabel(run = {}) {
  const status = adoptionStatus(run);
  const fields = run.adopted_fields || [];
  if (status === "adopted") return fields.length ? `Adopted → ${fields.map(fieldName).join(", ")}` : "Adopted";
  if (status === "partially_adopted") return fields.length ? `Partially adopted → ${fields.map(fieldName).join(", ")}` : "Partially adopted";
  if (status === "dismissed") return "Not adopted";
  return "Awaiting decision";
}

export function decisionTone(run = {}) {
  const status = adoptionStatus(run);
  return status === "adopted" ? "adopted"
    : status === "partially_adopted" ? "partially_adopted"
    : status === "dismissed" ? "dismissed" : "pending";
}

export function adoptionTarget(task, field) {
  const name = task?.title || task?.id || "current task";
  return field ? `Write to task "${name}" · ${fieldName(field)} (${adoptionPath(field)})` : `Keep task "${name}" unchanged`;
}

export function adoptionPath(field) {
  return ["title", "description", "attention_note"].includes(field) ? field : `checks.${field}`;
}

/** Legacy review history rows remain readable without reviving the old review flow. */
export function reviewText(review) {
  if (!review || typeof review !== "object") return "";
  const fields = (review.adopted_changes || []).map((change) => change.field);
  return fields.length
    ? `Legacy review · adopted: ${fields.map(fieldName).join(", ")}`
    : "Legacy review · no task fields changed";
}

export function resultStatusText(detail = {}) {
  if (detail.decision_status === "adopted") return "Adopted";
  if (detail.decision_status === "partially_adopted") return "Partially adopted";
  if (detail.decision_status === "dismissed") return "Not adopted";
  if (detail.structured_result) return "Result parsed · awaiting decision";
  if (detail.legacy) return "Legacy run · read-only";
  return "No adoptable result";
}
