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
  result_schema: "kanban.result.v1",
  footer: "约束：只在分配的 worktree 内工作。",
  fields: ["description", "attention_note", "scope", "deliverable", "criteria", "risk", "next", "verify"],
  templates: [
    { id: "scope", label: "Clarify scope", hint: "Sharpen scope.", target_field: "scope", prompt: "澄清 Scope。" },
    { id: "risk", label: "Assess risk", hint: "List risks.", target_field: "risk", prompt: "识别风险。" },
  ],
};

test("template draft and payload expose only editable flat fields", () => {
  const draft = templateDraft(projection.templates[0]);
  assert.deepEqual(Object.keys(draft).sort(), ["hint", "id", "label", "prompt", "target_field"]);
  const payload = templatesPayload([draft]);
  assert.deepEqual(Object.keys(payload), ["templates"]);
  assert.deepEqual(Object.keys(payload.templates[0]).sort(), ["hint", "id", "label", "prompt", "target_field"]);
  assert.equal("config_file" in payload, false);
});

test("template session tracks dirty edits including footer and preserves payload copies for retry", () => {
  const session = createAgentTemplateSession(projection);
  assert.equal(session.dirty, false);
  const draft = session.draft;
  draft[0].prompt += "\n补充要求";
  session.update(draft);
  assert.equal(session.dirty, true);
  session.updateFooter("新的 footer");
  const payload = session.payload();
  assert.match(payload.templates[0].prompt, /补充要求/);
  assert.equal(payload.footer, "新的 footer");
  payload.templates[0].prompt = "MUTATED";
  payload.footer = "MUTATED";
  assert.match(session.payload().templates[0].prompt, /补充要求/);
  assert.equal(session.payload().footer, "新的 footer");
});

test("new template ids are lowercase unique slugs", () => {
  assert.equal(templateIdFromLabel("Clarify Scope!", []), "clarify-scope");
  assert.equal(templateIdFromLabel("Clarify Scope!", ["clarify-scope"]), "clarify-scope-2");
  assert.equal(templateIdFromLabel("中文", []), "template");
});

test("launch prompt puts Request first, then Task and Output as plain editable text", () => {
  const snapshot = "## Task\nTitle: Fix export\nTask description: Fails on retry\n";
  const prompt = renderLaunchPrompt(snapshot, projection.templates[0], projection.footer);
  assert.match(prompt, /^## Request\n澄清 Scope。/);
  assert.match(prompt, /\n\n## Task\nTitle: Fix export\nTask description: Fails on retry/);
  assert.match(prompt, /## Output\n最终回复末尾输出一个 kanban\.result\.v1 JSON 代码块/);
  assert.match(prompt, /"target_field": "scope"/);
  assert.match(prompt, /```json/);
  assert.ok(prompt.trimEnd().endsWith(projection.footer), "complete prompt includes the configured footer");
  const none = renderLaunchPrompt(snapshot, null, projection.footer);
  assert.match(none, /## Request/);
  assert.match(none, /"target_field": "description"/);
  assert.equal(renderOutputContract("risk").includes('"target_field": "risk"'), true);
});

test("old workflow config, page module and Settings entry are removed", () => {
  assert.equal(existsSync(new URL("../config/agent-workflow.json", import.meta.url)), false);
  assert.equal(existsSync(new URL("../config/prompts/agent", import.meta.url)), false);
  assert.equal(existsSync(new URL("../static/js/agent-workflow.mjs", import.meta.url)), false);
  const config = JSON.parse(readFileSync(new URL("../config/agent-prompts.json", import.meta.url), "utf8"));
  assert.equal(config.result_schema, "kanban.result.v1");
  assert.deepEqual(config.templates.map((item) => item.id), ["develop", "investigate", "scope", "risk", "next", "verify"]);
  assert.equal(config.templates[0].label, "Start development");
  assert.match(config.templates[0].prompt, /开始开发当前任务/);
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.equal(html.includes("agent-workflow-dialog"), false);
  assert.match(html, /id="agent-templates-dialog"/);
  assert.match(html, /id="agent-templates-settings-button"/);
  assert.match(html, /id="dispatch-manage-templates"/);
  assert.match(html, /id="agent-templates-footer"/);
  assert.equal(html.includes('id="dispatch-prompt-footer"'), false);
  assert.match(html, /Default prompt footer \(future launches\)/);
  assert.match(html, /id="dispatch-template-tabs"/);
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
