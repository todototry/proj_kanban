import { el } from "./ui.mjs";
import { fieldName, PRIORITIES } from "./workflow.mjs";

export function historyValue(field, value) {
  if (value == null || value === "") return "";
  if (field === "priority") return PRIORITIES.find((item) => String(item.id) === String(value))?.label || value;
  if (field === "progress") return `${value}%`;
  return value;
}

export function historyRows(log = [], field = null) {
  const aliases = { value: ["keep"], criteria: ["finish"], verify: ["check", "sent"] };
  return [...log].filter((row) => !field || row.field_name === field || aliases[field]?.includes(row.field_name))
    .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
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
    el("tbody", {}, rows.length ? rows.map((row) => el("tr", {}, [row.timestamp ?? "—", `${fieldName(row.field_name)}${row.followed_parent_id ? ` · Followed parent “${row.followed_parent_title || row.followed_parent_id}”` : ""}`, historyValue(row.field_name, row.origin_state), historyValue(row.field_name, row.new_state)].map((value) => el("td", {}, [value === "" ? "—" : value]))))
      : [el("tr", {}, [el("td", { colspan: 4, class: "history-empty" }, ["No saved changes yet."])])]),
  ])]);
}
