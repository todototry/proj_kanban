import { el } from "./ui.mjs";
import { fieldName, PRIORITIES } from "./workflow.mjs";
import { ATTENTION_ACTIONS, ATTENTION_FIELDS, attentionActionOf } from "./attention.mjs";

const PARENT_FIELDS = new Set(["parent_id", "Subtask moved in", "Subtask moved out"]);

export function historyFieldName(row) {
  const child = row.parent_change?.child;
  const childLabel = PARENT_FIELDS.has(row.field_name) && row.field_name !== "parent_id" && child ? ` · ${child.title || child.id} (${child.id})` : "";
  const followed = row.followed_parent_id ? ` · Followed parent “${row.followed_parent_title || row.followed_parent_id}”` : "";
  return `${fieldName(row.field_name)}${childLabel}${followed}`;
}

export function historyValue(field, value, row = null) {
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
  return el("div", { class: "history-table-wrap" }, [el("table", { class: "history-table", "aria-label": label }, [
    el("thead", {}, [el("tr", {}, ["Timestamp", "Field name", "Original state", "New state"].map((text) => el("th", { scope: "col" }, [text])))]),
    el("tbody", {}, rows.length ? rows.map((row) => el("tr", {}, [row.timestamp ?? "—", historyFieldName(row), historyValue(row.field_name, row.origin_state, row), historyValue(row.field_name, row.new_state, row)].map((value) => el("td", {}, [value === "" ? "—" : value]))))
      : [el("tr", {}, [el("td", { colspan: 4, class: "history-empty" }, ["No saved changes yet."])])]),
  ])]);
}
