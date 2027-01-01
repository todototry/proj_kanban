import { createAiSettings } from "../static/js/ai-settings.mjs";
import { createAiPromptSettings } from "../static/js/ai-prompts.mjs";

const FIELDS = [
  ["title", "Title", 200], ["description", "Description", 4000], ["attention_note", "Attention note", 500],
  ["checks.pain", "Pain", 4000], ["checks.value", "Value", 4000], ["checks.scope", "Scope", 4000],
  ["checks.deliverable", "Deliverable", 4000], ["checks.criteria", "Criteria", 4000], ["checks.who", "Who", 4000],
  ["checks.ship", "Ship", 4000], ["checks.approach", "Approach", 4000], ["checks.find", "Find", 4000],
  ["checks.risk", "Risk", 4000], ["checks.stuck", "Stuck", 4000], ["checks.wait", "Dependency", 4000],
  ["checks.verify", "Verify", 4000], ["checks.fit", "Fit", 4000], ["checks.next", "Next", 4000],
].map(([id, label, limit]) => ({ id, label, limit, question: `Question for ${id}?` }));

const BASE = {
  backlog: ["title", "description", "checks.pain", "checks.value"],
  defining: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who"],
  in_progress: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.ship", "checks.approach", "checks.find", "checks.risk"],
  blocked: ["title", "description", "attention_note", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.stuck", "checks.wait"],
  delivering: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
  archived: ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who", "checks.verify", "checks.fit", "checks.next"],
};
const STAGE_DEFAULTS = Object.fromEntries(Object.entries(BASE).map(([stage, fields]) => [stage, fields.includes("checks.verify") ? fields : [...fields, "checks.verify"]]));
const QUESTION_OVERRIDES = {
  "checks.criteria": "What observable evidence proves acceptance?",
  "checks.scope": "What is in scope, and what is explicitly out?",
  "title": "What is the task in one concise, actionable line?",
};
const contractWithQuestions = () => FIELDS.map((item) => ({ ...item, question: QUESTION_OVERRIDES[item.id] || item.question }));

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
  field_contract: contractWithQuestions(),
  stage_defaults: STAGE_DEFAULTS,
  prompt_version: "task-enrich-v2",
  prompt_config: { path: "prompts/task-ai-enrichment.json", revision: "rev-1", error: null, is_default: true },
  ...overrides,
});

