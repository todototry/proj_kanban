import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../static/js/api.mjs";
import { createSaveSession } from "../static/js/task-detail.mjs";
import { historyRows, historyValue, agreementHistoryRows } from "../static/js/history.mjs";

test("portable events keep sequence order, native values, legacy aliases and parent source", () => {
  const events = [
    { event_type: "field_changed", sequence: 2, payload: { field: "criteria", before: "", after: "new" }, metadata: {}, time_text: "Unknown date" },
    { event_type: "field_changed", sequence: 1, payload: { field: "finish", before: "", after: "old" }, metadata: { followed_parent_id: "p", followed_parent_title: "Parent" }, time_text: "2099-01-01" },
  ];
  assert.deepEqual(historyRows(events, "criteria").map(row => row.new_state), ["new", "old"]);
  assert.equal(historyRows(events)[1].followed_parent_title, "Parent");
  assert.equal(agreementHistoryRows(events).length, 2);
  assert.equal(historyValue("task_ids", ["t1"]), '[\n  "t1"\n]');
  assert.equal(historyValue("hidden", false), "false");
});

test("history pagination never publishes history as board state", async () => {
  const calls = [];
  let published = 0;
  const store = createStore(async (path) => {
    calls.push(path);
    return path.includes("before=") ? { store_id: "board", events: [{ sequence: 1 }], next_before: null }
      : { store_id: "board", events: [{ sequence: 2 }], next_before: 2 };
  });
  store.subscribe(() => published++);
  assert.deepEqual(await store.history({ entity_id: "t1" }), [{ sequence: 2 }, { sequence: 1 }]);
  assert.equal(published, 0);
  assert.ok(calls[1].includes("before=2"));
});

test("history rejects foreign stores and nonadvancing cursors", async () => {
  let calls = 0;
  const store = createStore(async () => ({ store_id: ++calls === 1 ? "first" : "other", events: [], next_before: 2 }));
  await assert.rejects(store.history(), /store changed/);
  const stuck = createStore(async () => ({ store_id: "same", events: [], next_before: 2 }));
  await assert.rejects(stuck.history(), /did not advance/);
});

test("migration and import commands serialize and load complete state after metadata", async () => {
  const paths = [];
  const store = createStore(async path => { paths.push(path); return path === "/api/state" ? { projects: [{ id: "new" }] } : { migrated: true }; });
  const result = await store.command("/api/history/migrate", { method: "POST" });
  assert.equal(result.migrated, true);
  assert.equal(store.state.projects[0].id, "new");
  assert.deepEqual(paths, ["/api/history/migrate", "/api/state"]);
});

test("failed save retries reuse identity while changed drafts get a new identity", async () => {
  const identities = [];
  let fail = true;
  const session = createSaveSession({ initial: { title: "A" }, persist: async (_body, request) => {
    identities.push(request.mutationId); if (fail) throw new Error("lost reply");
  } });
  session.update({ title: "B" }, { autosave: false });
  await assert.rejects(session.save({ recordLog: true }), /lost reply/);
  fail = false;
  await session.save({ recordLog: true });
  assert.equal(identities[0], identities[1]);
  session.update({ title: "C" }, { autosave: false });
  await session.save({ recordLog: true });
  assert.notEqual(identities[1], identities[2]);
  session.dispose();
});
