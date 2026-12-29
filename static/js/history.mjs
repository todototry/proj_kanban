import { el } from "./ui.mjs";
import { fieldName, PRIORITIES } from "./workflow.mjs";
import { ATTENTION_ACTIONS, ATTENTION_FIELDS, attentionActionOf } from "./attention.mjs";
import { reviewText, runPhaseOperation } from "./agent-run.mjs";

const PARENT_FIELDS = new Set(["parent_id", "Subtask moved in", "Subtask moved out"]);

export function historyFieldName(row) {
  const child = row.parent_change?.child;
  const childLabel = PARENT_FIELDS.has(row.field_name) && row.field_name !== "parent_id" && child ? ` · ${child.title || child.id} (${child.id})` : "";
  const followed = row.followed_parent_id ? ` · Followed parent “${row.followed_parent_title || row.followed_parent_id}”` : "";
  return `${fieldName(row.field_name)}${childLabel}${followed}`;
}

export function historyValue(field, value, row = null) {
  if (field === "Agent result review") {
    const summary = typeof value === "object" && value ? value : value === row?.new_state ? row?.agent_review : null;
    return summary ? reviewText(summary) : value == null || value === "" ? "" : "Previous review record";
  }
  if (PARENT_FIELDS.has(field)) {
    if (value == null || value === "") return "Top-level task";
    const change = row?.parent_change;
    const parent = [change?.old_parent, change?.new_parent].find(item => item?.id === value);
    return parent?.title ? `${parent.title} (${parent.id})` : value;
  }
  if (field === "attention_action") return value == null || value === "" ? "Not specified (legacy)" : ATTENTION_ACTIONS.find(item => item.id === value)?.label || value;
  if (field === "stress_type") return value == null || value === "" ? "" : ATTENTION_ACTIONS.find(item => item.id === attentionActionOf(value))?.label || value;
  if (field === "delivery_risk") return value == null || value === "" ? "" : value === true || value === "True" || value === "true" ? "Flagged" : value === false || value === "False" || value === "false" ? "Not flagged" : value;
  if (value == null || value === "") return "";
  if (field === "priority") return PRIORITIES.find((item) => String(item.id) === String(value))?.label || value;
  if (field === "progress") return `${value}%`;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return value;
}

export function historyRows(log = [], field = null) {
  const aliases = { value: ["keep"], criteria: ["finish"], verify: ["check", "sent"], attention: ATTENTION_FIELDS, attention_action: ["stress_type"], attention_note: ["block_reason"] };
  return [...log].map(eventRow).filter((row) => !field || row.field_name === field || aliases[field]?.includes(row.field_name))
    .sort((a, b) => a.sequence != null && b.sequence != null ? b.sequence - a.sequence : String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
}

export function eventRow(item) {
  if (!item.event_type) return item;
  const payload = item.payload || {}, metadata = item.metadata || {};
  const names = { today_entered: "Today entry", today_left: "Today exit", today_transferred: "Today transfer",
    bandwidth_changed: "Bandwidth", today_reviewed: "Today review", entity_deleted: "Deleted" };
  const legacy = metadata.legacy_row;
  return { ...(legacy?.field_name ? legacy : {}), field_name: payload.field || names[item.event_type] || item.event_type,
    origin_state: Object.hasOwn(payload, "before") ? payload.before : "",
    new_state: Object.hasOwn(payload, "after") ? payload.after : payload,
    timestamp: item.time_text || item.occurred_at || "Unknown date", sequence: item.sequence,
    entity_id: item.entity_id, project_id: item.project_id,
    agent_run_id: metadata.agent_run_id || legacy?.agent_run_id,
    agent_result_hash: metadata.agent_result_hash || legacy?.agent_result_hash,
    agent_phase: metadata.agent_phase || legacy?.agent_phase,
    agent_operation: metadata.agent_operation || legacy?.agent_operation,
    human_action: metadata.human_action || legacy?.human_action,
    agent_review: metadata.agent_review || legacy?.agent_review,
    change_kind: metadata.change_kind || legacy?.change_kind,
    evidence: metadata.evidence || legacy?.evidence, reason: metadata.reason || legacy?.reason,
    followed_parent_id: metadata.followed_parent_id, followed_parent_title: metadata.followed_parent_title,
    parent_change: metadata.parent_change || legacy?.parent_change };
}

export function agreementHistoryRows(log = []) {
  const fields = new Set(["class", "who", "scope", "deliverable", "criteria", "finish", "Agreement alignment",
    "Work agreement confirmation", "Scope confirmation", "Change", "Trade", "Confirm"]);
  return historyRows(log).filter((row) => fields.has(row.field_name));
}

/** All task history uses the same four columns and literal, multiline values. */
export function historyTable(rows, label = "Change history") {
  const bodyRows = rows.map((row) => {
    const field = el("td", {}, [historyFieldName(row)]);
    if (row.agent_run_id) {
      const action = row.human_action === "adopt_fields" ? "人工采用" : row.human_action === "review_result" || row.field_name === "Agent result review" ? "人工审阅" : "来源";
      const source = el("button", { type: "button", class: "text-button history-agent-source", "data-agent-run-id": row.agent_run_id,
        title: `Open Agent run ${row.agent_run_id}` }, [`${action} · ${row.agent_phase ? runPhaseOperation({ phase: row.agent_phase, operation_type: row.agent_operation }) : "Agent run"} · 查看来源轮次`]);
      source.addEventListener("click", () => source.dispatchEvent(new CustomEvent("kanban:open-agent-run", {
        bubbles: true, detail: { runId: row.agent_run_id, taskId: row.entity_id },
      })));
      field.append(source);
      if (row.change_kind || row.evidence?.length) field.append(el("small", {}, [[row.change_kind, ...(row.evidence || [])].filter(Boolean).join(" · ")]));
    }
    return el("tr", {}, [el("td", {}, [row.timestamp ?? "—"]), field,
      ...[row.origin_state, row.new_state].map((value) => {
        const rendered = historyValue(row.field_name, value, row);
        return el("td", {}, [rendered === "" ? "—" : rendered]);
      })]);
  });
  return el("div", { class: "history-table-wrap" }, [el("table", { class: "history-table", "aria-label": label }, [
    el("thead", {}, [el("tr", {}, ["Timestamp", "Field name", "Original state", "New state"].map((text) => el("th", { scope: "col" }, [text])))]),
    el("tbody", {}, rows.length ? bodyRows
      : [el("tr", {}, [el("td", { colspan: 4, class: "history-empty" }, ["No saved changes yet."])])]),
  ])]);
}
