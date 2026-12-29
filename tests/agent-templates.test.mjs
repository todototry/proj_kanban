import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  templateDraft,
  templatesPayload,
  templateIdFromLabel,
  createAgentTemplateSession,
  renderOutputContract,
  renderLaunchPrompt,
} from "../static/js/agent-templates.mjs";

const projection = {
  version: 2,
  result_schema: "kanban.result.v2",
  footer: "约束：只在分配的 worktree 内工作。",
  fields: ["description", "attention_note", "scope", "deliverable", "criteria", "risk", "next", "wait", "when"],
  artifact_kinds: ["commit", "file", "test_result", "benchmark", "note", "report", "other"],
  templates: [
    {
      id: "define-task", label: "Define task", hint: "Turn the idea into an agreement.",
      stage: "defining", objective: "形成可执行的工作约定",
      target_fields: ["scope", "deliverable", "criteria", "who", "description"],
      expected_artifacts: ["note"], prompt: "整理工作约定。",
    },
    {
      id: "start-development", label: "Start development", hint: "Implement the agreed task.",
      stage: "in_progress", objective: "完成已约定的实现并验证结果",
      target_fields: ["approach", "find", "risk", "ship", "description"],
      expected_artifacts: ["commit", "file", "test_result", "benchmark"], prompt: "实现并验证。",
    },
  ],
};

test("template draft and payload expose stage playbook fields", () => {
  const draft = templateDraft(projection.templates[0]);
  assert.deepEqual(Object.keys(draft).sort(), ["expected_artifacts", "hint", "id", "label", "objective", "prompt", "stage", "target_fields"]);
  assert.deepEqual(draft.target_fields, ["scope", "deliverable", "criteria", "who", "description"]);
  const payload = templatesPayload([draft]);
  assert.deepEqual(Object.keys(payload), ["templates"]);
  assert.deepEqual(Object.keys(payload.templates[0]).sort(), ["expected_artifacts", "hint", "id", "label", "objective", "prompt", "stage", "target_fields"]);
  assert.equal("config_file" in payload, false);
});

test("legacy v1 template drafts normalize in memory to stage playbooks", () => {
  const draft = templateDraft({ id: "scope", label: "Clarify scope", hint: "Sharpen scope.", target_field: "scope", prompt: "P" });
  assert.equal(draft.stage, "specialist");
  assert.equal(draft.objective, "Sharpen scope.");
  assert.deepEqual(draft.target_fields, ["scope"]);
  assert.deepEqual(draft.expected_artifacts, ["note"]);
});

test("template session tracks dirty edits including footer and preserves payload copies for retry", () => {
  const session = createAgentTemplateSession(projection);
  assert.equal(session.dirty, false);
  const draft = session.draft;
  draft[0].prompt += "\n补充要求";
  draft[0].target_fields.push("who");
  session.update(draft);
  assert.equal(session.dirty, true);
  session.updateFooter("新的 footer");
  const payload = session.payload();
  assert.match(payload.templates[0].prompt, /补充要求/);
  assert.equal(payload.templates[0].target_fields.at(-1), "who");
  assert.equal(payload.footer, "新的 footer");
  payload.templates[0].prompt = "MUTATED";
  payload.templates[0].target_fields.push("risk");
  payload.footer = "MUTATED";
  assert.match(session.payload().templates[0].prompt, /补充要求/);
  assert.equal(session.payload().templates[0].target_fields.at(-1), "who");
  assert.equal(session.payload().footer, "新的 footer");
});

test("new template ids are lowercase unique slugs", () => {
  assert.equal(templateIdFromLabel("Clarify Scope!", []), "clarify-scope");
  assert.equal(templateIdFromLabel("Clarify Scope!", ["clarify-scope"]), "clarify-scope-2");
  assert.equal(templateIdFromLabel("中文", []), "template");
});

