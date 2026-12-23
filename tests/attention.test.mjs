import test from "node:test";
import assert from "node:assert/strict";
import { attentionState, attentionNotePrompt, ATTENTION_ACTIONS } from "../static/js/attention.mjs";
import { taskPayload, createSaveSession } from "../static/js/task-detail.mjs";
import { visibleTaskIds, fieldName } from "../static/js/workflow.mjs";
import { historyRows, historyValue } from "../static/js/history.mjs";

test("canonical attention fields win over aliases and incompatible actions become At Risk", () => {
  const task = { attention_action: null, attention_note: "", delivery_risk: false, stress_type: "at-risk", block_reason: "Old note" };
  const before = structuredClone(task);
  assert.deepEqual(attentionState(task), { attention_action: "at_risk", attention_note: "" });
  assert.deepEqual(task, before);
  const payload = taskPayload({ ...task, title: "Task", status: "backlog" });
  assert.equal(payload.attention_action, "at_risk");
  assert.ok(!("delivery_risk" in payload));
  assert.ok(!("stress_type" in payload) && !("block_reason" in payload));
});

test("all old attention labels map and At risk remains At Risk", () => {
  for (const [legacy, action] of Object.entries({ normal: "none", challenge: "solve", unclear: "clarify", align: "align", wait: "follow_up", "at-risk": "at_risk", "挑战性": "solve", "阻碍性": "follow_up", obsolete: "at_risk" })) {
    assert.equal(attentionState({ stress_type: legacy }).attention_action, action);
    assert.ok(!("delivery_risk" in attentionState({ stress_type: legacy })));
  }
  assert.equal(attentionState({ attention_action: "solve", delivery_risk: true }).attention_action, "at_risk");
  assert.equal(attentionState({}).attention_action, "none");
  assert.equal(attentionState({ stress_type: null }).attention_action, "at_risk");
  assert.equal(attentionState({ stress_type: "__proto__" }).attention_action, "at_risk");
});

test("six categories retain bilingual hints but use English-only input placeholders", () => {
  for (const item of ATTENTION_ACTIONS) {
    assert.equal(attentionNotePrompt(item.id), item.hint.split("\n")[0]);
    assert.doesNotMatch(attentionNotePrompt(item.id), /\p{Script=Han}/u);
    assert.match(item.hint, /\p{Script=Han}/u);
  }
  assert.match(attentionNotePrompt("at_risk"), /due date or acceptance goal/);
  assert.match(attentionNotePrompt(null), /risk/);
});

test("At Risk filters include legacy concerns and retain matching parent context", () => {
  const tasks = [
    { id: "parent", attention_action: "none" },
    { id: "child", parent_id: "parent", attention_action: "at_risk", attention_note: "Access account" },
    { id: "safe", attention_action: "clarify" },
    { id: "legacy", stress_type: "at-risk", block_reason: "Access missing" },
  ];
  assert.deepEqual([...visibleTaskIds(tasks, { attention: "at_risk", query: "access" })], ["child", "parent", "legacy"]);
  assert.deepEqual([...visibleTaskIds(tasks, { attention: "at-risk" })], ["child", "parent", "legacy"]);
  assert.deepEqual([...visibleTaskIds(tasks, { attention: "none" })], ["parent"]);
  assert.deepEqual([...visibleTaskIds(tasks, { attention: "clarify" })], ["safe"]);
});

test("shared attention history includes only the category and note, with legacy aliases", () => {
  const rows = ["stress_type", "attention_action", "block_reason", "attention_note", "delivery_risk", "stress_score", "status"].map(field_name => ({ field_name, timestamp: "2026-12-23 10:00" }));
  assert.deepEqual(historyRows(rows, "attention").map(row => row.field_name), ["stress_type", "attention_action", "block_reason", "attention_note"]);
  assert.equal(historyRows(rows).length, 7, "Other fields remain available in full task history");
  assert.deepEqual(historyRows(rows, "attention_note").map(row => row.field_name), ["block_reason", "attention_note"]);
  assert.deepEqual(historyRows(rows, "attention_action").map(row => row.field_name), ["stress_type", "attention_action"]);
  assert.equal(historyValue("attention_action", null), "Not specified (legacy)");
  assert.equal(historyValue("attention_action", "none"), "None");
  assert.equal(historyValue("stress_type", "challenge"), "Solve");
  assert.equal(historyValue("stress_type", ""), "");
  assert.equal(historyValue("stress_type", "at-risk"), "At Risk");
  assert.equal(historyValue("delivery_risk", "True"), "Flagged");
  assert.equal(historyValue("delivery_risk", "False"), "Not flagged");
  assert.equal(historyValue("delivery_risk", null), "");
  assert.equal(fieldName("attention_note"), "Attention note");
});

test("attention autosaves preserve failed drafts and record only net session changes", async () => {
  const initial = { title: "Task", attention_action: "at_risk", attention_note: "Old note" };
  const writes = [];
  let fail = true;
  const session = createSaveSession({ initial, persist: async payload => { if (fail) throw new Error("Save failed"); writes.push(payload); } });
  const changed = { ...initial, attention_action: "solve", attention_note: "Investigate cause" };
  session.update(changed, { autosave: false });
  await assert.rejects(session.save(), /Save failed/);
  assert.deepEqual(session.draft, changed);
  fail = false;
  await session.save();
  await session.save({ recordLog: true });
  assert.deepEqual(writes.at(-1).log_origin, initial);
  assert.ok(!("delivery_risk" in writes.at(-1)));
  await session.save({ recordLog: true });
  assert.equal(writes.length, 2);
  session.dispose();
});
