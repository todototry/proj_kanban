/** Presentation of independent Agent phase, execution and human review axes. */
import { fieldName } from "./workflow.mjs";

const PHASES = { investigate: "Investigate", enrich: "Enrich", implement: "Implement" };
const OPERATIONS = { read_only: "只读调查", propose: "只读任务充实提案", implement: "实施代码/产物" };
const PHASE_OPERATIONS = { investigate: "read_only", enrich: "propose", implement: "implement" };

export function runPhaseOperation(run = {}) {
  const phase = run.phase || run.mode;
  return `${PHASES[phase] || phase || "Legacy run"} · ${OPERATIONS[run.operation_type || PHASE_OPERATIONS[phase]] || "操作类型未记录"}`;
}

export function runReviewSummary(run = {}) {
  if (run.review_status !== "reviewed") return (run.phase || run.mode) === "investigate" ? "尚未人工审阅" : "本轮报告（无自动字段采用）";
  const fields = run.adopted_fields || [];
  return fields.length ? `已审阅 · 已写回任务：${fields.map(fieldName).join(", ")}` : "已审阅 · 仅记录审阅，未修改任务字段";
}

export function adoptionTarget(task, fields = []) {
  const name = task?.title || task?.id || "当前任务";
  return fields.length ? `写回任务「${name}」的 ${fields.map(fieldName).join(", ")} 字段` : `仅保存任务「${name}」的审阅记录；不修改任务字段`;
}

export function adoptionPath(field) {
  return ["title", "description", "attention_note"].includes(field) ? field : `checks.${field}`;
}

export function reviewText(review) {
  if (!review || typeof review !== "object") return "";
  const fields = (review.adopted_changes || []).map((change) => change.field);
  return [fields.length ? `已采用到本任务：${fields.map(fieldName).join(", ")}` : "仅记录人工审阅；未修改任务字段",
    `确认事实：${(review.confirmed_facts || []).length} · 否定方案：${(review.rejected_options || []).length}`,
    `开放问题：${(review.open_questions || []).length + (review.field_questions || []).reduce((count, item) => count + (item.questions || []).length, 0)}`].join("\n");
}
