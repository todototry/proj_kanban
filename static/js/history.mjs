import { el } from "./ui.mjs";
import { fieldName } from "./workflow.mjs";

export function historyRows(log = [], field = null) {
  return [...log].filter((row) => !field || row.field_name === field)
    .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
}

/** All task history uses the same four columns and literal, multiline values. */
export function historyTable(rows, label = "Change history") {
  return el("div", { class: "history-table-wrap" }, [el("table", { class: "history-table", "aria-label": label }, [
    el("thead", {}, [el("tr", {}, ["Timestamp", "Field name", "Original state", "New state"].map((text) => el("th", { scope: "col" }, [text])))]),
    el("tbody", {}, rows.length ? rows.map((row) => el("tr", {}, [row.timestamp ?? "—", fieldName(row.field_name), row.origin_state ?? "", row.new_state ?? ""].map((value) => el("td", {}, [value === "" ? "—" : value]))))
      : [el("tr", {}, [el("td", { colspan: 4, class: "history-empty" }, ["No saved changes yet."])])]),
  ])]);
}