test("launch prompt renders objective, snapshot, fields, artifacts and v2 contract with footer", () => {
  const snapshot = "## Task\nTitle: Fix export\nTask description: Fails on retry\n";
  const template = projection.templates[1];
  const prompt = renderLaunchPrompt(snapshot, template, projection.footer);
  assert.match(prompt, /^## Request\n实现并验证。/);
  assert.match(prompt, /## 阶段目标\n完成已约定的实现并验证结果/);
  assert.match(prompt, /\n\n## Task\nTitle: Fix export\nTask description: Fails on retry/);
  assert.match(prompt, /## 期望处理的字段[\s\S]*approach, find, risk, ship, description/);
  assert.match(prompt, /## 期望产物[\s\S]*commit, file, test_result, benchmark/);
  assert.match(prompt, /## Output\n最终回复末尾输出一个 kanban\.result\.v2 JSON 代码块/);
  assert.match(prompt, /"schema": "kanban\.result\.v2"/);
  assert.match(prompt, /"field_proposals"/);
  assert.match(prompt, /"artifacts"/);
  assert.match(prompt, /"failure_rate"/);
  assert.match(prompt, /"field": "approach"/);
  assert.match(prompt, /"field": "find"/);
  assert.doesNotMatch(prompt, /"field": "risk"/);
  assert.ok(prompt.trimEnd().endsWith(projection.footer), "complete prompt includes the configured footer");
  const none = renderLaunchPrompt(snapshot, null, projection.footer);
  assert.match(none, /## Request/);
  assert.match(none, /"schema": "kanban\.result\.v2"/);
  assert.match(renderOutputContract(["risk", "next"]), /"field": "risk"/);
  assert.match(renderOutputContract(["risk", "next"]), /"field": "next"/);
});

test("tracked config is version 2 with the default stage playbooks", () => {
  assert.equal(existsSync(new URL("../config/agent-workflow.json", import.meta.url)), false);
  assert.equal(existsSync(new URL("../config/prompts/agent", import.meta.url)), false);
  assert.equal(existsSync(new URL("../static/js/agent-workflow.mjs", import.meta.url)), false);
  const config = JSON.parse(readFileSync(new URL("../config/agent-prompts.json", import.meta.url), "utf8"));
  assert.equal(config.version, 2);
  assert.equal(config.result_schema, "kanban.result.v2");
  assert.deepEqual(config.templates.map((item) => item.id), [
    "clarify-value", "define-task", "start-development", "unblock-task",
    "verify-delivery", "investigate-task", "assess-risk",
  ]);
  for (const template of config.templates) {
    assert.ok(template.stage);
    assert.ok(template.objective);
    assert.ok(template.target_fields.length);
    assert.ok(Array.isArray(template.expected_artifacts));
    assert.equal(template.target_fields.includes("class"), false);
    assert.equal("target_field" in template, false);
  }
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.equal(html.includes("agent-workflow-dialog"), false);
  assert.match(html, /id="agent-templates-dialog"/);
  assert.match(html, /id="agent-templates-settings-button"/);
  assert.match(html, /id="dispatch-manage-templates"/);
  assert.match(html, /id="agent-templates-footer"/);
  assert.equal(html.includes('id="dispatch-prompt-footer"'), false);
  assert.match(html, /Default prompt footer \(future launches\)/);
  assert.match(html, /id="dispatch-template-tabs"/);
  assert.match(html, /id="dispatch-template-info"/);
  assert.match(html, /id="agent-template-stage"/);
  assert.match(html, /id="agent-template-objective"/);
  assert.match(html, /id="agent-template-target-fields"/);
  assert.match(html, /id="agent-template-expected-artifacts"/);
  assert.match(html, /id="history-dock"|data-history-dock/);
  assert.match(html, /data-history-toggle/);
  assert.equal(html.includes('id="dispatch-full-prompt"'), false);
  assert.doesNotMatch(html, /id="dispatch-template"/);
  assert.doesNotMatch(html, /name="mode"/);
  assert.match(html, /data-agent-tab="launch"/);
  assert.match(html, /data-agent-tab="review"/);
  assert.match(html, /data-agent-tab="run"/);
  assert.match(html, /data-agent-tab="templates"/);
  const tabOrder = [...html.matchAll(/data-agent-tab="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabOrder.slice(0, 4), ["launch", "run", "review", "templates"]);
  assert.match(html, /<select name="agent"><option value="">Orca default<\/option><\/select>/);
  assert.match(config.footer, /worktree/);
});
