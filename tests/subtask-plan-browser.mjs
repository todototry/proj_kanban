export function registerSubtaskPlanTests(test, assert, equal, { detail, store, initial, rules, pause, aiTest }) {
  const $ = (id) => document.getElementById(id);
  const form = () => $("detail-form");
  const planDialog = () => $("subtask-plan-dialog");
  const wait = async (predicate, message = "condition") => {
    const deadline = Date.now() + 3000;
    while (!predicate()) { assert(Date.now() < deadline, `Timed out waiting for ${message}`); await pause(15); }
  };
  const setInput = (node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); };
  const projection = {
    configured: true, default_endpoint_id: "ep_test",
    endpoints: [{ id: "ep_test", name: "CC Switch", protocol: "anthropic", base_url: "http://127.0.0.1:15721/v1", model: "fictional-model", is_default: true }],
    model_aliases: {}, auth_configured: false, auth_env: "KANBAN_AI_API_KEY", config_error: null,
    field_contract: [], stage_defaults: {}, prompt_version: "task-enrich-v2",
  };
  const reset = () => {
    store.state = { projects: [structuredClone(initial)] };
    store.state.projects[0].tasks[1].status = "defining";
    store.state.projects[0].tasks[1].checks = { class: "decided" };
    aiTest.projection = projection;
    aiTest.loadSettings = null;
    aiTest.generator = async () => { throw new Error("Unexpected improve call"); };
    aiTest.planGenerator = async () => { throw new Error("Unexpected plan call"); };
  };
  const openDetail = async (id = "b") => {
    await detail.open(id);
    await wait(() => $("task-detail").open && form().querySelector(".subtask-plan-button"), "subtask plan entry");
  };

  test("Subtask planning completes an unclear definition, then creates reviewed children", async () => {
    reset();
    const planCalls = [];
    let planStep = 0;
    aiTest.planGenerator = async (payload) => {
      planCalls.push(structuredClone(payload));
      planStep += 1;
      if (planStep === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
          status: "needs_definition", summary: "Pain and Scope are unclear.",
          gaps: [
            { field: "checks.pain", note: "Describe the slow outcome.", question: "Who is blocked by the slow reports?", draft: "Reports take too long" },
            { field: "checks.scope", note: "Name what is excluded.", question: "What is out of scope?", draft: "Only CSV export; no PDF" },
          ],
          questions: [], subtasks: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
        status: "ready", summary: "Split into export and validation.",
        gaps: [], questions: [], warnings: [],
        subtasks: [
          { title: "Build exporter", description: "Rows", rationale: "Advances the deliverable.", checks: { deliverable: "CSV file", criteria: "Opens cleanly" } },
          { title: "Validate rows", description: "Signed off CSV", rationale: "Proves acceptance.", checks: { criteria: "Matches table" } },
        ],
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planCalls.length === 1 && planDialog().querySelectorAll("[data-gap-tab]").length === 2, "needs_definition plan");
      equal($("subtask-plan-headline").textContent, "Fill 2 gaps to split");
      equal([...planDialog().querySelectorAll("[data-gap-tab]")].map((node) => node.textContent), ["1 Pain", "2 Scope"]);
      equal(planDialog().querySelector("[data-gap-tab]").getAttribute("aria-selected"), "true");
      assert($("subtask-plan-gap-cards").textContent.includes("Describe the slow outcome."), "Gap notes are shown");
      assert($("subtask-plan-gap-cards").textContent.includes("Who is blocked by the slow reports?"), "Questions are attached to gap cards");
      equal(planDialog().querySelectorAll("[data-gap-field]").length, 1, "Only the active gap page is shown");
      equal(planDialog().querySelector("[data-gap-field]").value, "Reports take too long");
      assert(!$("subtask-plan-questions"), "No separate questions list is rendered");
      assert($("subtask-plan-subtasks").hidden, "Subtask proposals are hidden until definition is ready");
      equal(planDialog().querySelector("[data-gap-card]").dataset.gapCard, "checks.pain");
      equal($("subtask-plan-recheck").disabled, true, "Save waits for at least one accepted answer");
      equal($("subtask-plan-recheck").textContent, "Save accepted & plan again");
      equal($("subtask-plan-accept-all").hidden, false, "Accept all is available for multiple gaps");
      const painRow = planDialog().querySelector('[data-gap-tab-row="0"]');
      assert(painRow.querySelector("[data-gap-accept]"), "OK checkbox sits at the right end of each tab row");
      assert(painRow.lastElementChild.classList.contains("subtask-gap-tab-check"), "Tab check control is the trailing item");
      assert(!planDialog().querySelector("[data-gap-card] [data-gap-accept]"), "The gap card no longer repeats the OK checkbox");
      assert(!planDialog().textContent.includes("AI draft"), "No redundant AI draft hint occupies the card");

      painRow.querySelector("[data-gap-accept]").click();
      assert(!$("subtask-plan-recheck").disabled, "Accepting one gap enables save");
      assert(planDialog().querySelector("[data-gap-tab]").classList.contains("is-accepted"), "Accepted tab shows a check");
      assert(painRow.classList.contains("is-accepted"), "Accepted tab row is highlighted");
      equal($("subtask-plan-recheck").textContent, "Save 1 accepted & plan again");
      planDialog().querySelectorAll("[data-gap-tab]")[1].click();
      await wait(() => planDialog().querySelector("[data-gap-card]")?.dataset.gapCard === "checks.scope", "scope gap page");
      equal(planDialog().querySelector("[data-gap-field]").value, "Only CSV export; no PDF");
      equal(planDialog().querySelectorAll("[data-gap-tab]")[1].getAttribute("aria-selected"), "true");
      planDialog().querySelector('[data-gap-tab-row="1"] [data-gap-accept]').click();
      assert(planDialog().querySelectorAll("[data-gap-tab]")[1].classList.contains("is-accepted"), "Second accepted tab shows a check");
      equal($("subtask-plan-recheck").textContent, "Save all 2 & plan again");

      $("subtask-plan-recheck").click();
      await wait(() => planCalls.length === 2 && planDialog().querySelectorAll("[data-create-subtask]").length === 2, "ready subtask plan");
      equal(store.task("b").checks.pain, "Reports take too long");
      equal(store.task("b").checks.scope, "Only CSV export; no PDF");
      equal(planCalls[1].task.checks.pain, "Reports take too long");
      equal($("subtask-plan-headline").textContent, "Split into export and validation.");
      assert($("subtask-plan-definition").hidden, "Gap screen is hidden after the definition is ready");
      equal($("subtask-plan-create").textContent, "Create 2 subtasks");
      equal($("subtask-plan-create").hidden, false, "Create action appears only after a ready plan");
      const rows = [...planDialog().querySelectorAll("[data-subtask-index]")];
      equal(rows.map((row) => row.querySelector(".subtask-plan-item-title").value), ["Build exporter", "Validate rows"]);
      equal(rows.map((row) => row.querySelector(".subtask-plan-item-outcome").textContent), ["Rows", "Signed off CSV"]);
      assert(rows.every((row) => row.querySelector("details").open === false), "Extra subtask details stay collapsed");
      assert(!rows.some((row) => [...row.children].some((node) => node.classList.contains("field-hint"))), "Rationale is not shown outside the details fold");
      const details = rows[0].querySelector("details");
      details.open = true;
      equal(details.querySelectorAll("textarea").length, 7, "Details expose description and all six key fields");
      const deliverableInput = details.querySelector('[aria-label="Subtask 1 Deliverable"]');
      assert(deliverableInput, "Deliverable is editable inside details");
      setInput(deliverableInput, "Updated CSV deliverable");

      $("subtask-plan-create").click();
      await wait(() => !planDialog().open, "creation closes the plan dialog");
      const children = store.state.projects[0].tasks.filter((task) => task.parent_id === "b");
      equal(children.map((child) => child.title), ["Build exporter", "Validate rows"]);
      equal(children.map((child) => child.status), ["defining", "defining"]);
      equal(children[0].checks, { deliverable: "Updated CSV deliverable", criteria: "Opens cleanly" });
      await wait(() => [...document.querySelectorAll(".subtask-list .detail-child")].some((node) => node.textContent.includes("Build exporter")), "subtask list refreshes");
      assert(store.state.projects[0].tasks.find((task) => task.id === "b").status === "defining", "Creating subtasks leaves parent status unchanged");
    } finally {
      if (planDialog().open) planDialog().close();
      await detail.close();
      store.state = { projects: [structuredClone(initial)] };
    }
  });

  test("Gap answers apply only accepted pages, preserve local edits, and cancel OK on edit", async () => {
    reset();
    store.state.projects[0].tasks[1].checks = { class: "decided", pain: "Existing pain", scope: "Existing scope" };
    const planCalls = [];
    let planStep = 0;
    aiTest.planGenerator = async (payload) => {
      planCalls.push(structuredClone(payload));
      planStep += 1;
      const gaps = planStep === 1
        ? [
          { field: "checks.pain", note: "Pain note.", question: "Pain question?", draft: "" },
          { field: "checks.scope", note: "Scope note.", question: "", draft: "AI scope" },
        ]
        : [
          { field: "checks.pain", note: "Pain again.", question: "", draft: "Server pain" },
          { field: "checks.scope", note: "Scope again.", question: "", draft: "Server scope" },
        ];
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
        status: "needs_definition", summary: "Fill gaps.", gaps, questions: [], subtasks: [], warnings: [],
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planCalls.length === 1 && planDialog().querySelectorAll("[data-gap-tab]").length === 2, "first needs_definition plan");
      equal(planDialog().querySelector("[data-gap-field]").value, "Existing pain", "An empty AI draft falls back to the current value");
      const painCheck = planDialog().querySelector('[data-gap-tab-row="0"] [data-gap-accept]');
      painCheck.click();
      assert(painCheck.checked, "Clicking the tab checkbox visibly checks it");
      assert(planDialog().querySelector("[data-gap-tab]").classList.contains("is-accepted"), "Tab shows OK");
      setInput(planDialog().querySelector("[data-gap-field]"), "Local pain edit");
      assert(!planDialog().querySelector("[data-gap-tab]").classList.contains("is-accepted"), "Editing an OK answer cancels OK");
      assert(!painCheck.checked, "Editing an accepted answer unchecks the tab checkbox");
      equal($("subtask-plan-recheck").disabled, true, "Cancelling OK disables save again");
      painCheck.click();
      planDialog().querySelectorAll("[data-gap-tab]")[1].click();
      await wait(() => planDialog().querySelector("[data-gap-card]")?.dataset.gapCard === "checks.scope", "scope page");
      equal(planDialog().querySelector("[data-gap-field]").value, "AI scope");
      setInput(planDialog().querySelector("[data-gap-field]"), "Local scope edit");
      equal($("subtask-plan-recheck").textContent, "Save 1 accepted & plan again");
      $("subtask-plan-recheck").click();
      await wait(() => planCalls.length === 2, "replanned after saving accepted answer");
      equal(planCalls[1].task.checks.pain, "Local pain edit");
      equal(planCalls[1].task.checks.scope, "Existing scope", "Unaccepted local edit was not saved");
      equal(store.task("b").checks.pain, "Local pain edit");
      equal(store.task("b").checks.scope, "Existing scope");
      await wait(() => planDialog().querySelector("[data-gap-field]")?.value === "Server pain", "applied field uses fresh server draft");
      planDialog().querySelectorAll("[data-gap-tab]")[1].click();
      await wait(() => planDialog().querySelector("[data-gap-card]")?.dataset.gapCard === "checks.scope", "scope page after replan");
      equal(planDialog().querySelector("[data-gap-field]").value, "Local scope edit", "Unaccepted local edit survives replanning");
      equal($("subtask-plan-recheck").disabled, true, "Accepted state resets after replanning");
    } finally {
      if (planDialog().open) planDialog().close();
      await detail.close();
      store.state = { projects: [structuredClone(initial)] };
    }
  });

  test("Single gap keeps its numbered tab and Accept all, and ready no-split stays explicit", async () => {
    reset();
    let planStep = 0;
    aiTest.planGenerator = async (payload) => {
      planStep += 1;
      if (planStep === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
          status: "needs_definition", summary: "Scope unclear.",
          gaps: [{ field: "checks.scope", note: "Name it.", question: "", draft: "Only the summary" }],
          questions: [], subtasks: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
        status: "ready", summary: "Task is already atomic.", gaps: [], questions: [], subtasks: [], warnings: [],
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planStep === 1 && planDialog().querySelectorAll("[data-gap-tab]").length === 1, "single gap plan");
      assert(!$("subtask-plan-gap-tabs").hidden, "A single gap still shows its numbered tab");
      assert(!$("subtask-plan-accept-all").hidden, "Accept all is available for a single gap");
      equal(planDialog().querySelector("[data-gap-tab]").getAttribute("aria-label"), "1 Scope");
      $("subtask-plan-accept-all").click();
      equal($("subtask-plan-recheck").textContent, "Save all 1 & plan again");
      $("subtask-plan-recheck").click();
      await wait(() => planStep === 2 && $("subtask-plan-headline").textContent === "Task is already atomic.", "ready no-split plan");
      assert(!$("subtask-plan-no-split").hidden, "Ready without subtasks explicitly says no split is suggested");
      equal($("subtask-plan-create").hidden, true, "Create stays hidden when there is nothing to create");
    } finally {
      if (planDialog().open) planDialog().close();
      await detail.close();
      store.state = { projects: [structuredClone(initial)] };
    }
  });

  test("Subtask creation is blocked if the task changes after planning", async () => {
    reset();
    const planCalls = [];
    aiTest.planGenerator = async (payload) => {
      planCalls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
        status: "ready", summary: "One step.", gaps: [], questions: [], warnings: [],
        subtasks: [{ title: "Do the work", description: "", rationale: "Covers the scope.", checks: {} }],
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planCalls.length === 1 && !$("subtask-plan-create").hidden, "ready plan");
      setInput(form().elements.title, "Changed after planning");
      $("subtask-plan-create").click();
      await wait(() => !$("subtask-plan-error").hidden && $("subtask-plan-error").textContent.includes("changed after planning"), "stale plan blocked");
      equal(store.state.projects[0].tasks.filter((task) => task.parent_id === "b").length, 0);
      assert(planDialog().open, "Dialog stays open for regeneration");
    } finally {
      if (planDialog().open) planDialog().close();
      await detail.close();
      store.state = { projects: [structuredClone(initial)] };
    }
  });
}

