import { createAiSettings } from "../static/js/ai-settings.mjs";
import { createAiPromptSettings } from "../static/js/ai-prompts.mjs";

const FIELDS = [
  ["title", "Title", 200], ["description", "Description", 4000], ["attention_note", "Attention note", 500],
  ["checks.pain", "Pain", 4000], ["checks.value", "Value", 4000], ["checks.scope", "Scope", 4000],
  ["checks.deliverable", "Deliverable", 4000], ["checks.criteria", "Criteria", 4000], ["checks.who", "Who", 4000],
  ["checks.ship", "Ship", 4000], ["checks.approach", "Approach", 4000], ["checks.find", "Find", 4000],
  ["checks.risk", "Risk", 4000], ["checks.stuck", "Stuck", 4000], ["checks.wait", "Dependency", 4000],
  ["checks.verify", "Verify", 4000], ["checks.fit", "Fit", 4000], ["checks.next", "Next", 4000],
].map(([id, label, limit]) => ({ id, label, limit }));

const BASE = {
  backlog: ["title", "description", "checks.pain", "checks.value"],
  defining: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who"],
  in_progress: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.ship", "checks.approach", "checks.find", "checks.risk"],
  blocked: ["title", "description", "attention_note", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.stuck", "checks.wait"],
  delivering: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
  archived: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
};
const STAGE_DEFAULTS = Object.fromEntries(Object.entries(BASE).map(([stage, fields]) => [stage, fields.includes("checks.verify") ? fields : [...fields, "checks.verify"]]));

const projection = (overrides = {}) => ({
  configured: true,
  default_endpoint_id: "ep_test",
  endpoints: [{
    id: "ep_test", name: "CC Switch", protocol: "anthropic",
    base_url: "http://127.0.0.1:15721/v1", model: "fictional-model",
    is_default: true, last_test: { ok: true, at: "2026-12-28T15:00:00+08:00" },
  }],
  model_aliases: {},
  auth_configured: false,
  auth_env: "KANBAN_AI_API_KEY",
  config_error: null,
  field_contract: FIELDS,
  stage_defaults: STAGE_DEFAULTS,
  prompt_version: "task-enrich-v2",
  ...overrides,
});

export function registerTaskEnrichTests(test, assert, equal, { detail, store, initial, pause, aiTest }) {
  const $ = (id) => document.getElementById(id);
  const form = () => $("detail-form");
  const popup = () => $("task-enrich-dialog");
  const refineDialog = () => $("task-enrich-refine-dialog");
  const checkInput = (id) => form().querySelector(`[data-check="${id}"]`);
  const setInput = (node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); };
  const wait = async (predicate, message = "condition") => {
    const deadline = Date.now() + 3000;
    while (!predicate()) { assert(Date.now() < deadline, `Timed out waiting for ${message}`); await pause(15); }
  };
  const resetStore = () => {
    store.state = { projects: [structuredClone(initial)] };
    store.state.projects[0].tasks[1].checks = { class: "decided", criteria: "Provide a report", who: "Owner is responsible", scope: "Focused scope", deliverable: "A report" };
  };
  const resetAi = (next = projection()) => {
    aiTest.projection = next;
    aiTest.loadSettings = null;
    aiTest.generator = null;
    aiTest.aliasGenerator = null;
    aiTest.previewPrompt = async (kind, request) => ({
      schema_version: 1, kind, prompt_version: "task-enrich-v2", prompt_revision: "test-rev",
      system_prompt: "SYSTEM PREVIEW PROMPT", user_prompt: "USER PREVIEW PROMPT",
      endpoint: { protocol: "anthropic", base_url: "http://127.0.0.1:15721/v1", model: "fictional-model" },
      content_language: "English", target_fields: request?.field ? [request.field] : [],
      warnings: [], prompt_path: "prompts/task-ai-enrichment.json",
    });
    aiTest.openSettingsCalls = 0;
    aiTest.promptSettingsCalls = 0;
  };
  const open = async (id = "b") => {
    await detail.open(id);
    await wait(() => $("task-detail").open && form().querySelector('[data-ai-field="title"]'), "task detail and AI entry");
  };
  const noPrivacyCopy = () => {
    const text = popup().textContent;
    assert(!text.includes("Sends the current task context"), "Popup has no proxy/destination explanation");
    assert(!text.includes("local proxy may forward"), "Popup has no privacy boilerplate");
    equal($("task-enrich-destination"), null, "Destination node is removed from the popup");
  };
  const submitRefine = async (instruction) => {
    await wait(() => refineDialog().open, "refine prompt");
    setInput($("task-enrich-refine-text"), instruction);
    $("task-enrich-refine-form").requestSubmit();
    await wait(() => !refineDialog().open, "refine prompt closes");
  };
  const questionsAboveBody = () => {
    const questions = $("task-enrich-questions"), target = $("task-enrich-targets"), preview = $("task-enrich-preview");
    const next = target.hidden ? preview : target;
    return Boolean(questions.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
  };

  test("Title field popup auto-generates, stacks Current/Suggested, shows questions at top and uses prompt-box Regenerate", async () => {
    resetStore(); resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        field: payload.field, before: payload.task.title,
        after: calls.length === 1 ? "Concise specific title" : "Short title",
        questions: calls.length === 1 ? ["Who accepts the title?"] : [],
        prompt_version: "task-enrich-v2", warnings: [],
      };
    };
    try {
      await open();
      assert(form().querySelector(".detail-ai-button"), "Whole-task AI improve entry is kept");
      setInput(form().elements.title, "Draft title before AI");
      setInput(form().elements.description, "Context notes");
      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => popup().open && calls.length === 1 && !$("task-enrich-preview").hidden, "title preview");
      const first = calls[0];
      equal(first.field, "title");
      assert(!("target_fields" in first), "Field request has no target field list");
      equal(first.task.title, "Draft title before AI");
      equal(first.task.description, "Context notes");
      equal(first.task.checks.class, "decided");
      equal(first.task.checks.deliverable, "A report");
      equal($("task-enrich-title").textContent, "Improve Title");
      assert(!popup().querySelector('input[type="checkbox"], .ai-change-row, .ai-kind'), "Field popup has no multi-field review");
      assert($("task-enrich-summary").hidden, "Field popup hides task summary");
      assert($("task-enrich-targets").hidden, "Field popup hides field selection");
      equal($("task-enrich-before").textContent, "Draft title before AI");
      equal($("task-enrich-after").value, "Concise specific title");
      const diffStyle = getComputedStyle($("task-enrich-single"));
      equal(diffStyle.display, "grid", "Current and Suggested use a left/right comparison grid");
      equal(diffStyle.gridTemplateColumns.split(" ").length, 2, "Current and Suggested sit side by side");
      assert(popup().getBoundingClientRect().width >= 1000, "AI popup is wide enough for side-by-side comparison");
      assert($("task-enrich-questions").textContent.includes("Questions for you"), "Field questions are displayed");
      assert($("task-enrich-questions").textContent.includes("Who accepts the title?"), "Field question is shown");
      assert(questionsAboveBody(), "Questions for you sits at the top of the popup body");
      noPrivacyCopy();

      $("task-enrich-regenerate").click();
      await submitRefine("Keep it shorter.");
      await wait(() => calls.length === 2 && $("task-enrich-after").value === "Short title", "targeted field regeneration");
      equal(calls[1].refinement, "Keep it shorter.");
      equal(calls[1].previous_value, "Concise specific title");
      $("task-enrich-apply").click();
      await wait(() => !popup().open, "field apply closes popup");
      equal(store.task("b").title, "Short title");
      equal(store.task("b").checks.deliverable, "A report");
      equal(store.task("b").status, "defining");
      equal(store.task("b").action_log?.length || 0, 0);
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Specific field apply updates only itself and preserves other checks", async () => {
    resetStore(); resetAi();
    let captured = null;
    aiTest.generator = async (payload) => {
      captured = structuredClone(payload);
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        field: payload.field, before: "A report", after: "A CSV export reviewed by the owner",
        questions: [], prompt_version: "task-enrich-v2", warnings: [],
      };
    };
    try {
      await open();
      form().querySelector('[data-ai-field="checks.deliverable"]').click();
      await wait(() => popup().open && captured && !$("task-enrich-preview").hidden, "deliverable preview");
      equal(captured.field, "checks.deliverable");
      equal(captured.task.checks.criteria, "Provide a report");
      equal($("task-enrich-title").textContent, "Improve Deliverable");
      equal($("task-enrich-before").textContent, "A report");
      equal($("task-enrich-after").value, "A CSV export reviewed by the owner");
      const beforeWrites = aiTest.getWrites().length;
      $("task-enrich-apply").click();
      await wait(() => !popup().open, "apply closes popup");
      equal(checkInput("deliverable").value, "A CSV export reviewed by the owner");
      equal(checkInput("criteria").value, "Provide a report");
      equal(aiTest.getWrites().length, beforeWrites + 1);
    } finally { if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Whole-task popup shows field checkboxes with Verify default, direct per-row Apply/Regenerate and refine prompt", async () => {
    resetStore(); resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (calls.length === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Criteria can be more observable.",
          changes: [
            { before: "Provide a report", field: "checks.criteria", after: "CSV reviewed and accepted by the owner.", reason: "Make acceptance observable.", kind: "wording" },
            { before: "Another task", field: "title", after: "Proposed title", reason: "Sharpen the title.", kind: "proposal" },
          ],
          questions: ["Who accepts the output?"], warnings: [],
        };
      }
      if (calls.length === 2) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Shortened criteria.",
          changes: [
            { before: "Provide a report", field: "checks.criteria", after: "Owner checks the CSV.", reason: "Shorter and observable.", kind: "wording" },
          ],
          questions: ["Which CSV columns are required?"], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Selected fields refreshed.",
        changes: [
          { before: "Provide a report", field: "checks.criteria", after: "Owner verifies the CSV.", reason: "Observable.", kind: "wording" },
        ],
        questions: [], warnings: [],
      };
    };
    try {
      await open();
      setInput(form().elements.description, "Unrelated notes keep");
      setInput(checkInput("criteria"), "Provide a report");
      form().querySelector(".detail-ai-button").click();
      await wait(() => popup().open && calls.length === 1 && !$("task-enrich-preview").hidden, "whole-task preview");
      const first = calls[0];
      equal(first.targets, STAGE_DEFAULTS.defining, "Default important fields are selected and include Verify");
      equal(first.task.checks.class, "decided");
      equal($("task-enrich-title").textContent, "AI improve task");
      assert(!$("task-enrich-targets").hidden, "Global popup shows field checkboxes");
      const targetBoxes = [...$("task-enrich-target-grid").querySelectorAll('input[type="checkbox"]')];
      equal(targetBoxes.length, FIELDS.length, "All improvable fields are listed");
      assert(targetBoxes.find((box) => box.value === "title").checked, "Default title is checked");
      assert(targetBoxes.find((box) => box.value === "checks.deliverable").checked, "Default Deliverable is checked");
      assert(targetBoxes.find((box) => box.value === "checks.verify").checked, "Verify is checked by default");
      assert(!targetBoxes.find((box) => box.value === "checks.stuck").checked, "Non-default field is unchecked");
      assert(questionsAboveBody(), "Questions for you is placed at the top of the popup");

      const rows = [...$("task-enrich-rows").querySelectorAll(".ai-change-row")];
      equal(rows.length, 2);
      assert(!popup().querySelector('.ai-change-row input[type="checkbox"]'), "Result rows have no checkboxes");
      assert(rows.every((row) => row.querySelector(".ai-suggested-head .ai-row-apply")), "Each suggestion has a direct Apply button");
      assert(rows.every((row) => row.querySelector(".ai-suggested-head .ai-row-regenerate")), "Each suggestion has a Regenerate button");
      assert(rows.every((row) => getComputedStyle(row.querySelector(".ai-diff")).display === "grid"), "Global Current/Suggested use side-by-side grid");
      assert(rows.every((row) => getComputedStyle(row.querySelector(".ai-before")).height === getComputedStyle(row.querySelector("textarea")).height), "Current and Suggested boxes align in height");
      assert($("task-enrich-questions").textContent.includes("Questions for you"), "Questions for you heading is shown");
      assert($("task-enrich-questions").textContent.includes("Who accepts the output?"), "Question is displayed");
      assert($("task-enrich-apply").hidden, "Whole-task mode has no footer Apply");
      noPrivacyCopy();

      const criteriaRow = rows.find((row) => row.dataset.aiField === "checks.criteria");
      criteriaRow.querySelector(".ai-row-regenerate").click();
      await wait(() => refineDialog().open && $("task-enrich-refine-title").textContent === "Regenerate Criteria", "per-row refine prompt");
      equal($("task-enrich-refine-dialog").textContent.includes("only Criteria"), true, "Refine prompt scopes only this field");
      await submitRefine("Make criteria shorter and keep the owner.");
      await wait(() => calls.length === 2 && $("task-enrich-rows").textContent.includes("Owner checks the CSV."), "per-row regeneration");
      equal(calls[1].targets, ["checks.criteria"], "Per-row Regenerate targets only that field");
      equal(calls[1].previous_changes.length, 1, "Per-row Regenerate sends only that field's previous suggestion");
      equal(calls[1].previous_changes[0].field, "checks.criteria");
      equal(calls[1].refinement, "Make criteria shorter and keep the owner.");
      assert($("task-enrich-rows").textContent.includes("Proposed title"), "Other field suggestions stay visible");
      assert($("task-enrich-questions").textContent.includes("Which CSV columns are required?"), "Updated questions appear");

      const updatedCriteria = $("task-enrich-rows").querySelector('[data-ai-field="checks.criteria"]');
      const beforeWrites = aiTest.getWrites().length;
      updatedCriteria.querySelector(".ai-row-apply").click();
      await wait(() => updatedCriteria.querySelector(".ai-row-apply").textContent === "Applied", "direct row apply");
      equal(checkInput("criteria").value, "Owner checks the CSV.");
      equal(store.task("b").checks.criteria, "Owner checks the CSV.");
      equal(form().elements.title.value, "Another task", "Unapplied title stays unchanged");
      equal(form().elements.description.value, "Unrelated notes keep");
      equal(aiTest.getWrites().length, beforeWrites + 1);
      assert(popup().open, "Direct row apply keeps the popup open for other fields");

      $("task-enrich-target-grid").querySelector('input[value="title"]').click();
      $("task-enrich-regenerate").click();
      await wait(() => refineDialog().open && $("task-enrich-refine-title").textContent === "Regenerate selected fields", "global refine prompt");
      await submitRefine("Tighten the remaining selected fields.");
      await wait(() => calls.length === 3, "selected-fields regeneration");
      assert(!calls[2].targets.includes("title"), "Regenerate selected uses updated field checkboxes");
      assert(calls[2].targets.includes("checks.verify"), "Verify remains selected by default");
      assert(calls[2].previous_changes.every((item) => item.field !== "title"), "Previous comparison excludes deselected fields");
      equal(calls[2].refinement, "Tighten the remaining selected fields.");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Unconfigured field entry opens settings directly, keeps the draft and resumes after configuration", async () => {
    resetStore(); resetAi(projection({ configured: false, default_endpoint_id: null, endpoints: [], model_aliases: {} }));
    try {
      await open();
      setInput(form().elements.title, "Unsaved draft title");
      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => popup().open && $("task-enrich-setup").textContent.includes("not configured"), "unconfigured setup");
      assert(!$("task-enrich-open-settings").hidden, "Setup offers AI settings");
      equal(form().elements.title.value, "Unsaved draft title");
      equal(aiTest.openSettingsCalls, 1);
      assert(popup().open && $("task-detail").open, "Draft and popup stay beneath AI settings");
      resetAi();
      let captured = null;
      aiTest.generator = async (payload) => {
        captured = structuredClone(payload);
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          field: payload.field, before: "Unsaved draft title", after: "Improved unsaved title",
          questions: [], prompt_version: "task-enrich-v2", warnings: [],
        };
      };
      await detail.refreshAi();
      await wait(() => captured && $("task-enrich-after").value === "Improved unsaved title", "automatic generation after configuration");
      equal(captured.field, "title");
      equal(captured.task.title, "Unsaved draft title");
    } finally { if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Configured endpoint generates immediately even when it was never tested", async () => {
    resetStore(); resetAi(projection({
      endpoints: [{ ...projection().endpoints[0], last_test: null }],
    }));
    let generated = false;
    aiTest.generator = async (payload) => {
      generated = true;
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        field: payload.field, before: payload.task.title, after: "Untested endpoint still works",
        questions: [], prompt_version: "task-enrich-v2", warnings: [],
      };
    };
    try {
      await open();
      setInput(form().elements.title, "Keep this draft");
      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => popup().open && $("task-enrich-after").value === "Untested endpoint still works", "automatic generation without verification");
      assert(generated, "Untested endpoint sends the request");
      equal(aiTest.openSettingsCalls, 0, "Configured endpoint never forces AI settings open");
    } finally { if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Closing the popup cancels generation and a failed apply keeps the draft for retry", async () => {
    resetStore(); resetAi();
    let aborted = false;
    aiTest.generator = (_payload, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        const error = new Error("aborted"); error.name = "AbortError"; reject(error);
      }, { once: true });
    });
    try {
      await open();
      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => popup().open && $("task-enrich-status").textContent.includes("Generating"), "generating state");
      $("task-enrich-close").click();
      await wait(() => aborted && !popup().open, "cancelled request and closed popup");
      assert($("task-detail").open, "Task detail stays open after cancelling AI");
      equal(form().elements.title.value, "Another task");

      resetAi();
      aiTest.generator = async (payload) => ({
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        field: payload.field, before: "Provide a report", after: "Observable acceptance evidence.",
        questions: [], prompt_version: "task-enrich-v2", warnings: [],
      });
      form().querySelector('[data-ai-field="checks.criteria"]').click();
      await wait(() => popup().open && !$("task-enrich-preview").hidden && $("task-enrich-after").value === "Observable acceptance evidence.", "criteria preview");
      aiTest.setFailSave(true);
      $("task-enrich-apply").click();
      await wait(() => popup().open && $("task-enrich-error").textContent.includes("saving failed"), "failed save state");
      equal(checkInput("criteria").value, "Observable acceptance evidence.", "Failed save keeps adopted draft value");
      assert($("task-detail").open && detail.dirty, "Failed save keeps detail open and dirty");
      assert($("task-enrich-apply").disabled, "Retry is not a duplicate AI adoption");
      aiTest.setFailSave(false);
      $("task-enrich-done").click();
      await wait(() => !popup().open, "close after failed save");
      $("retry-save").click();
      await wait(() => store.task("b").checks.criteria === "Observable acceptance evidence.", "retry save");
    } finally { aiTest.setFailSave?.(false); if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Background alias generation survives closing the detail and saves with history", async () => {
    resetStore(); resetAi();
    let captured = null, release;
    aiTest.aliasGenerator = (payload) => {
      captured = structuredClone(payload);
      return new Promise((resolve) => { release = () => resolve({ schema_version: 1, request_id: payload.request_id, task_id: payload.task_id, alias: "task/generated-alias", prompt_version: "task-enrich-v2" }); });
    };
    try {
      await open();
      await wait(() => captured, "background alias request starts");
      equal(captured.title, "Another task");
      equal(captured.task_id, "b");
      await detail.close();
      assert(captured, "Alias request is already running when detail closes");
      release();
      await wait(() => store.task("b").alias === "task/generated-alias", "alias persisted after detail closed");
      const write = aiTest.getWrites().find((body) => body.alias === "task/generated-alias");
      assert(write && write.record_log === true, "Background alias save requests a history record");
    } finally { if (popup().open) popup().close(); if ($("task-detail").open) await detail.close(); store.state = { projects: [structuredClone(initial)] }; }

    resetStore(); resetAi(); resetStore();
    store.task("b").alias = "task/manual-alias";
    let called = false;
    aiTest.aliasGenerator = async () => { called = true; return { alias: "task/should-not-use" }; };
    try {
      await open();
      await pause(30);
      assert(!called, "Existing alias skips automatic generation");
      equal(form().elements.alias.value, "task/manual-alias");
    } finally { if (popup().open) popup().close(); if ($("task-detail").open) await detail.close(); store.state = { projects: [structuredClone(initial)] }; }

    resetStore(); resetAi(); resetStore();
    store.task("b").alias = "";
    let releaseManual;
    aiTest.aliasGenerator = () => new Promise((resolve) => { releaseManual = () => resolve({ alias: "task/generated-later" }); });
    try {
      await open();
      setInput(form().elements.alias, "my-manual");
      releaseManual();
      await pause(30);
      equal(form().elements.alias.value, "my-manual");
      equal(store.task("b").alias, "", "Manual in-progress alias is not overwritten by a late background result");
    } finally { if (popup().open) popup().close(); if ($("task-detail").open) await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("View prompt is collapsed by default and loads the rendered prompt only when opened", async () => {
    resetStore(); resetAi();
    const previewCalls = [];
    aiTest.previewPrompt = async (kind, request) => {
      previewCalls.push({ kind, request: structuredClone(request) });
      return {
        schema_version: 1, kind, prompt_version: "task-enrich-v2", prompt_revision: "rev-preview",
        system_prompt: "SYSTEM PROMPT WITH RULES", user_prompt: "USER PROMPT WITH DESCRIPTION",
        endpoint: { protocol: "anthropic", base_url: "http://127.0.0.1:15721/v1", model: "fictional-model" },
        content_language: "English", target_fields: [request.field], warnings: [],
        prompt_path: "prompts/task-ai-enrichment.json",
      };
    };
    aiTest.generator = async (payload) => ({
      schema_version: 1, request_id: payload.request_id, task_id: payload.task_id, prompt_version: "task-enrich-v2", prompt_revision: "rev-preview",
      field: payload.field, before: payload.task.description, after: "Improved description", questions: [], warnings: [],
    });
    const details = $("task-enrich-prompt-details");
    try {
      await open();
      setInput(form().elements.description, "Existing notes");
      form().querySelector('[data-ai-field="description"]').click();
      await wait(() => popup().open && !$("task-enrich-preview").hidden && $("task-enrich-after").value === "Improved description", "description preview");
      assert(!details.open, "Prompt details start collapsed");
      equal(previewCalls.length, 0, "Prompt preview is not requested while collapsed");
      details.querySelector("summary").click();
      await wait(() => details.open && previewCalls.length === 1 && $("task-enrich-prompt-system").textContent.includes("SYSTEM PROMPT"), "prompt preview loads on open");
      equal(previewCalls[0].kind, "field");
      equal(previewCalls[0].request.field, "description");
      assert($("task-enrich-prompt-user").textContent.includes("USER PROMPT"), "User prompt is shown");
      assert(!$("task-enrich-prompt-meta"), "Technical metadata row is removed");
      equal($("task-enrich-prompt-status").textContent, "", "Successful preview does not show config-path metadata");
      for (const metadata of ["task-enrich-v2", "rev-preview", "fictional-model", "http://127.0.0.1:15721/v1", "prompts/task-ai-enrichment.json"]) {
        assert(!details.textContent.includes(metadata), "View prompt contains prompt text, not technical metadata");
      }
      assert(!$("task-enrich-prompt-copy").disabled, "Loaded prompt can be copied");
      $("task-enrich-prompt-settings").click();
      equal(aiTest.promptSettingsCalls, 1, "Prompt settings entry opens from the prompt panel");
    } finally { if (details.open) details.open = false; if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Prompt settings dialog edits Git-tracked instructions and field templates", async () => {
    const base = projection().field_contract || FIELDS;
    const state = {
      config: {
        schema_version: 1,
        global_instructions: "",
        field_instructions: {},
        field_templates: {},
      },
      revision: "rev-1",
      path: "prompts/task-ai-enrichment.json",
      error: null,
      field_contract: base,
      locked_rules: ["JSON output schema and validation", "No tool use"],
    };
    const saves = [];
    const request = {
      async load() { return structuredClone(state); },
      async save(payload) {
        saves.push(structuredClone(payload));
        state.config = structuredClone(payload);
        state.revision = "rev-2";
        return structuredClone(state);
      },
    };
    const changes = [];
    const ui = createAiPromptSettings({ request, onChange: (next) => changes.push(next.revision) });
    const dialog = $("ai-prompts-dialog"), promptForm = $("ai-prompts-form");
    try {
      await ui.open();
      assert(dialog.open, "Prompt settings dialog opens");
      equal($("ai-prompts-path").textContent, "prompts/task-ai-enrichment.json");
      assert($("ai-prompts-locked").textContent.includes("JSON output schema"), "Locked rules are shown separately");
      setInput($("ai-prompts-global"), "Prefer concrete evidence.");
      $("ai-prompts-field").value = "description";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      setInput($("ai-prompts-field-instructions"), "Keep the next small step explicit.");
      setInput($("ai-prompts-field-template"), "Context: [what]; next: [step].");
      promptForm.requestSubmit();
      await wait(() => saves.length === 1 && !ui.busy, "prompt settings save");
      equal(saves[0], {
        schema_version: 1,
        global_instructions: "Prefer concrete evidence.",
        field_instructions: { description: "Keep the next small step explicit." },
        field_templates: { description: "Context: [what]; next: [step]." },
      });
      assert($("ai-prompts-status").textContent.includes("commit"), "Status reminds that Git commit is manual");
      equal(changes, ["rev-2"]);

      $("ai-prompts-field").value = "title";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      assert($("ai-prompts-field-template").disabled, "Title template is locked as code-owned");
      $("ai-prompts-field-reset").click();
      promptForm.requestSubmit();
      await wait(() => saves.length === 2 && !ui.busy, "field reset save");
      assert(!("title" in saves[1].field_instructions), "Clearing a field removes its override");
      assert("description" in saves[1].field_instructions, "Other field overrides stay");
    } finally { if (dialog.open) dialog.close(); }
  });

  test("AI settings UI manages multiple endpoints, default selection and model aliases without credentials", async () => {
    const state = projection({
      configured: false, default_endpoint_id: null, endpoints: [], model_aliases: {},
    });
    const calls = [];
    let failure = null, counter = 0;
    function persist(payload, tested = false) {
      const existing = state.endpoints.find((item) => item.id === payload.endpoint_id);
      if (payload.endpoint_id && !existing) throw new Error("That endpoint is no longer saved. Save the endpoint, then test again.");
      const endpoint = { ...payload.endpoint, id: existing?.id || `ep_${++counter}`, last_test: tested ? { ok: true, at: "2026-12-29T12:00:00Z" } : null };
      if (existing) Object.assign(existing, endpoint);
      else state.endpoints.push(endpoint);
      if (!state.default_endpoint_id) state.default_endpoint_id = endpoint.id;
      state.configured = true;
      if (endpoint.model.startsWith("@")) state.model_aliases[endpoint.model.slice(1)] = payload.model_aliases[endpoint.model.slice(1)];
      else if (!Object.values(state.model_aliases).includes(endpoint.model)) state.model_aliases[endpoint.model] = endpoint.model;
      return endpoint;
    }
    const request = {
      async load() { calls.push(["load"]); return structuredClone(state); },
      async change(payload) {
        calls.push(["change", structuredClone(payload)]);
        if (failure) throw failure;
        if (payload.action === "set_default") state.default_endpoint_id = payload.endpoint_id;
        if (payload.action === "delete_endpoint") {
          state.endpoints = state.endpoints.filter((item) => item.id !== payload.endpoint_id);
          if (state.default_endpoint_id === payload.endpoint_id) state.default_endpoint_id = state.endpoints[0]?.id || null;
        }
        if (payload.action === "save_alias") {
          if (payload.original_name && payload.original_name !== payload.name) delete state.model_aliases[payload.original_name];
          state.model_aliases[payload.name] = payload.target;
          for (const item of state.endpoints) {
            if (item.model === `@${payload.original_name}`) {
              item.model = `@${payload.name}`;
              item.last_test = null;
            }
          }
        }
        if (payload.action === "delete_alias") delete state.model_aliases[payload.name];
        return structuredClone(state);
      },
      async save(payload) {
        calls.push(["save", structuredClone(payload)]);
        state.configured = payload.endpoints.length > 0;
        state.default_endpoint_id = payload.default_endpoint_id;
        state.model_aliases = structuredClone(payload.model_aliases);
        state.endpoints = payload.endpoints.map((endpoint) => ({
          ...structuredClone(endpoint),
          is_default: endpoint.id === payload.default_endpoint_id,
          last_test: null,
        }));
        return structuredClone(state);
      },
      async test(payload) {
        calls.push(["test", structuredClone(payload)]);
        if (failure) throw failure;
        assert(payload.save_endpoint, "Test & Save explicitly requests scoped persistence");
        const saved = persist(payload, true);
        return { ok: true, tested_at: saved.last_test.at, saved_endpoint: true, endpoint_id: saved.id, settings: structuredClone(state) };
      },
    };
    const changes = [];
    const ui = createAiSettings({ request, onChange: (next) => changes.push(next.default_endpoint_id) });
    const dialog = $("ai-settings-dialog"), settingsForm = $("ai-settings-form");
    try {
      await ui.open();
      assert(dialog.open, "AI settings dialog opens");
      equal($("open-ai-settings").textContent, "✨");
      equal($("open-ai-settings").getAttribute("aria-label"), "AI settings");
      assert(!settingsForm.querySelector('input[type="password"], input[name*="key"], input[name*="token"]'), "No credential input exists");
      assert($("ai-auth-status").textContent.includes("KANBAN_AI_API_KEY"), "Auth status names only the server environment variable");
      equal(state.endpoints.length, 0, "Opening does not save a profile");
      assert(!$("ai-endpoint-editor").hidden, "Empty configuration opens the endpoint editor");
      equal($("ai-endpoint-name").value, "CC Switch Codex", "New endpoints start with an editable CC Switch name");
      equal($("ai-endpoint-protocol").value, "openai_chat", "New endpoints default to OpenAI Chat Completions");
      equal($("ai-endpoint-base-url").value, "http://127.0.0.1:6555", "New endpoints start with an editable loopback proxy URL");

      setInput($("ai-endpoint-name"), "CC Switch");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:15721/v1");
      $("ai-endpoint-protocol").value = "openai_chat";
      $("ai-endpoint-protocol").dispatchEvent(new Event("change", { bubbles: true }));
      equal($("ai-endpoint-model-select").value, "__custom__", "With no aliases the model control uses custom input");
      setInput($("ai-endpoint-model-custom"), "fictional-model");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "new endpoint editor test");
      assert(!calls.filter(([name]) => name === "test").at(-1)[1].endpoint_id, "New editor tests a candidate without any persisted ID");
      equal($("ai-editor-status").textContent, "Connected · Saved", "Test success immediately saves and confirms");
      equal(state.endpoints.length, 1, "Test success persists one endpoint without global Save");
      equal(state.model_aliases["fictional-model"], "fictional-model", "Custom model is saved as an alias");
      assert($("ai-alias-list").textContent.includes("fictional-model"), "Auto-added model appears immediately");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "repeat endpoint test and save");
      $("ai-endpoint-cancel").click();
      equal($("ai-endpoint-list").querySelectorAll(".ai-endpoint-row").length, 1, "Endpoint is not duplicated");
      assert($("ai-endpoint-list").textContent.includes("CC Switch"), "Endpoint row appears");
      assert(!calls.some(([name]) => name === "save"), "Endpoint operations never submit the whole configuration");

      $("ai-add-alias").click();
      setInput($("ai-alias-name"), "sonnet");
      setInput($("ai-alias-target"), "claude-sonnet-4-20250514");
      $("ai-alias-save").click();
      await wait(() => !ui.busy, "immediate alias save");
      equal(state.model_aliases.sonnet, "claude-sonnet-4-20250514", "Alias saves without a global action");
      assert($("ai-alias-list").textContent.includes("@sonnet"), "Alias appears in the alias list");
      assert($("ai-alias-list").textContent.includes("claude-sonnet-4-20250514"), "Full model ID is visible in the alias manager");

      $("ai-add-endpoint").click();
      setInput($("ai-endpoint-name"), "Local vLLM");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8000/v1");
      $("ai-endpoint-protocol").value = "openai_chat";
      $("ai-endpoint-protocol").dispatchEvent(new Event("change", { bubbles: true }));
      $("ai-endpoint-model-select").value = "@sonnet";
      $("ai-endpoint-model-select").dispatchEvent(new Event("change", { bubbles: true }));
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "save alias endpoint");
      $("ai-endpoint-cancel").click();
      const rows = [...$("ai-endpoint-list").querySelectorAll(".ai-endpoint-row")];
      equal(rows.length, 2, "Two endpoints are saved independently");
      const aliasRow = rows.find((row) => row.textContent.includes("Local vLLM"));
      assert(aliasRow.textContent.includes("@sonnet"), "Endpoint row shows the alias");
      assert(!aliasRow.textContent.includes("claude-sonnet-4-20250514"), "Endpoint row never shows the resolved full model ID");

      const secondRadio = aliasRow.querySelector('input[type="radio"]');
      secondRadio.checked = true;
      secondRadio.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(() => !ui.busy, "immediate default selection");
      assert(aliasRow.classList.contains("ai-default") || $("ai-endpoint-list").querySelectorAll(".ai-default").length === 1, "Default selection is visible");

      const firstRow = [...$("ai-endpoint-list").querySelectorAll(".ai-endpoint-row")].find((row) => row.textContent.includes("CC Switch"));
      const testButton = [...firstRow.querySelectorAll("button")].find((button) => button.textContent === "Test & Save");
      testButton.click();
      await wait(() => !ui.busy, "row connection test");
      const firstTest = calls.filter(([name]) => name === "test").at(-1)[1];
      equal(firstTest.endpoint_id, state.endpoints[0].id, "Saved row uses its persisted identity");
      equal(firstTest.endpoint, { name: "CC Switch", protocol: "openai_chat", base_url: "http://127.0.0.1:15721/v1", model: "fictional-model" });
      equal(firstTest.model_aliases.sonnet, "claude-sonnet-4-20250514");
      assert($("ai-endpoint-list").textContent.includes("Connected · Saved"), "Saved success replaces draft warnings");
      equal(state.default_endpoint_id, state.endpoints[1].id, "Default selection is already saved independently");

      const rowAction = (name, action) => [...[...$("ai-endpoint-list").querySelectorAll(".ai-endpoint-row")]
        .find((row) => row.textContent.includes(name)).querySelectorAll("button")].find((button) => button.textContent === action);
      rowAction("Local vLLM", "Edit").click();
      equal($("ai-endpoint-name").value, "Local vLLM", "Editing preserves the existing endpoint name");
      equal($("ai-endpoint-base-url").value, "http://127.0.0.1:8000/v1", "Editing preserves the existing endpoint URL");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8001/v1");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "unsaved row editor test");
      const editorTest = calls.filter(([name]) => name === "test").at(-1)[1];
      equal(editorTest.endpoint_id, state.endpoints[1].id, "Editor updates the existing saved endpoint");
      equal(editorTest.endpoint.base_url, "http://127.0.0.1:8001/v1");
      equal(editorTest.endpoint.model, "@sonnet");
      equal(state.endpoints[1].base_url, "http://127.0.0.1:8001/v1", "Changed editor configuration is saved after testing");
      equal($("ai-editor-status").textContent, "Connected · Saved");
      $("ai-endpoint-cancel").click();

      settingsForm.requestSubmit();
      equal(calls.filter(([name]) => name === "save").length, 0, "There is no global save, even on form submission");
      assert(!settingsForm.querySelector('footer button[type="submit"]'), "Global Save AI Settings button is removed");
      assert(!$("ai-endpoint-save"), "Standalone endpoint save is removed; testing is required");
      const saved = structuredClone(state);
      equal(saved.endpoints.length, 2);
      equal(saved.endpoints[0].name, "CC Switch");
      equal(saved.endpoints[0].model, "fictional-model");
      equal(saved.endpoints[1].model, "@sonnet");
      assert(saved.endpoints.every((endpoint) => endpoint.last_test.ok), "All endpoint saves were tested successfully");
      assert(!JSON.stringify(saved.endpoints).includes("claude-sonnet-4-20250514"), "Saving endpoints never includes the resolved model ID for an alias");
      equal(saved.model_aliases, { "fictional-model": "fictional-model", sonnet: "claude-sonnet-4-20250514" });
      equal(saved.default_endpoint_id, saved.endpoints[1].id, "Selected endpoint is saved as the default");
      equal(changes.at(-1), saved.default_endpoint_id);
      equal($("open-ai-settings").getAttribute("title") || $("open-ai-settings").dataset.tooltip, "AI settings", "Entry tooltip never exposes connection status");

      rowAction("Local vLLM", "Test & Save").click();
      await wait(() => !ui.busy, "saved alias row test");
      equal(calls.filter(([name]) => name === "test").at(-1)[1].endpoint_id, saved.endpoints[1].id);
      assert(!$("ai-endpoint-list").textContent.includes("not recorded"), "No misleading unsaved verification warnings");
      rowAction("Local vLLM", "Edit").click();
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8002/v1");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "changed saved editor test");
      equal($("ai-editor-status").textContent, "Connected · Saved");
      equal(calls.filter(([name]) => name === "test").at(-1)[1].endpoint.base_url, "http://127.0.0.1:8002/v1");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8003/v1");
      equal($("ai-editor-status").textContent, "", "Editing clears stale candidate success");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "save edited endpoint immediately");
      $("ai-endpoint-cancel").click();
      rowAction("Local vLLM", "Test & Save").click();
      await wait(() => !ui.busy, "changed saved row test");
      equal(calls.filter(([name]) => name === "test").at(-1)[1].endpoint.base_url, "http://127.0.0.1:8003/v1");
      equal(state.endpoints[1].base_url, "http://127.0.0.1:8003/v1");

      rowAction("Local vLLM", "Edit").click();
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8000/v1");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "saved candidate with different row draft");
      equal($("ai-editor-status").textContent, "Connected · Saved");
      equal(state.endpoints[1].base_url, "http://127.0.0.1:8000/v1");
      $("ai-endpoint-cancel").click();

      rowAction("Local vLLM", "Edit").click();
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8000/v1");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "save restored endpoint");
      $("ai-endpoint-cancel").click();
      rowAction("Local vLLM", "Test & Save").click();
      await wait(() => !ui.busy, "restored saved row test");

      const editAlias = (name) => [...$("ai-alias-list").querySelectorAll(".ai-alias-row")].find((row) => row.textContent.includes(`@${name}`)).querySelector("button").click();
      editAlias("sonnet");
      setInput($("ai-alias-target"), "draft-alias-model");
      $("ai-alias-save").click();
      await wait(() => !ui.busy, "immediate alias target save");
      editAlias("fictional-model");
      setInput($("ai-alias-target"), "unrelated-draft-model");
      rowAction("Local vLLM", "Test & Save").click();
      await wait(() => !ui.busy, "draft alias test");
      equal(state.model_aliases.sonnet, "draft-alias-model", "Test & Save persists its referenced alias");
      equal(state.model_aliases["fictional-model"], "fictional-model", "Unrelated alias drafts are not submitted");
      equal($("ai-alias-target").value, "unrelated-draft-model", "Unrelated alias editor input stays in the UI");
      $("ai-alias-cancel").click();
      equal(calls.filter(([name]) => name === "save").length, 0, "Endpoint saves never call global Save");

      rowAction("Local vLLM", "Edit").click();
      setInput($("ai-endpoint-model-custom"), "retry-model");
      $("ai-endpoint-model-select").value = "__custom__";
      $("ai-endpoint-model-select").dispatchEvent(new Event("change", { bubbles: true }));
      const beforeFailure = structuredClone(state);
      failure = new Error("Proxy offline");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "failed test keeps editor");
      equal(state, beforeFailure, "Failed test changes no saved configuration");
      equal($("ai-endpoint-model-custom").value, "retry-model", "Failed test preserves custom input");
      failure = new Error("Save failed");
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "failed save keeps editor");
      equal(state, beforeFailure);
      assert(!$("ai-endpoint-editor").hidden, "Save failure keeps the editor open");
      failure = null;
      $("ai-endpoint-test").click();
      await wait(() => !ui.busy, "retry test and save");
      equal(state.model_aliases["retry-model"], "retry-model", "Retry saves the custom model alias");
      $("ai-endpoint-cancel").click();

      rowAction("Local vLLM", "Edit").click();
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:9999/v1");
      $("ai-add-alias").click();
      setInput($("ai-alias-name"), "immediate");
      setInput($("ai-alias-target"), "immediate-model");
      failure = new Error("Alias save failed");
      $("ai-alias-save").click();
      await wait(() => !ui.busy, "failed alias save preserves input");
      assert(!$("ai-alias-editor").hidden, "Failed alias save keeps editor open");
      assert(!state.model_aliases.immediate, "Failed alias save writes nothing");
      equal($("ai-alias-target").value, "immediate-model");
      failure = null;
      $("ai-alias-save").click();
      await wait(() => !ui.busy, "alias retry saves immediately");
      equal(state.model_aliases.immediate, "immediate-model");
      equal($("ai-endpoint-base-url").value, "http://127.0.0.1:9999/v1", "Alias save preserves other editor input");
      equal(state.endpoints[1].base_url, "http://127.0.0.1:8000/v1", "Alias save does not save untested endpoint edits");
      $("ai-endpoint-cancel").click();
      const aliasAction = (name, action) => [...[...$("ai-alias-list").querySelectorAll(".ai-alias-row")].find((row) => row.textContent.includes(`@${name}`)).querySelectorAll("button")].find((button) => button.textContent === action);
      aliasAction("immediate", "Delete").click();
      await wait(() => !ui.busy, "immediate alias deletion");
      assert(!state.model_aliases.immediate, "Alias deletion persists immediately");
      failure = new Error("Delete failed");
      rowAction("CC Switch", "Delete").click();
      await wait(() => !ui.busy, "failed endpoint deletion");
      equal(state.endpoints.length, 2, "Failed deletion preserves saved endpoint");
      failure = null;

      state.endpoints = state.endpoints.filter((item) => item.id !== saved.endpoints[1].id);
      rowAction("Local vLLM", "Test & Save").click();
      await wait(() => !ui.busy, "deleted saved endpoint test");
      assert($("ai-settings-error").textContent.includes("no longer saved"), "A genuinely deleted saved ID remains an error");
      assert($("ai-endpoint-list").textContent.includes("Last test failed"), "Failure replaces stale success without discarding draft");

      request.load = async () => { throw new Error("Settings unavailable"); };
      await ui.refresh();
      equal($("open-ai-settings").getAttribute("aria-label"), "AI settings", "Load failures do not change the entry");
      assert($("ai-settings-error").textContent.includes("Settings unavailable"), "Load failure is shown only in the dialog");
    } finally {
      if (dialog.open) dialog.close();
    }
  });
}
