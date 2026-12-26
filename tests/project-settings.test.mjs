import test from "node:test";
import assert from "node:assert/strict";
import { executionDraft, executionPayload, createProjectSettingsSession } from "../static/js/project-settings.mjs";

const repo = { key: "repo_1", name: "Service", aliases: ["CPS"], path: "/repos/service", environment: "local", run_instructions: "Run with existing runtime", verification: ["unit tests", "API checks"], productive_branches: ["production"] };
const execution = { targets: [repo], default_target: repo.key, agent: null, model: null, effort: null };

test("base branch survives drafts, edits and candidate import; old bindings stay optional", () => {
  const session = createProjectSettingsSession({ id: "p1", execution });
  assert.equal(session.draft.targets[0].base_branch, "");
  assert.equal(session.payload().execution.targets[0].base_branch, null);
  const draft = session.draft;
  draft.targets[0].base_branch = " origin/main "; session.update(draft);
  assert.equal(session.dirty, true);
  assert.equal(session.payload().execution.targets[0].base_branch, "origin/main");
  assert.deepEqual(session.payload().expected_execution, execution);
  const imported = createProjectSettingsSession({ id: "p2" });
  imported.importCandidates([{ ...repo, base_branch: "release/dev" }]);
  assert.equal(imported.payload().execution.targets[0].base_branch, "release/dev");
  imported.add("new");
  assert.equal(imported.payload().execution.targets[1].base_branch, null);
});

test("draft retains generated identity, aliases and multiline run/test instructions", () => {
  const before = JSON.stringify(execution);
  const draft = executionDraft(execution);
  assert.equal(draft.targets[0].key, repo.key);
  assert.equal(draft.targets[0].test_instructions, "unit tests\n\nAPI checks");
  draft.targets[0].name = "Renamed";
  draft.targets[0].aliases = ["CPS-service"];
  assert.equal(executionPayload(draft).default_target, repo.key);
  assert.equal(executionPayload(draft).targets[0].key, repo.key);
  assert.equal(JSON.stringify(execution), before);
});

test("no repositories is an explicit payload, with optional Agent values", () => {
  const draft = executionDraft();
  draft.agent = " "; draft.model = " "; draft.effort = " ";
  assert.deepEqual(executionPayload(draft), { targets: [], default_target: null, agent: null, model: null, effort: null });
});

test("session captures the exact expected config without task data", () => {
  const session = createProjectSettingsSession({ id: "p1", execution, tasks: [{ title: "KEEP_PRIVATE" }] });
  assert.equal(session.dirty, false);
  const draft = session.draft;
  draft.targets[0].name = "Changed"; session.update(draft);
  const payload = session.payload();
  assert.equal(session.dirty, true);
  assert.deepEqual(payload.expected_execution, execution);
  assert.equal(JSON.stringify(payload).includes("KEEP_PRIVATE"), false);
  payload.expected_execution.targets[0].name = "MUTATED_RESPONSE";
  assert.equal(session.payload().expected_execution.targets[0].name, repo.name);
});

test("removing default repository clears default but never alters the source project", () => {
  const project = { id: "p1", execution, tasks: [{ id: "t1" }] }, before = JSON.stringify(project);
  const session = createProjectSettingsSession(project);
  session.remove(repo.key);
  assert.equal(session.payload().execution.targets.length, 0);
  assert.equal(session.payload().execution.default_target, null);
  assert.equal(JSON.stringify(project), before);
});

test("candidate import adds draft-only rows without importing defaults or confirmation flags", () => {
  const session = createProjectSettingsSession({ id: "p1" });
  session.importCandidates([{ ...repo, confirmed: true }]);
  assert.equal(session.dirty, true);
  assert.equal(session.payload().expected_execution, null);
  assert.equal(session.payload().execution.default_target, null);
  assert.equal(session.payload().execution.agent, null);
  assert.equal("confirmed" in session.payload().execution.targets[0], false);
});

test("candidate conflicts never overwrite current draft repository paths or instructions", () => {
  const session = createProjectSettingsSession({ id: "p1", execution });
  session.importCandidates([{ ...repo, path: "/different", run_instructions: "DO_NOT_OVERWRITE" }, { ...repo, key: "new-key" }]);
  assert.equal(session.draft.targets.length, 1);
  assert.equal(session.draft.targets[0].path, repo.path);
  assert.equal(session.draft.targets[0].run_instructions, repo.run_instructions);
});

test("failed save can reuse the full draft and original snapshot on retry", async () => {
  const session = createProjectSettingsSession({ id: "p1", execution });
  const draft = session.draft; draft.targets[0].test_instructions = "New regression test"; session.update(draft);
  const payload = session.payload();
  await assert.rejects(Promise.reject(new Error("Network unavailable")));
  assert.deepEqual(session.payload(), payload);
  assert.equal(session.dirty, true);
});

test("new repositories receive internal identities, and import limits preserve the previous draft", () => {
  const session = createProjectSettingsSession({ id: "p1" });
  session.add("generated-identity");
  assert.equal(session.draft.targets[0].key, "generated-identity");
  const before = session.draft;
  assert.throws(() => session.importCandidates(Array.from({ length: 30 }, (_, i) => ({ ...repo, key: `key-${i}`, path: `/repo-${i}` }))));
  assert.deepEqual(session.draft, before);
});
