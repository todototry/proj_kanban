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
    const planCalls = [], improveCalls = [];
    let planStep = 0;
    aiTest.planGenerator = async (payload) => {
      planCalls.push(structuredClone(payload));
      planStep += 1;
      if (planStep === 1) {
        return {
          schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
          prompt_version: "subtask-plan-v1", prompt_revision: "test-rev", content_language: "English",
          status: "needs_definition", summary: "Pain and Scope are unclear.",
          gaps: [
            { field: "checks.pain", note: "Describe the slow outcome." },
            { field: "checks.scope", note: "Name what is excluded." },
          ],
          questions: ["Who is blocked by the slow reports?"], subtasks: [], warnings: [],
        };
      }
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "subtask-plan-v1", prompt_revision: "test-rev", content_language: "English",
        status: "ready", summary: "Split into export and validation.",
        gaps: [], questions: [], warnings: [],
        subtasks: [
          { title: "Build exporter", description: "Rows", rationale: "Advances the deliverable.", checks: { deliverable: "CSV file", criteria: "Opens cleanly" } },
          { title: "Validate rows", description: "", rationale: "Proves acceptance.", checks: { criteria: "Matches table" } },
        ],
      };
    };
    aiTest.generator = async (payload) => {
      improveCalls.push(structuredClone(payload));
      return {
        schema_version: 1, request_id: payload.request_id, task_id: payload.task_id,
        prompt_version: "task-enrich-v2", prompt_revision: "test-rev", summary: "Fill definition.",
        questions: ["What is excluded?"], warnings: [],
        changes: [
          { field: "checks.pain", before: "", after: "Reports take too long", reason: "Names the barrier.", kind: "proposal" },
          { field: "checks.scope", before: "", after: "Only CSV export; no PDF", reason: "Names exclusions.", kind: "proposal" },
        ],
      };
    };
    try {
      await openDetail("b");
      form().querySelector(".subtask-plan-button").click();
      await wait(() => planDialog().open && planCalls.length === 1 && planDialog().querySelectorAll('[data-subtask-field]:checked').length === 2, "needs_definition plan");
      assert(planDialog().textContent.includes("Pain and Scope are unclear."), "Plan summary is shown");
      assert($("subtask-plan-gaps").textContent.includes("Describe the slow outcome."), "Definition gaps are shown");
      assert($("subtask-plan-questions").textContent.includes("Questions for you"), "Questions sit in the popup");
      assert($("subtask-plan-subtasks").hidden, "Subtask proposals are hidden until definition is ready");
      equal([...planDialog().querySelectorAll("[data-subtask-field]:checked")].map((node) => node.value), ["checks.pain", "checks.scope"]);
      equal(planCalls[0].context.related, [], "No existing child is listed for this task");

      $("subtask-plan-improve").click();
      await wait(() => improveCalls.length === 1 && planDialog().querySelectorAll("[data-apply-field-row]").length === 2, "definition suggestions");
      equal(improveCalls[0].targets, ["checks.pain", "checks.scope"]);
      equal(improveCalls[0].task.title, "Another task");
      assert($("subtask-plan-suggestions").textContent.includes("Names the barrier."), "Reasons are shown");
      $("subtask-plan-apply").click();
      await wait(() => !$("subtask-plan-apply").hidden && $("subtask-plan-apply").disabled && store.task("b").checks.pain === "Reports take too long", "applied definition suggestions");
      equal(store.task("b").checks.scope, "Only CSV export; no PDF");

      $("subtask-plan-recheck").click();
      await wait(() => planCalls.length === 2 && !$("subtask-plan-subtasks").hidden && planDialog().querySelectorAll('[data-create-subtask]').length === 2, "ready subtask plan");
      equal(planCalls[1].task.checks.pain, "Reports take too long");
      equal(planCalls[1].task.checks.scope, "Only CSV export; no PDF");
      assert($("subtask-plan-create").hidden === false, "Create action appears only after a ready plan");
      equal($("subtask-plan-improve").hidden, true, "Definition completion is hidden in the ready state");

      $("subtask-plan-create").click();
      await wait(() => !planDialog().open, "creation closes the plan dialog");
      const children = store.state.projects[0].tasks.filter((task) => task.parent_id === "b");
      equal(children.map((child) => child.title), ["Build exporter", "Validate rows"]);
      equal(children.map((child) => child.status), ["defining", "defining"]);
      equal(children[0].checks, { deliverable: "CSV file", criteria: "Opens cleanly" });
      await wait(() => [...document.querySelectorAll(".subtask-list .detail-child")].some((node) => node.textContent.includes("Build exporter")), "subtask list refreshes");
      assert(store.state.projects[0].tasks.find((task) => task.id === "b").status === "defining", "Creating subtasks leaves parent status unchanged");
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
        prompt_version: "subtask-plan-v1", prompt_revision: "test-rev", content_language: "English",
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