const DEFAULT_PROMPT_2 = {
  schema_version: 2,
  system_prompts: { task: "Default task system prompt", field: "Default field system prompt" },
  global_instructions: "",
  fields: Object.fromEntries(FIELDS.map(({ id }) => [id, {
    question: QUESTION_OVERRIDES[id] || `Question for ${id}?`,
    instructions: `Instructions for ${id}.`,
    template: id === "title" ? null : id === "attention_note" ? { clarify: "Clarify [question]." } : `Template [${id}].`,
  }])),
  status_defaults: structuredClone(STAGE_DEFAULTS),
};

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
  const fieldValue = (task, field) => field === "title" ? String(task.title ?? "")
    : field === "description" ? String(task.description ?? "")
    : field === "attention_note" ? String(task.attention_note ?? "")
    : field.startsWith("checks.") ? String(task.checks?.[field.slice(7)] ?? "") : "";
  const labelOf = (id) => FIELDS.find((item) => item.id === id)?.label || id;
  const changeFor = (payload, field, kind = "wording", after = `Improved ${labelOf(field)}`, reason = `Reason for ${labelOf(field)}`) => ({
    field, before: fieldValue(payload.task, field), after, reason, kind,
  });
  const resetStore = () => {
    store.state = { projects: [structuredClone(initial)] };
    store.state.projects[0].tasks[1].checks = { class: "decided", criteria: "Provide a report", who: "Owner is responsible", scope: "Focused scope", deliverable: "A report" };
  };
  const resetAi = (next = projection()) => {
    aiTest.projection = next;
    aiTest.loadSettings = null;
    aiTest.generator = null;
    aiTest.planGenerator = null;
    aiTest.aliasGenerator = null;
    aiTest.previewPrompt = async (kind, request) => ({
      schema_version: 1, kind, prompt_version: "task-enrich-v2", prompt_revision: "test-rev",
      system_prompt: "SYSTEM PREVIEW PROMPT", user_prompt: "USER PREVIEW PROMPT",
      endpoint: { protocol: "anthropic", base_url: "http://127.0.0.1:15721/v1", model: "fictional-model" },
      content_language: "English", target_fields: request?.field ? [request.field] : (request?.targets || []),
      warnings: [], prompt_path: "prompts/task-ai-enrichment.json",
    });
    aiTest.openSettingsCalls = 0;
    aiTest.promptSettingsCalls = 0;
  };
  const open = async (id = "b") => {
    await detail.open(id);
    await wait(() => $("task-detail").open && form().querySelector('[data-ai-field="title"]'), "task detail and AI entry");
  };
  const submitRefine = async (instruction) => {
    await wait(() => refineDialog().open, "refine prompt");
    setInput($("task-enrich-refine-text"), instruction);
    $("task-enrich-refine-form").requestSubmit();
    await wait(() => !refineDialog().open, "refine prompt closes");
  };
  const noPrivacyCopy = () => {
    const text = popup().textContent;
    assert(!text.includes("Sends the current task context"), "Popup has no proxy/destination explanation");
    assert(!text.includes("local proxy may forward"), "Popup has no privacy boilerplate");
  };
  const railRow = (field) => $("task-enrich-rail").querySelector(`[data-field-row="${field}"]`);
  const statusTab = (status) => $("task-enrich-status-tabs").querySelector(`[data-status-tab="${status}"]`);
  const openTaskPopup = async () => {
    form().querySelector(".detail-ai-button").click();
    await wait(() => popup().open, "task popup opens");
  };

  test("Status tabs open the current status, auto-generate defaults, cache per status and offer Generate for ungenerated statuses", async () => {
    resetStore(); resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (calls.length === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Defining can be clearer.",
          changes: [
            changeFor(payload, "checks.criteria", "wording", "Owner confirms the CSV.", "Make acceptance observable."),
            changeFor(payload, "checks.scope", "proposal", "Only CSV export; no PDF.", "Adds an explicit exclusion."),
            changeFor(payload, "title", "evidence", "Prepare a reviewable change", "Names the action."),
          ],
          questions: ["Who accepts the report?"], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Backlog pain is sharper.",
        changes: [changeFor(payload, "checks.pain", "wording", "Reviewers cannot compare options.", "Names the barrier.")],
        questions: ["Is this worth doing now?"], warnings: [],
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && !$("task-enrich-screen-review").hidden && $("task-enrich-summary").textContent.includes("Defining"), "initial defining generation");
      equal(calls[0].targets, STAGE_DEFAULTS.defining, "Opening generates the current status defaults");
      equal(calls[0].task.title, "Another task");
      equal($("task-enrich-title").textContent, "Another task");
      const tabs = [...$("task-enrich-status-tabs").querySelectorAll('[role="tab"]')];
      equal(tabs.map((tab) => tab.dataset.statusTab), ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]);
      equal(tabs.map((tab) => tab.querySelector(".ai-count").textContent), ["5", "9", "13", "12", "11", "11"]);
      equal(statusTab("defining").getAttribute("aria-selected"), "true");
      assert(statusTab("defining").querySelector(".ai-star"), "Current task status carries a star");
      assert(tabs[0].querySelector(".ai-count").textContent, "Counts sit on the status tabs");
      equal($("task-enrich-rail").querySelector(".ai-rail-title").textContent, "Fields · Defining (9)");
      equal($("task-enrich-rail").querySelectorAll("[data-field-row]").length, 9, "Rail lists every configured field, not only suggestions");
      assert(railRow("checks.criteria").querySelector('input[type="checkbox"]').checked, "wording is accepted by default");
      assert(railRow("title").querySelector('input[type="checkbox"]').checked, "evidence is accepted by default");
      assert(!railRow("checks.scope").querySelector('input[type="checkbox"]').checked, "proposal is not accepted by default");
      assert(railRow("checks.pain").classList.contains("is-nosuggestion"), "No-suggestion fields are muted");
      equal(railRow("checks.pain").querySelector('input[type="checkbox"]'), null, "No-suggestion fields have no OK checkbox");
      assert($("task-enrich-questions").textContent.includes("Who accepts the report?"), "Questions are available in the status result");
      assert($("task-enrich-questions").open, "Questions for you is expanded by default");
      noPrivacyCopy();

      statusTab("backlog").click();
      await wait(() => statusTab("backlog").getAttribute("aria-selected") === "true", "backlog tab switch");
      equal(calls.length, 1, "Switching status does not auto-generate");
      assert($("task-enrich-summary").textContent.includes("Backlog uses 5 default fields"), "Ungenerated status shows its empty state");
      equal($("task-enrich-apply").textContent, "Generate 5 fields");
      equal(statusTab("backlog").getAttribute("aria-selected"), "true");
      assert(railRow("title").classList.contains("is-nosuggestion"), "Ungenerated fields stay muted");
      assert(!railRow("title").querySelector('input[type="checkbox"]'), "No OK checkbox before generation");
      assert($("task-enrich-field-note").textContent.includes("Not generated for Backlog yet"), "Current field explains the ungenerated status");
      assert($("task-enrich-before").textContent.includes("Another task"), "Current value is still shown for an ungenerated status");
      assert($("task-enrich-field-question").textContent.includes("What is the task in one concise, actionable line?"), "Question is shown before Current/Suggested even before generation");
      assert($("task-enrich-after").disabled, "Ungenerated status Suggested stays disabled");

      $("task-enrich-apply").click();
      await wait(() => calls.length === 2 && $("task-enrich-summary").textContent.includes("Backlog pain is sharper"), "backlog generation");
      equal(calls[1].targets, STAGE_DEFAULTS.backlog, "Generate uses that status default fields");
      assert(railRow("checks.pain").querySelector('input[type="checkbox"]').checked, "Generated backlog pain is accepted by default");

      statusTab("defining").click();
      await wait(() => statusTab("defining").getAttribute("aria-selected") === "true", "back to defining");
      equal(calls.length, 2, "Returning to a cached status does not regenerate");
      assert($("task-enrich-summary").textContent.includes("Defining can be clearer"), "Cached summary returns");
      assert(railRow("checks.criteria").querySelector('input[type="checkbox"]').checked, "Cached accepted state returns");
      assert(!railRow("checks.scope").querySelector('input[type="checkbox"]').checked, "Proposal acceptance stays unchanged");
      assert(railRow("checks.pain").classList.contains("is-nosuggestion"), "Defining no-suggestion state is independent of Backlog");
      statusTab("defining").focus();
      statusTab("defining").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await wait(() => statusTab("in_progress").getAttribute("aria-selected") === "true", "status tab arrow navigation");
      equal(calls.length, 2, "Keyboard status switching also uses the session cache");
      assert(document.activeElement === statusTab("in_progress"), "Arrow navigation focuses the selected status tab");
      statusTab("in_progress").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      await wait(() => statusTab("defining").getAttribute("aria-selected") === "true", "status tab arrow returns");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Opening the whole-task popup auto-selects the task's current status and requests its defaults immediately", async () => {
    resetStore();
    store.state.projects[0].tasks[1].status = "in_progress";
    resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "In progress defaults reviewed.",
        changes: [changeFor(payload, "checks.approach", "wording", "Use a benchmark first.")], questions: [], warnings: [],
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && $("task-enrich-summary").textContent.includes("In progress defaults reviewed"), "current status auto generation");
      equal(calls[0].targets, STAGE_DEFAULTS.in_progress, "Auto-request uses the current status default fields");
      equal(statusTab("in_progress").getAttribute("aria-selected"), "true", "Current status tab is selected on open");
      assert(statusTab("in_progress").querySelector(".ai-star"), "Current status tab carries the star");
      assert(!statusTab("defining").querySelector(".ai-star"), "Only the task's current status is starred");
      equal($("task-enrich-rail").querySelector(".ai-rail-title").textContent, "Fields · In progress (13)");
      assert(railRow("checks.approach").querySelector('input[type="checkbox"]').checked, "Generated suggestion is reviewable immediately");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Subtask requests carry parent and sibling context while parent tasks carry key child context", async () => {
    resetStore(); resetAi();
    store.state.projects[0].tasks = [
      {
        id: "parent", title: "Parent task", status: "defining", description: "Parent description",
        checks: {
          pain: "Parent pain", value: "Parent value", scope: "Parent scope",
          deliverable: "Parent deliverable", criteria: "Parent criteria", who: "Parent owner",
        },
      },
      {
        id: "b", title: "Another task", status: "defining", parent_id: "parent", description: "Subtask description",
        checks: { class: "decided", criteria: "Provide a report", deliverable: "A report" },
      },
      {
        id: "sib", title: "Sibling task", status: "backlog", parent_id: "parent", description: "Sibling description",
        checks: { deliverable: "Sibling output", criteria: "Sibling criteria" },
      },
    ];
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (calls.length === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Subtask reviewed.", changes: [], questions: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        field: "title", before: "Another task", after: "Updated subtask title",
        questions: [], prompt_version: "task-enrich-v2", warnings: [],
      };
    };
    try {
      await open("b");
      await openTaskPopup();
      await wait(() => calls.length === 1 && $("task-enrich-summary").textContent.includes("Subtask reviewed"), "subtask context generation");
      const related = calls[0].context.related;
      equal(related.map((item) => item.relation), ["parent", "sibling"], "Subtask context includes parent then sibling summaries");
      equal(related[0], {
        title: "Parent task", status: "defining", relation: "parent", description: "Parent description",
        checks: {
          pain: "Parent pain", value: "Parent value", scope: "Parent scope",
          deliverable: "Parent deliverable", criteria: "Parent criteria", who: "Parent owner",
        },
      });
      equal(related[1], {
        title: "Sibling task", status: "backlog", relation: "sibling", description: "Sibling description",
        checks: { deliverable: "Sibling output", criteria: "Sibling criteria" },
      });
      $("task-enrich-done").click();
      await wait(() => !popup().open, "close subtask review");

      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => calls.length === 2 && $("task-enrich-after").value === "Updated subtask title", "subtask field request");
      equal(calls[1].field, "title");
      equal(calls[1].context.related, related, "Single-field subtask request reuses the same parent/sibling context");
      $("task-enrich-done").click();
      await wait(() => !popup().open, "close subtask field popup");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }

    resetStore(); resetAi();
    store.state.projects[0].tasks = [
      { id: "a", title: "Parent task", status: "in_progress", description: "", checks: {} },
      {
        id: "b", title: "Child first", status: "defining", parent_id: "a", description: "Child first description",
        checks: { deliverable: "Child first output", criteria: "Child first criteria" },
      },
      {
        id: "c", title: "Child second", status: "backlog", parent_id: "a", description: "Child second description",
        checks: { deliverable: "Child second output" },
      },
    ];
    const parentCalls = [];
    aiTest.generator = async (payload) => {
      parentCalls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Parent reviewed.", changes: [], questions: [], warnings: [],
      };
    };
    try {
      await open("a");
      await openTaskPopup();
      await wait(() => parentCalls.length === 1 && $("task-enrich-summary").textContent.includes("Parent reviewed"), "parent task context generation");
      equal(parentCalls[0].context.related, [
        {
          title: "Child first", status: "defining", relation: "child", description: "Child first description",
          checks: { deliverable: "Child first output", criteria: "Child first criteria" },
        },
        {
          title: "Child second", status: "backlog", relation: "child", description: "Child second description",
          checks: { deliverable: "Child second output" },
        },
      ], "Top-level task requests carry key direct child info");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Field detail puts the field question before Current/Suggested, editing clears OK and per-field Regenerate updates only that field", async () => {
    resetStore(); resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (calls.length === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Criteria and scope need clarity.",
          changes: [
            changeFor(payload, "checks.criteria", "wording", "Owner checks the CSV.", "Make acceptance observable."),
            changeFor(payload, "checks.scope", "proposal", "Focus only on CSV export.", "Adds explicit exclusion."),
          ],
          questions: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Criteria regenerated.",
        changes: [changeFor(payload, "checks.criteria", "evidence", "Owner confirms the CSV and records the decision.", "Shorter and observable.")],
        questions: ["Which CSV columns are required?"], warnings: [],
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && !$("task-enrich-screen-review").hidden, "defining result");
      railRow("checks.criteria").querySelector("[data-field-tab]").click();
      await wait(() => $("task-enrich-field-label").textContent === "Criteria", "criteria detail");
      const question = $("task-enrich-field-question"), diff = $("task-enrich-diff");
      const reason = $("task-enrich-reason"), regenerate = $("task-enrich-regenerate-field");
      equal(question.textContent, "Answers: What observable evidence proves acceptance?");
      assert(question.compareDocumentPosition(diff) & Node.DOCUMENT_POSITION_FOLLOWING, "Field question renders before Current/Suggested");
      assert(diff.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING, "Reason renders after Current/Suggested");
      assert(reason.compareDocumentPosition(regenerate) & Node.DOCUMENT_POSITION_FOLLOWING, "Regenerate this field renders after reason");
      equal($("task-enrich-kind").textContent, "Wording only");
      equal($("task-enrich-before").textContent, "Provide a report");
      equal($("task-enrich-after").value, "Owner checks the CSV.");
      assert(reason.textContent.includes("Make acceptance observable."));
      assert(!regenerate.hidden && regenerate.textContent === "Regenerate this field");
      assert(getComputedStyle(diff).gridTemplateColumns.split(" ").length === 2, "Current and Suggested sit side by side");
      railRow("checks.criteria").querySelector("[data-field-tab]").focus();
      railRow("checks.criteria").querySelector("[data-field-tab]").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await wait(() => $("task-enrich-field-label").textContent === "Who", "field rail arrow navigation");
      railRow("checks.who").querySelector("[data-field-tab]").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      await wait(() => $("task-enrich-field-label").textContent === "Title", "field rail Home navigation");
      railRow("title").querySelector("[data-field-tab]").click();
      railRow("checks.criteria").querySelector("[data-field-tab]").click();
      await wait(() => $("task-enrich-field-label").textContent === "Criteria", "criteria detail restored");

      assert(railRow("checks.criteria").querySelector('input[type="checkbox"]').checked, "Editing starts accepted for wording");
      setInput($("task-enrich-after"), "Owner checks the CSV evidence.");
      await wait(() => !railRow("checks.criteria").querySelector('input[type="checkbox"]').checked, "editing clears OK");
      assert($("task-enrich-apply").textContent === "Apply 0 fields", "Cleared field no longer counts as accepted");
      railRow("checks.criteria").querySelector('input[type="checkbox"]').click();
      await wait(() => $("task-enrich-apply").textContent === "Apply 1 field", "re-checking restores acceptance");

      regenerate.click();
      await wait(() => refineDialog().open && $("task-enrich-refine-title").textContent === "Regenerate Criteria", "field refine dialog");
      assert($("task-enrich-refine-dialog").textContent.includes("only Criteria"));
      await submitRefine("Keep it observable and shorter.");
      await wait(() => calls.length === 2 && $("task-enrich-after").value.includes("Owner confirms the CSV"), "criteria regeneration");
      equal(calls[1].targets, ["checks.criteria"], "Regenerate this field targets only that field");
      equal(calls[1].previous_changes.length, 1);
      equal(calls[1].previous_changes[0].after, "Owner checks the CSV evidence.", "Regeneration starts from the edited suggestion");
      equal(calls[1].refinement, "Keep it observable and shorter.");
      assert(railRow("checks.scope").querySelector('input[type="checkbox"]'), "Other field suggestions remain visible");
      assert(!railRow("checks.scope").querySelector('input[type="checkbox"]').checked, "Other proposal remains unchecked");
      assert(railRow("checks.criteria").querySelector('input[type="checkbox"]').checked, "Regenerated non-proposal is accepted by default");
      equal($("task-enrich-status").textContent, "Regenerated Criteria.");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Apply batches accepted fields across visited statuses, preserves edited values and rejects conflicts", async () => {
    resetStore(); resetAi();
    const calls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (payload.targets.includes("checks.criteria")) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Defining result.",
          changes: [changeFor(payload, "checks.criteria", "wording", "Owner checks the CSV.")], questions: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Backlog result.",
        changes: [changeFor(payload, "checks.pain", "evidence", "Reviewers cannot compare options.")], questions: [], warnings: [],
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && !$("task-enrich-screen-review").hidden, "defining result");
      railRow("checks.criteria").querySelector("[data-field-tab]").click();
      setInput($("task-enrich-after"), "Owner checks the CSV evidence.");
      railRow("checks.criteria").querySelector('input[type="checkbox"]').click();
      await wait(() => railRow("checks.criteria").classList.contains("is-accepted"), "edited criteria re-accepted");

      statusTab("backlog").click();
      $("task-enrich-apply").click();
      await wait(() => calls.length === 2 && $("task-enrich-summary").textContent.includes("Backlog result"), "backlog result");
      await wait(() => $("task-enrich-apply").textContent === "Apply 2 fields", "accepted count across statuses");
      const writesBefore = aiTest.getWrites().length;
      $("task-enrich-apply").click();
      await wait(() => !popup().open, "batch apply closes popup");
      equal(store.task("b").checks.criteria, "Owner checks the CSV evidence.");
      equal(store.task("b").checks.pain, "Reviewers cannot compare options.");
      equal(store.task("b").checks.deliverable, "A report", "Unrelated field stays unchanged");
      equal(store.task("b").status, "defining");
      equal(aiTest.getWrites().length, writesBefore + 1, "Batch apply saves once");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }

    resetStore(); resetAi();
    let conflictWrites = 0;
    aiTest.generator = async (payload) => ({
      schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
      prompt_version: "task-enrich-v2", summary: "Conflict setup.",
      changes: [changeFor(payload, "checks.criteria", "wording", "Owner checks the CSV.")], questions: [], warnings: [],
    });
    try {
      await open();
      await openTaskPopup();
      await wait(() => popup().open && $("task-enrich-apply").textContent === "Apply 1 field", "criteria accepted");
      setInput(checkInput("criteria"), "Changed after generation");
      $("task-enrich-apply").click();
      await wait(() => $("task-enrich-error").textContent.includes("changed after generation"), "conflict rejection");
      assert(popup().open, "Conflict keeps the review open");
      equal(store.task("b").checks.criteria, "Provide a report", "Conflict does not write the task");
      equal(aiTest.getWrites().filter((write) => write.checks?.criteria === "Owner checks the CSV.").length, 0, "No write for conflict");
    } finally { if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Fields screen scopes one status, discards on Back, resets defaults and requires fresh regeneration", async () => {
    resetStore(); resetAi();
    const calls = [];
    let releaseSecond;
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      if (calls.length === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "task-enrich-v2", summary: "Initial defining result.",
          changes: [changeFor(payload, "checks.criteria", "wording", "Owner checks the CSV.")], questions: [], warnings: [],
        };
      }
      await new Promise((resolve) => { releaseSecond = resolve; });
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Regenerated with custom fields.",
        changes: [changeFor(payload, "checks.risk", "wording", "Risk: regression; verify with tests.")], questions: [], warnings: [],
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && $("task-enrich-apply").textContent === "Apply 1 field", "initial result");
      $("task-enrich-fields-button").click();
      await wait(() => !$("task-enrich-screen-fields").hidden, "fields screen");
      equal($("task-enrich-title").textContent, "Another task · Defining fields");
      assert($("task-enrich-status-tabs").hidden, "Status tabs hide on the Fields screen");
      const grid = $("task-enrich-fields-grid");
      equal(grid.querySelectorAll('input[type="checkbox"]').length, FIELDS.length, "All allowlisted fields are editable");
      assert(grid.querySelector('input[value="checks.verify"]').checked, "Defining defaults include Verify");
      assert(grid.querySelector('input[value="checks.risk"]').checked === false, "Risk is not a Defining default");
      grid.querySelector('input[value="checks.risk"]').click();
      await wait(() => $("task-enrich-fields-regenerate").textContent.includes("10 fields"), "pending selection count");
      $("task-enrich-fields-back").click();
      await wait(() => !$("task-enrich-screen-review").hidden, "Back returns to review");
      equal(calls.length, 1, "Back does not regenerate");
      assert(railRow("checks.criteria").querySelector('input[type="checkbox"]'), "Old result stays after Back");
      assert(!railRow("checks.risk"), "Back does not apply scope edits");
      equal($("task-enrich-apply").textContent, "Apply 1 field");

      $("task-enrich-fields-button").click();
      await wait(() => !$("task-enrich-screen-fields").hidden, "fields screen reopened");
      assert(!$("task-enrich-fields-grid").querySelector('input[value="checks.risk"]').checked, "Fields screen starts from session scope");
      $("task-enrich-fields-grid").querySelector('input[value="checks.risk"]').click();
      $("task-enrich-fields-reset").click();
      await wait(() => !$("task-enrich-fields-grid").querySelector('input[value="checks.risk"]').checked, "Reset defaults restores configured defaults");
      assert($("task-enrich-fields-grid").querySelector('input[value="checks.pain"]').checked, "Default fields restored after reset");
      $("task-enrich-fields-grid").querySelector('input[value="checks.pain"]').click();
      $("task-enrich-fields-grid").querySelector('input[value="checks.risk"]').click();
      await wait(() => $("task-enrich-fields-regenerate").textContent === "Regenerate 9 fields", "custom scope count");
      $("task-enrich-fields-regenerate").click();
      await wait(() => calls.length === 2, "regeneration starts");
      assert(!$("task-enrich-screen-review").hidden, "Review is active while regenerating");
      equal($("task-enrich-apply").textContent, "Generate 9 fields", "Old apply count is cleared while regenerating");
      assert($("task-enrich-apply").disabled, "Apply is disabled while regenerating");
      await wait(() => releaseSecond, "pending second generation");
      equal(calls[1].targets.includes("checks.risk"), true, "Regenerate uses the edited scope");
      equal(calls[1].targets.includes("checks.pain"), false, "Removed default field is excluded");
      assert(!railRow("checks.criteria").querySelector('input[type="checkbox"]'), "Old result was invalidated before regeneration");
      releaseSecond();
      await wait(() => $("task-enrich-summary").textContent.includes("Regenerated with custom fields"), "regenerated result");
      assert(railRow("checks.risk").querySelector('input[type="checkbox"]').checked, "New suggestion appears for added field");
      assert(!railRow("checks.criteria").querySelector('input[type="checkbox"]'), "Old criteria suggestion is gone from the rail");

      statusTab("backlog").click();
      $("task-enrich-fields-button").click();
      await wait(() => !$("task-enrich-screen-fields").hidden, "backlog fields screen");
      equal($("task-enrich-fields-grid").querySelectorAll('input[type="checkbox"]:checked').length, 5, "Fields screen edits only the current status defaults");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Single-field popup reuses the field detail with question, Current/Suggested and Regenerate, without tabs", async () => {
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
      setInput(form().elements.title, "Draft title before AI");
      setInput(form().elements.description, "Context notes");
      form().querySelector('[data-ai-field="title"]').click();
      await wait(() => popup().open && calls.length === 1 && $("task-enrich-after").value === "Concise specific title", "title preview");
      const first = calls[0];
      equal(first.field, "title");
      assert(!("target_fields" in first), "Field request has no target field list");
      equal(first.task.title, "Draft title before AI");
      equal(first.task.description, "Context notes");
      equal(first.task.checks.class, "decided");
      equal($("task-enrich-title").textContent, "Improve Title");
      assert($("task-enrich-status-tabs").hidden, "Single-field popup has no status tabs");
      assert($("task-enrich-rail").hidden, "Single-field popup has no field rail");
      assert(!popup().querySelector("input[type=checkbox]"), "Single-field popup has no OK checkboxes");
      equal($("task-enrich-field-label").textContent, "Title");
      assert($("task-enrich-field-question").textContent.includes("What is the task in one concise, actionable line?"));
      assert($("task-enrich-field-question").compareDocumentPosition($("task-enrich-diff")) & Node.DOCUMENT_POSITION_FOLLOWING, "Question renders before the diff");
      equal($("task-enrich-before").textContent, "Draft title before AI");
      equal($("task-enrich-after").value, "Concise specific title");
      assert(getComputedStyle($("task-enrich-diff")).display === "grid");
      assert(getComputedStyle($("task-enrich-diff")).gridTemplateColumns.split(" ").length === 2, "Current and Suggested sit side by side");
      assert($("task-enrich-questions").textContent.includes("Questions for you"));
      assert($("task-enrich-questions").textContent.includes("Who accepts the title?"));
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

  test("Unconfigured entry opens settings, keeps the draft and resumes generation after configuration", async () => {
    resetStore(); resetAi(projection({ configured: false, default_endpoint_id: null, endpoints: [], model_aliases: {} }));
    try {
      await open();
      setInput(form().elements.title, "Unsaved draft title");
      await openTaskPopup();
      await wait(() => $("task-enrich-setup").textContent.includes("not configured"), "unconfigured setup");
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
          prompt_version: "task-enrich-v2", summary: "Resumed.",
          changes: [changeFor(payload, "checks.criteria", "wording", "Resumed criteria.")], questions: [], warnings: [],
        };
      };
      await detail.refreshAi();
      await wait(() => captured && $("task-enrich-summary").textContent.includes("Resumed"), "automatic generation after configuration");
      equal(captured.targets, STAGE_DEFAULTS.defining);
      equal(captured.task.title, "Unsaved draft title");
    } finally { if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Closing during generation aborts the request and a failed apply keeps the draft for retry", async () => {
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
      await openTaskPopup();
      await wait(() => popup().open && $("task-enrich-status").textContent.includes("Generating"), "generating state");
      $("task-enrich-close").click();
      await wait(() => aborted && !popup().open, "cancelled request and closed popup");
      assert($("task-detail").open, "Task detail stays open after cancelling AI");
      equal(form().elements.title.value, "Another task");

      resetAi();
      aiTest.generator = async (payload) => ({
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Criteria result.",
        changes: [changeFor(payload, "checks.criteria", "wording", "Observable acceptance evidence.")], questions: [], warnings: [],
      });
      await openTaskPopup();
      await wait(() => popup().open && $("task-enrich-apply").textContent === "Apply 1 field", "criteria preview");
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

  test("Header menu opens View prompt for current status targets with revision and Prompt settings", async () => {
    resetStore(); resetAi();
    const calls = [];
    const previewCalls = [];
    aiTest.generator = async (payload) => {
      calls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", summary: "Prompt preview setup.",
        changes: [changeFor(payload, "checks.criteria", "wording", "Owner checks the CSV.")], questions: [], warnings: [],
      };
    };
    aiTest.previewPrompt = async (kind, request) => {
      previewCalls.push({ kind, request: structuredClone(request) });
      return {
        schema_version: 1, kind, prompt_version: "task-enrich-v2", prompt_revision: "rev-preview-2",
        system_prompt: "SYSTEM PROMPT WITH QUESTION AND LOCKED CONTRACT", user_prompt: "USER PROMPT WITH TARGETS AND QUESTION",
        endpoint: null, content_language: "English", target_fields: request.targets || [], warnings: [],
        prompt_path: "prompts/task-ai-enrichment.json",
      };
    };
    try {
      await open();
      await openTaskPopup();
      await wait(() => calls.length === 1 && !$("task-enrich-screen-review").hidden, "popup result");
      $("task-enrich-menu-button").click();
      await wait(() => !$("task-enrich-menu").hidden, "menu open");
      [...$("task-enrich-menu").querySelectorAll('[role="menuitem"]')].find((item) => item.dataset.enrichAction === "prompt-settings").click();
      equal(aiTest.promptSettingsCalls, 1, "Prompt settings opens from the header menu");
      $("task-enrich-menu-button").click();
      [...$("task-enrich-menu").querySelectorAll('[role="menuitem"]')].find((item) => item.dataset.enrichAction === "ai-settings").click();
      equal(aiTest.openSettingsCalls, 1, "AI settings opens from the header menu");

      $("task-enrich-menu-button").click();
      [...$("task-enrich-menu").querySelectorAll('[role="menuitem"]')].find((item) => item.dataset.enrichAction === "prompt").click();
      await wait(() => !$("task-enrich-screen-prompt").hidden && previewCalls.length === 1, "View prompt screen");
      equal($("task-enrich-title").textContent, "Another task · View prompt");
      equal(previewCalls[0].kind, "task");
      equal(previewCalls[0].request.targets, STAGE_DEFAULTS.defining, "View prompt uses current status targets");
      assert($("task-enrich-prompt-system").textContent.includes("SYSTEM PROMPT"));
      assert($("task-enrich-prompt-user").textContent.includes("USER PROMPT"));
      assert($("task-enrich-prompt-revision").textContent.includes("rev-preview-2"), "View prompt shows revision");
      assert($("task-enrich-status-tabs").hidden, "Secondary screen hides status tabs");
      $("task-enrich-prompt-settings").click();
      equal(aiTest.promptSettingsCalls, 2, "Prompt settings also opens from View prompt");
      $("task-enrich-prompt-back").click();
      await wait(() => !$("task-enrich-screen-review").hidden, "Back returns to review");
      // Esc on a secondary screen returns to review before closing the dialog.
      $("task-enrich-fields-button").click();
      await wait(() => !$("task-enrich-screen-fields").hidden, "fields screen");
      popup().dispatchEvent(new Event("cancel", { cancelable: true }));
      await wait(() => !$("task-enrich-screen-review").hidden && popup().open, "Esc returns to review");
      popup().dispatchEvent(new Event("cancel", { cancelable: true }));
      await wait(() => !popup().open, "second Esc closes");
    } finally { if (refineDialog().open) refineDialog().close(); if (popup().open) popup().close(); await detail.close(); store.state = { projects: [structuredClone(initial)] }; }
  });

  test("Prompt settings dialog edits system prompts, field guides and status defaults with reset and failure retention", async () => {
    const defaults = structuredClone(DEFAULT_PROMPT_2);
    const state = {
      config: structuredClone(defaults),
      defaults: structuredClone(defaults),
      is_default: true,
      revision: "rev-1",
      path: "prompts/task-ai-enrichment.json",
      error: null,
      field_contract: contractWithQuestions(),
      locked_rules: ["JSON output schema and validation", "No tool use, URL fetching, file access or agent execution"],
    };
    const saves = [];
    let failNext = false;
    const request = {
      async load() { return structuredClone(state); },
      async save(payload) {
        if (failNext) throw new Error("Disk is unavailable");
        saves.push(structuredClone(payload));
        state.config = structuredClone(payload);
        state.is_default = JSON.stringify(payload) === JSON.stringify(state.defaults);
        state.revision = `rev-${saves.length + 1}`;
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
      assert($("ai-prompts-status").textContent.includes("rev-1"));
      assert($("ai-prompts-locked").textContent.includes("JSON output schema"), "Locked rules are shown read-only");
      assert(!$("ai-prompts-locked").querySelector("input, textarea, button"), "Locked rules have no editable controls");
      equal($("ai-prompts-system-task").value, "Default task system prompt");
      equal($("ai-prompts-system-field").value, "Default field system prompt");
      equal($("ai-prompts-panel-system").hidden, false);
      equal($("ai-prompts-panel-fields").hidden, true);

      setInput($("ai-prompts-system-task"), "Custom task system prompt.");
      setInput($("ai-prompts-system-field"), "Custom field system prompt.");
      setInput($("ai-prompts-global"), "Prefer concrete evidence.");
      $("ai-prompts-system-task-reset").click();
      equal($("ai-prompts-system-task").value, "Default task system prompt");
      setInput($("ai-prompts-system-task"), "Custom task system prompt.");

      dialog.querySelector('[data-ai-prompts-tab="fields"]').click();
      await wait(() => $("ai-prompts-panel-fields").hidden === false, "fields panel");
      $("ai-prompts-field").value = "title";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      assert($("ai-prompts-field-template").disabled, "Title has no editable bracket template");
      assert($("ai-prompts-template-hint").textContent.includes("no bracket template"));
      $("ai-prompts-field").value = "attention_note";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      assert($("ai-prompts-field-template").disabled, "Attention note templates stay category-based");
      assert($("ai-prompts-template-hint").textContent.includes("category"));
      $("ai-prompts-field").value = "description";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      setInput($("ai-prompts-field-question"), "Temporary question?");
      $("ai-prompts-field-reset").click();
      equal($("ai-prompts-field-question").value, "Question for description?", "Per-field reset restores default question");
      $("ai-prompts-field").value = "checks.criteria";
      $("ai-prompts-field").dispatchEvent(new Event("change", { bubbles: true }));
      setInput($("ai-prompts-field-question"), "What evidence proves acceptance now?");
      setInput($("ai-prompts-field-instructions"), "Keep criteria observable and tied to the deliverable.");
      setInput($("ai-prompts-field-template"), "Accept when [evidence] meets [standard].");

      dialog.querySelector('[data-ai-prompts-tab="statuses"]').click();
      await wait(() => $("ai-prompts-panel-statuses").hidden === false, "statuses panel");
      const backlogRisk = $("ai-prompts-status-defaults").querySelector('input[data-status="backlog"][data-status-field="checks.risk"]');
      backlogRisk.click();
      await wait(() => $("ai-prompts-status-defaults").querySelector('[data-status-count="backlog"]').textContent.includes("6 fields"), "status default count updates");

      promptForm.requestSubmit();
      await wait(() => saves.length === 1 && !ui.busy, "prompt settings save");
      const saved = saves[0];
      equal(saved.schema_version, 2);
      equal(saved.system_prompts.task, "Custom task system prompt.");
      equal(saved.system_prompts.field, "Custom field system prompt.");
      equal(saved.global_instructions, "Prefer concrete evidence.");
      equal(saved.fields["checks.criteria"].question, "What evidence proves acceptance now?");
      equal(saved.fields["checks.criteria"].instructions, "Keep criteria observable and tied to the deliverable.");
      equal(saved.fields["checks.criteria"].template, "Accept when [evidence] meets [standard].");
      equal(saved.fields.description.question, "Question for description?", "Reset field keeps default in payload");
      equal(saved.fields.title.template, null);
      equal(saved.fields.attention_note.template, { clarify: "Clarify [question]." }, "Attention category templates are preserved");
      equal(Object.keys(saved.fields).length, FIELDS.length);
      assert(saved.status_defaults.backlog.includes("checks.risk"), "Status defaults persist the toggled field");
      assert($("ai-prompts-status").textContent.includes("Saved to") && $("ai-prompts-status").textContent.includes("rev-2"), "Success shows path and revision");
      assert($("ai-prompts-status").textContent.includes("commit"), "Status reminds that Git commit is manual");
      equal(changes, ["rev-2"]);
      assert(!ui.dirty, "Save clears dirty state");

      failNext = true;
      setInput($("ai-prompts-global"), "Keep this text when saving fails.");
      promptForm.requestSubmit();
      await wait(() => $("ai-prompts-error").textContent.includes("Disk is unavailable") && !ui.busy, "save failure error");
      equal($("ai-prompts-global").value, "Keep this text when saving fails.", "Failed save preserves input");
      assert(ui.dirty, "Failed save remains dirty");
      assert($("ai-prompts-status").textContent.includes("Save failed"));
      failNext = false;

      $("ai-prompts-reset").click();
      await wait(() => $("ai-prompts-global").value === "", "Reset defaults restores config");
      equal($("ai-prompts-system-task").value, "Default task system prompt");
      assert($("ai-prompts-status").textContent.includes("Restored the default configuration"));
      promptForm.requestSubmit();
      await wait(() => saves.length === 2 && !ui.busy, "reset save");
      equal(saves[1], defaults, "Reset defaults saves the complete repository default config");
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
