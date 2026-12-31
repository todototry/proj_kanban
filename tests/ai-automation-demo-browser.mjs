// Evaluate only on the dedicated demo page, never on the personal board.
(async () => {
  if (!location.pathname.endsWith("/ai-automation-demo.html")) throw new Error("Wrong page");
  const $ = (s) => document.querySelector(s), results = [];
  const data = () => JSON.parse($("#demo-state").textContent);
  const click = (s) => { const n = $(s); if (!n) throw new Error(`Missing ${s}`); n.click(); };
  const until = async (fn) => { const end = Date.now() + 5000; while (!fn()) { if (Date.now() > end) throw new Error("Timed out"); await new Promise((r) => setTimeout(r, 20)); } };
  const assert = (v, text) => { if (!v) throw new Error(text); };
  const close = () => document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  const reset = (name = "normal") => { close(); click(`[data-scenario="${name}"]`); };
  const done = () => until(() => !data().generating);
  const configureActions = (cells = [], insights = false, destination = "source", collection = "p") => {
    click("#demo-settings"); click('[data-section="Automatic execution"]');
    for (const n of [...document.querySelectorAll('[name="auto_cell"]:checked')]) click(`[name="auto_cell"][data-project="${n.dataset.project}"][value="${n.value}"]`);
    if ($('[name="auto_create_insights"]').checked !== insights) click('[name="auto_create_insights"]');
    const select = (name, value) => { const n = $(`[name="${name}"]`); n.value = value; n.dispatchEvent(new Event("change", { bubbles: true })); };
    select("insights_destination", destination); if (destination === "fixed") select("insights_project", collection);
    for (const [project, action] of cells) click(`[name="auto_cell"][data-project="${project}"][value="${action}"]`);
    $("#demo-policy-form").requestSubmit(); click("#demo-board-nav");
  };
  const test = async (name, fn) => { try { await fn(); results.push({ name, passed: true }); } catch (e) { close(); results.push({ name, passed: false, error: e.message }); } };
  await until(() => document.body.dataset.demoReady === "true");
  await test("refresh is in the Inbox header and starts an empty queue", async () => {
    reset(); assert($("#demo-prepare").closest("header") && $("#demo-run-detail").closest("header"), "Not top-right header"); click("#demo-prepare"); await done();
    assert(data().suggestions.length === 9 && !$("#confirm-dialog").open, "Initial refresh failed");
    assert(data().records.every((r) => !r.automated && /not |no task created/.test(r.changes)), "Prepared as actual changes");
  });
  await test("manual pending refresh reuses original confirmation and cancel keeps queue", () => {
    const count = data().suggestions.length; click("#demo-prepare");
    assert($("#confirm-dialog").open && $("#confirm-note").textContent.includes(String(count)), "No pending warning");
    click('[data-refresh="cancel"]'); assert(data().suggestions.length === count, "Cancelled refresh changed queue");
  });
  await test("manual append keeps existing suggestions", async () => {
    const ids = data().suggestions.map((i) => i.id); click("#demo-prepare"); click('[data-refresh="append"]'); await done();
    assert(data().suggestions.length === 18 && ids.every((id) => data().suggestions.some((i) => i.id === id)), "Old suggestions lost");
  });
  await test("automatic triggers append without confirmation or content deduplication", async () => {
    const ids = data().suggestions.map((i) => i.id), first = data().suggestions[0].title;
    click("#demo-clock"); await done(); click("#demo-clock"); await done();
    assert(data().suggestions.length === 36 && !$("#confirm-dialog").open, "Automatic append failed");
    assert(ids.every((id) => data().suggestions.some((i) => i.id === id)), "Automatic trigger overwrote old queue");
    assert(data().suggestions.filter((i) => i.title === first).length === 4, "AI contents deduplicated");
  });
  await test("cached draft uses one original dialog and logs actual selected fields", async () => {
    reset("offline"); const item = data().suggestions.find((i) => i.task_id === "draft"); click(`[data-review="${item.id}"]`);
    await until(() => $("#task-enrich-dialog").open && !$("#task-enrich-apply").disabled);
    assert(document.querySelectorAll("dialog[open]").length === 1, "Stacked dialogs");
    click("#task-enrich-apply"); await until(() => data().records.some((r) => r.changes.includes("Modified 2 fields"))); close();
  });
  await test("replacement preserves handled suggestions", async () => {
    reset("normal"); click("#demo-prepare"); await done();
    // Recreate a handled draft on an online scenario.
    const i = data().suggestions.find((i) => i.task_id === "draft"); click(`[data-review="${i.id}"]`); await until(() => $("#task-enrich-dialog").open && !$("#task-enrich-apply").disabled); click("#task-enrich-apply"); await until(() => !$("#task-enrich-dialog").open);
    const pending = data().suggestions.filter((i) => i.handled === "open").map((i) => i.id);
    click("#demo-prepare"); click('[data-refresh="replace"]'); await done();
    assert(data().suggestions.some((s) => s.id === i.id && s.handled === "done") && pending.every((id) => !data().suggestions.some((s) => s.id === id)), "Replacement incorrect");
  });
  await test("all-failed replacement keeps old queue", async () => {
    reset("offline"); const old = data().suggestions.map((i) => i.id); click("#demo-prepare"); click('[data-refresh="replace"]'); await done();
    assert(old.every((id) => data().suggestions.some((i) => i.id === id)), "Failure discarded old suggestions");
  });
  await test("real Today dialog applies only its selected items", async () => {
    reset("offline"); const i = data().suggestions.find((i) => i.mode === "today"); click(`[data-review="${i.id}"]`); await until(() => $("#today-plan-dialog").open);
    assert(!$("#today-plan-add").disabled && $("#today-plan-subtitle").textContent.includes("4.0h free"), "Bad Today fixture");
    click("#today-plan-add"); await until(() => data().records.some((r) => r.changes.includes("Added 2 tasks to Today"))); close();
  });
  await test("real split dialog creates reviewed children", async () => {
    const i = data().suggestions.find((i) => i.mode === "split"); click(`[data-review="${i.id}"]`); await until(() => $("#subtask-plan-dialog").open && !$("#subtask-plan-create").hidden);
    click("#subtask-plan-create"); await new Promise((r) => setTimeout(r, 30)); if ($("#subtask-plan-dialog").open) click("#subtask-plan-create");
    await until(() => data().records.some((r) => r.changes.includes("Created 3 subtasks"))); close();
  });
  await test("partial failure is an ordinary result; retry stays local", async () => {
    reset("partial"); click("#demo-prepare"); await done(); const i = data().suggestions.find((i) => i.mode === "split");
    assert(i.status === "failed" && data().records.some((r) => r.changes.includes("Generation failed")), "Failure hidden");
    click(`[data-review="${i.id}"]`); assert(data().suggestions.find((s) => s.id === i.id).status === "ready", "Retry failed");
  });
  await test("project-level auto execution leaves unselected projects manual", async () => {
    reset(); click("#demo-settings"); click('[data-section="Automatic execution"]');
    click('[name="auto_cell"][data-project="p"][value="draft"]'); click('[name="auto_cell"][data-project="p"][value="today"]'); $("#demo-policy-form").requestSubmit();
    click("#demo-board-nav"); click("#demo-clock"); await done();
    assert(data().records.some((r) => r.automated && r.project === "Component Service" && r.changes.includes("Modified")), "No auto execution");
    assert(data().records.every((r) => r.project !== "Personal Work" || !r.automated), "Unselected project auto-executed");
    assert(data().suggestions.some((i) => i.project_id === "personal" && i.handled === "open"), "Personal suggestion lost");
  });
  await test("run view has seven columns and target-based action scopes", () => {
    click("#demo-jobs-nav"); const titles = [...document.querySelectorAll(".demo-records th")].map((n) => n.textContent);
    assert(JSON.stringify(titles) === JSON.stringify(["Time", "Trigger", "Project", "Action type", "Action scope", "Changes", "Automatic execution"]), "Wrong columns");
    assert(data().records.some((r) => r.action === "Improve task" && r.action_scope === "draft"), "Task id scope missing");
    assert(data().records.some((r) => r.action === "Today planning" && !r.automated && r.action_scope === "All projects"), "Global planning scope missing");
    assert(data().records.some((r) => r.action === "Today planning" && r.automated && r.action_scope === "Current project"), "Project execution scope missing");
    assert(!$("#demo-screen").textContent.includes("Job") && !$("#demo-screen").textContent.includes("receipt"), "Old advanced UI remains");
  });
  await test("Agent results append every time and reuse original result review", async () => {
    reset("agent"); click("#demo-board-nav"); const count = data().suggestions.length; click("#demo-result"); click("#demo-result");
    assert(data().suggestions.length === count + 2 && !$("#confirm-dialog").open, "Result event did not append");
    const i = data().suggestions.find((i) => i.mode === "result"); click(`[data-review="${i.id}"]`); await until(() => $("#dispatch-run-dialog").open);
    assert($("#dispatch-run-content").textContent.includes("Request deduplication"), "No structured result"); close();
  });
  await test("original Agent launch records a manual action", async () => {
    const i = data().suggestions.find((i) => i.mode === "agent"); click(`[data-review="${i.id}"]`); await until(() => $("#dispatch-dialog").open);
    assert($("#dispatch-form").elements.namedItem("prompt").value.includes("retry"), "No prompt"); $("#dispatch-form").querySelector('[type="submit"]').click();
    await until(() => data().records.some((r) => r.action === "Launch Agent" && !r.automated)); close();
  });
  await test("simple settings retain trigger configuration and remove advanced controls", () => {
    click("#demo-settings"); click('[data-section="Automatic triggers"]');
    assert($('[name="startup"]') && $('[name="interval"]') && $('[name="changes"]') && $('[name="results"]'), "Triggers missing");
    assert(!$('[name="limit"]') && !$('[name="cooldown"]') && !$('[name="retries"]'), "Advanced controls remain");
  });
  await test("task-change and Agent-result events stay task-local", async () => {
    reset(); click("#demo-settings"); click('[data-section="Automatic triggers"]');
    if (!$('[name="changes"]').checked) click('[name="changes"]');
    $("#demo-policy-form").requestSubmit(); click("#demo-board-nav");
    click("#demo-event"); await done();
    assert(data().suggestions.length === 1 && data().suggestions[0].task_id === "draft", "Task event scanned unrelated tasks");
    assert(data().records.every((r) => r.action_scope === "draft"), "Task event widened its record scope");
    click("#demo-result");
    assert(data().suggestions.length === 2 && data().suggestions[1].task_id === "agent" && data().suggestions[1].mode === "result", "Result event scanned unrelated tasks");
    click("#demo-settings"); click('[data-section="Automatic triggers"]');
    assert($("#demo-policy-form").textContent.includes("siblings") && $("#demo-policy-form").textContent.includes("not a project-wide"), "Event scope guidance missing");
  });
  await test("matrix stores different actions for each project without permission leakage", async () => {
    reset(); click("#demo-settings"); click('[data-section="Automatic execution"]');
    for (const n of [...document.querySelectorAll('[name="auto_cell"]:checked')]) {
      const selector = `[name="auto_cell"][data-project="${n.dataset.project}"][value="${n.value}"]`;
      click(selector);
    }
    assert(document.querySelectorAll('.demo-auto-matrix tbody tr').length === 2 && document.querySelectorAll('[name="auto_cell"]').length === 12, "Wrong matrix dimensions");
    click('[name="auto_cell"][data-project="p"][value="today"]');
    click('[name="auto_cell"][data-project="personal"][value="draft"]');
    click('[data-section="Automatic triggers"]'); click('[data-section="Automatic execution"]');
    assert($('[name="auto_cell"][data-project="p"][value="today"]').checked && !$('[name="auto_cell"][data-project="p"][value="draft"]').checked, "Draft permissions lost across sections");
    $("#demo-policy-form").requestSubmit(); click("#demo-board-nav"); click("#demo-clock"); await done();
    assert(data().records.some((r) => r.project === "Personal Work" && r.action === "Improve task" && r.automated), "Personal draft permission ignored");
    assert(data().records.some((r) => r.project === "Component Service" && r.action === "Today planning" && r.automated), "Component Today permission ignored");
    assert(!data().records.some((r) => r.project === "Component Service" && r.action === "Improve task" && r.automated), "Personal draft permission leaked");
    assert(!data().records.some((r) => r.project === "Personal Work" && r.action === "Today planning" && r.automated), "Component Today permission leaked");
    click("#demo-settings"); click('[data-section="Automatic execution"]');
    click('[name="auto_cell"][data-project="p"][value="today"]'); click('[data-discard-config]');
    assert($('[name="auto_cell"][data-project="p"][value="today"]').checked, "Discard failed to restore matrix");
    for (const n of [...document.querySelectorAll('[name="auto_cell"]:checked')]) click(`[name="auto_cell"][data-project="${n.dataset.project}"][value="${n.value}"]`);
    $("#demo-policy-form").requestSubmit(); reset(); click("#demo-clock"); await done();
    assert(data().records.every((r) => !r.automated), "Unchecked matrix retained permissions");
  });
  await test("ready Today launch uses its own permission and refuses duplicate launches", async () => {
    reset(); configureActions([["p", "launch_today"]]); click("#demo-clock"); await done();
    assert(data().records.filter((r) => r.automated && r.action === "Auto launch ready Today tasks").length === 1, "No ready Today launch");
    assert(!data().records.some((r) => r.automated && r.action === "Agent plan"), "Ready Today permission leaked into general launch");
    assert(data().projects.find((p) => p.id === "p").tasks.find((t) => t.id === "agent").status === "in_progress", "Launch changed task stage");
    click("#demo-clock"); await done();
    assert(data().records.filter((r) => r.automated && r.action === "Auto launch ready Today tasks").length === 1, "Duplicate Agent launch");
    assert(data().records.some((r) => r.changes.includes("already active")), "Duplicate launch reason missing");
  });
  await test("insight generation does not imply task creation", async () => {
    reset(); configureActions([["p", "insights"]], false); click("#demo-clock"); await done();
    assert(data().suggestions.filter((i) => i.mode === "insights").length === 2, "Insights missing");
    assert(data().projects.every((p) => !p.tasks.some((t) => t.insight_source_project_id)), "Insight creation switch ignored");
    assert(data().records.some((r) => r.action === "Auto generate insights" && r.changes.includes("no task created")), "Generation misreported as creation");
  });
  await test("insight source routing checks each destination project's permission", async () => {
    reset(); configureActions([["p", "insights"]], true); click("#demo-clock"); await done();
    const component = data().projects.find((p) => p.id === "p"), personal = data().projects.find((p) => p.id === "personal");
    assert(component.tasks.filter((t) => t.insight_source_project_id === "p" && t.status === "backlog").length === 1, "Source project insight task missing");
    assert(!personal.tasks.some((t) => t.insight_source_project_id), "Unauthorized source project got a task");
    assert(data().suggestions.some((i) => i.mode === "insights" && i.project_id === "personal" && i.handled === "open"), "Unauthorized insight not retained");
    assert(data().records.some((r) => r.action === "Create insight task" && r.automated && r.action_scope.startsWith("insight-task-")), "Creation scope missing");
  });
  await test("fixed insight collection never inherits source project permissions", async () => {
    reset(); configureActions([["personal", "insights"]], true, "fixed", "p"); click("#demo-clock"); await done();
    assert(data().projects.every((p) => !p.tasks.some((t) => t.insight_source_project_id)), "Source permission authorized collection writes");
    configureActions([["p", "insights"]], true, "fixed", "p"); click("#demo-clock"); await done();
    assert(data().projects.find((p) => p.id === "p").tasks.filter((t) => t.insight_source_project_id).length === 2, "Insights not collected in fixed project");
    assert(data().projects.find((p) => p.id === "personal").tasks.every((t) => !t.insight_source_project_id), "Collection created tasks in source instead");
  });
  await test("manual insight creation retains its prepared destination and requires confirmation", async () => {
    reset(); configureActions([], false, "fixed", "p"); click("#demo-prepare"); await done();
    const i = data().suggestions.find((i) => i.mode === "insights" && i.project_id === "personal");
    configureActions([], false, "source"); click(`[data-review="${i.id}"]`);
    assert($("#confirm-dialog").open && $("#confirm-note").textContent.includes("Destination: Component Service"), "Prepared destination changed");
    click('[data-insight-cancel]'); assert(data().projects.every((p) => !p.tasks.some((t) => t.insight_source_project_id)), "Cancel wrote a task");
    click(`[data-review="${i.id}"]`); click(`[data-create-insight="${i.id}"]`);
    assert(data().projects.find((p) => p.id === "p").tasks.some((t) => t.insight_source_project_id === "personal" && t.status === "backlog"), "Manual task created in wrong project");
    assert(data().records.some((r) => r.action === "Create insight task" && !r.automated), "Manual creation marked automatic");
  });
  await test("English UI covers pages, fixtures, confirmation and reused dialogs", async () => {
    const english = () => {
      assert(document.documentElement.lang === "en", "Wrong document language");
      assert(!/\p{Script=Han}/u.test(document.body.innerText), `Non-English visible content: ${document.body.innerText.match(/[^\n]*\p{Script=Han}[^\n]*/gu)?.join(" | ")}`);
      for (const n of document.querySelectorAll('[aria-label], [title], [placeholder]')) if (n.getClientRects().length) {
        assert(!/\p{Script=Han}/u.test([n.getAttribute("aria-label"), n.getAttribute("title"), n.getAttribute("placeholder")].join(" ")), "Non-English accessible label");
      }
    };
    reset("agent"); click("#demo-board-nav"); english();
    click("#demo-prepare"); assert($("#confirm-dialog").open, "No confirmation"); english(); click('[data-refresh="cancel"]');
    for (const mode of ["draft", "split", "today", "agent", "launch_today", "insights", "result"]) {
      const i = data().suggestions.find((i) => i.mode === mode); click(`[data-review="${i.id}"]`);
      await until(() => document.querySelector("dialog[open]")); english(); close();
    }
    click("#demo-settings");
    for (const section of ["Automatic triggers", "Suggestion types", "Automatic execution"]) { click(`[data-section="${section}"]`); english(); }
    click("#demo-jobs-nav"); english();
  });
  await test("demo did not request real APIs", () => {
    assert(performance.getEntriesByType("resource").every((r) => !new URL(r.name).pathname.startsWith("/api/")), "Real API request");
  });
  close(); window.demoCheckResults = results;
  return { passed: results.filter((r) => r.passed).length, total: results.length, results };
})()
