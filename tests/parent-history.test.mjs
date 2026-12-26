import test from "node:test";
import assert from "node:assert/strict";
import { eventRow, historyRows, historyFieldName, historyValue } from "../static/js/history.mjs";

const change = { operation_id: "op", child: { id: "c", title: "Child at the time" },
  old_parent: { id: "a", title: "Original parent" }, new_parent: { id: "b", title: "New parent" } };

test("parent snapshots render identically in legacy, split and migrated history", () => {
  const legacy = { field_name: "parent_id", origin_state: "a", new_state: "b", parent_change: change };
  const split = { event_type: "field_changed", payload: { field: "parent_id", before: "a", after: "b" }, metadata: { parent_change: change } };
  const migrated = { ...split, metadata: { legacy_row: legacy } };
  for (const source of [legacy, split, migrated]) {
    const row = historyRows([source])[0];
    assert.equal(historyValue(row.field_name, row.origin_state, row), "Original parent (a)");
    assert.equal(historyValue(row.field_name, row.new_state, row), "New parent (b)");
    assert.equal(row.parent_change.operation_id, "op");
  }
});

test("parent history identifies the moved child without consulting current tasks", () => {
  for (const field of ["Subtask moved in", "Subtask moved out"]) {
    const row = eventRow({ event_type: "field_changed", payload: { field, before: "a", after: "b" }, metadata: { parent_change: change } });
    assert.equal(historyFieldName(row), `${field} · Child at the time (c)`);
    assert.equal(historyValue(field, "a", row), "Original parent (a)");
    assert.equal(historyValue(field, "b", row), "New parent (b)");
  }
});

test("empty parent is explicit and older logs never invent a historical title", () => {
  assert.equal(historyValue("parent_id", ""), "Top-level task");
  assert.equal(historyValue("parent_id", null), "Top-level task");
  assert.equal(historyValue("parent_id", "deleted-id"), "deleted-id");
  assert.equal(historyValue("parent_id", "a", { parent_change: { old_parent: { id: "a", title: null } } }), "a");
  assert.equal(historyValue("title", ""), "");
});