export function registerSubtaskPlanScrollTests(test, assert, equal, { detail, store, initial, pause, aiTest }) {
  const $ = (id) => document.getElementById(id);
  const form = () => $("detail-form");
  const planDialog = () => $("subtask-plan-dialog");
  const wait = async (predicate, message = "condition") => {
    const deadline = Date.now() + 3000;
    while (!predicate()) { assert(Date.now() < deadline, `Timed out waiting for ${message}`); await pause(15); }
  };
  const openDetail = async (id = "b") => {
    await detail.open(id);
    await wait(() => $("task-detail").open && form().querySelector(".subtask-plan-button"), "subtask plan entry");
  };
  test("Long gap cards and subtask lists stay inside the budget and wrap without horizontal overflow", async () => {
    store.state = { projects: [structuredClone(initial)] };
    store.state.projects[0].tasks[1].status = "defining";
    store.state.projects[0].tasks[1].checks = { class: "decided" };
    const unbroken = "x".repeat(220);
    const prose = "A long explanation that must wrap inside the dialog instead of widening the scroll area. ".repeat(3).trim();
    const gaps = ["title", "description", "checks.pain", "checks.value", "checks.scope", "checks.deliverable", "checks.criteria", "checks.who"]
      .map((field, index) => ({ field, note: `Gap ${index} ${unbroken} ${prose}`, question: `Question ${index} ${unbroken}`, draft: `Draft ${index} ${unbroken} ${prose}` }));
    let planCalls = 0, releaseSecondPlan;
    aiTest.projection = { configured: true, default_endpoint_id: "ep_test", endpoints: [], model_aliases: {}, auth_configured: false, config_error: null, field_contract: [], stage_defaults: {}, prompt_version: "task-enrich-v2" };
    aiTest.loadSettings = null;
    aiTest.generator = async () => { throw new Error("Unexpected improve call"); };
    aiTest.planGenerator = async (payload) => {
      planCalls += 1;
      if (planCalls === 2) await new Promise((resolve) => { releaseSecondPlan = resolve; });
      if (planCalls === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
          status: "needs_definition", summary: `Summary ${unbroken} ${prose}`,
          gaps, questions: ["Q1", "Q2", "Q3", "Q4"], subtasks: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v2", prompt_revision: "test-rev", content_language: "English",
        status: "ready", summary: "Split into small steps.", gaps: [], questions: [], warnings: [],
        subtasks: Array.from({ length: 9 }, (_, index) => ({
          title: `Step ${index + 1} ${unbroken}`, description: `Outcome ${index + 1} ${unbroken}`,
          rationale: `Reason ${index + 1} ${prose}`, checks: {},
        })),
      };
    };
    const geometry = () => {
      const dialog = planDialog(), body = dialog.querySelector(".dialog-body");
      return {
        dialogScroll: dialog.scrollHeight - dialog.clientHeight,
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        bodyOverflowY: body.scrollHeight - body.clientHeight,
        overflowY: getComputedStyle(dialog).overflowY,
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planCalls === 1 && !$("subtask-plan-definition").hidden, "long needs_definition plan");
      equal(planDialog().querySelectorAll("[data-gap-tab]").length, 8, "All eight definition-field tabs are rendered");
      equal(planDialog().querySelectorAll("[data-gap-card]").length, 1, "Only the active gap page is shown");
      assert($("subtask-plan-headline").textContent.length <= 160, "Headline stays short");
      const initial = geometry();
      assert(initial.bodyOverflowX <= 1, "Unbroken gap and question text wraps instead of widening the body");
      equal(initial.dialogScroll, 0, "The dialog itself never becomes a second vertical scroll container");
      equal(initial.overflowY, "hidden", "The dialog clips overflow while its body owns scrolling");

      planDialog().querySelectorAll("[data-gap-tab]")[7].click();
      await wait(() => planDialog().querySelectorAll("[data-gap-tab]")[7].getAttribute("aria-selected") === "true", "eighth gap tab");
      equal(planDialog().querySelector("[data-gap-field]").maxLength, 4000, "Eighth gap page is interactive");
      equal(planDialog().querySelectorAll("[data-gap-card]").length, 1);
      const tabbed = geometry();
      assert(tabbed.bodyOverflowX <= 1, "Long text on another tab also wraps");

      $("subtask-plan-accept-all").click();
      await wait(() => planDialog().querySelectorAll("[data-gap-tab].is-accepted").length === 8, "accept all gaps");
      assert($("subtask-plan-recheck").disabled === false, "Accept all enables save");
      $("subtask-plan-recheck").click();
      await wait(() => planCalls === 2 && typeof releaseSecondPlan === "function", "second plan in flight");
      equal(planDialog().querySelectorAll("[data-gap-card]").length, 1, "Current gap page stays visible while checking");
      equal(planDialog().querySelectorAll("[data-gap-tab].is-accepted").length, 8, "Accepted tabs stay marked while checking");
      assert($("subtask-plan-recheck").disabled, "Gap action is disabled while checking");
      releaseSecondPlan();
      await wait(() => !$("subtask-plan-create").hidden, "second plan finished");
      equal(planDialog().querySelectorAll("[data-subtask-index]").length, 6, "At most six subtask rows are rendered");
      equal($("subtask-plan-headline").textContent, "Split into small steps.");
      const ready = geometry();
      assert(ready.bodyOverflowX <= 1, "Long subtask text wraps instead of widening the body");
      equal(ready.dialogScroll, 0, "Ready screen keeps the dialog as a single clipped container");
      equal(ready.overflowY, "hidden");
    } finally {
      if (planDialog().open) planDialog().close();
      await detail.close();
      store.state = { projects: [structuredClone(initial)] };
    }
  });
}
