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
      assert($("task-enrich-prompt-meta").textContent.includes("rev-preview"), "Prompt revision and endpoint are shown");
      assert($("task-enrich-prompt-status").textContent.includes("prompts/task-ai-enrichment.json"), "Tracked config path is shown");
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
    const request = {
      async load() { calls.push(["load"]); return structuredClone(state); },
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
        return { ok: true, tested_at: "2026-12-28T16:00:00+08:00", saved_endpoint: Boolean(payload.endpoint_id), endpoint_id: payload.endpoint_id || null };
      },
    };
    const changes = [];
    const ui = createAiSettings({ request, onChange: (next) => changes.push(next.default_endpoint_id) });
    const dialog = $("ai-settings-dialog"), settingsForm = $("ai-settings-form");
    let editorOpen = false;
    try {
      await ui.open();
      assert(dialog.open, "AI settings dialog opens");
      equal($("open-ai-settings").textContent, "✨");
      equal($("open-ai-settings").getAttribute("aria-label"), "AI settings");
      assert(!settingsForm.querySelector('input[type="password"], input[name*="key"], input[name*="token"]'), "No credential input exists");
      assert($("ai-auth-status").textContent.includes("KANBAN_AI_API_KEY"), "Auth status names only the server environment variable");
      equal(state.endpoints.length, 0, "Opening does not save a profile");
      assert(!$("ai-endpoint-editor").hidden, "Empty configuration opens the endpoint editor");

      setInput($("ai-endpoint-name"), "CC Switch");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:15721/v1");
      $("ai-endpoint-protocol").value = "openai_chat";
      $("ai-endpoint-protocol").dispatchEvent(new Event("change", { bubbles: true }));
      equal($("ai-endpoint-model-select").value, "__custom__", "With no aliases the model control uses custom input");
      setInput($("ai-endpoint-model-custom"), "fictional-model");
      $("ai-endpoint-save").click();
      equal($("ai-endpoint-list").querySelectorAll(".ai-endpoint-row").length, 1, "Endpoint is added to the draft");
      assert($("ai-endpoint-list").textContent.includes("CC Switch"), "Endpoint row appears");
      assert(!calls.some(([name]) => name === "save"), "Saving an endpoint draft does not call the server yet");

      $("ai-add-alias").click();
      setInput($("ai-alias-name"), "sonnet");
      setInput($("ai-alias-target"), "claude-sonnet-4-20250514");
      $("ai-alias-save").click();
      assert($("ai-alias-list").textContent.includes("@sonnet"), "Alias appears in the alias list");
      assert($("ai-alias-list").textContent.includes("claude-sonnet-4-20250514"), "Full model ID is visible in the alias manager");

      $("ai-add-endpoint").click();
      setInput($("ai-endpoint-name"), "Local vLLM");
      setInput($("ai-endpoint-base-url"), "http://127.0.0.1:8000/v1");
      $("ai-endpoint-protocol").value = "openai_chat";
      $("ai-endpoint-protocol").dispatchEvent(new Event("change", { bubbles: true }));
      equal($("ai-endpoint-model-select").value, "@sonnet", "New endpoints default to the first saved alias");
      $("ai-endpoint-save").click();
      const rows = [...$("ai-endpoint-list").querySelectorAll(".ai-endpoint-row")];
      equal(rows.length, 2, "Two endpoints are in the draft");
      const aliasRow = rows.find((row) => row.textContent.includes("Local vLLM"));
      assert(aliasRow.textContent.includes("@sonnet"), "Endpoint row shows the alias");
      assert(!aliasRow.textContent.includes("claude-sonnet-4-20250514"), "Endpoint row never shows the resolved full model ID");

      const secondRadio = aliasRow.querySelector('input[type="radio"]');
      secondRadio.checked = true;
      secondRadio.dispatchEvent(new Event("change", { bubbles: true }));
      assert(aliasRow.classList.contains("ai-default") || $("ai-endpoint-list").querySelectorAll(".ai-default").length === 1, "Default selection is visible");

      const firstRow = [...$("ai-endpoint-list").querySelectorAll(".ai-endpoint-row")].find((row) => row.textContent.includes("CC Switch"));
      const testButton = [...firstRow.querySelectorAll("button")].find((button) => button.textContent === "Test");
      testButton.click();
      await wait(() => calls.some(([name]) => name === "test"), "row connection test");
      assert(calls.find(([name]) => name === "test")[1].endpoint_id, "Row test targets the saved endpoint id");

      settingsForm.requestSubmit();
      await wait(() => calls.some(([name]) => name === "save"), "settings save");
      const saved = calls.find(([name]) => name === "save")[1];
      equal(saved.endpoints.length, 2);
      equal(saved.endpoints[0].name, "CC Switch");
      equal(saved.endpoints[0].model, "fictional-model");
      equal(saved.endpoints[1].model, "@sonnet");
      assert(!JSON.stringify(saved.endpoints).includes("claude-sonnet-4-20250514"), "Saving endpoints never includes the resolved model ID for an alias");
      equal(saved.model_aliases, { sonnet: "claude-sonnet-4-20250514" });
      equal(saved.default_endpoint_id, saved.endpoints[1].id, "Selected endpoint is saved as the default");
      assert($("ai-test-status").textContent.includes("AI settings saved"), "Saved status is shown without requiring verification");
      equal(changes.at(-1), saved.default_endpoint_id);
      equal($("open-ai-settings").getAttribute("title") || $("open-ai-settings").dataset.tooltip, "AI settings", "Entry tooltip never exposes connection status");

      request.load = async () => { throw new Error("Settings unavailable"); };
      await ui.refresh();
      equal($("open-ai-settings").getAttribute("aria-label"), "AI settings", "Load failures do not change the entry");
      assert($("ai-settings-error").textContent.includes("Settings unavailable"), "Load failure is shown only in the dialog");
    } finally {
      if (dialog.open) dialog.close();
    }
  });
}
