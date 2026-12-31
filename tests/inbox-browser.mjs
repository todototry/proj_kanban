import { createTaskEnrichPopup } from "../static/js/task-enrich.mjs";
import { createSubtaskPlanPopup } from "../static/js/subtask-plan.mjs";
import { createInbox } from "../static/js/inbox.mjs";
import { flashNotificationTargets, taskNotificationTargets } from "../static/js/notification-focus.mjs";
import { createAutomationSettings } from "../static/js/automation-settings.mjs";

export function registerInboxTests(test, assert, equal) {
  const $ = (id) => document.getElementById(id);
  const unavailable = async () => { throw new Error("Preloaded review must not request AI settings or generation"); };
  const context = { status: "defining", title: "Prepared task", description: "", checks: { scope: "Original", verify: "" } };

  test("automation dirty navigation cancellation and failed save retain all six independent cells", async () => {
    const host = document.createElement("section"); host.hidden = true; document.body.append(host);
    const settings = { automation_enabled: false, startup_enabled: false, interval_enabled: false, task_change_enabled: false,
      agent_result_enabled: false, scan_interval_minutes: 15, insights_interval_minutes: 1440, suggestion_types: ["draft"], project_scope: "all",
      auto_execution: {}, auto_create_insight_tasks: false, insights_destination: "source", insights_project: "" };
    const originalConfirm = window.confirm, confirms = [], saves = [];
    window.confirm = (text) => { confirms.push(text); return false; };
    const panel = createAutomationSettings({ host, settings: () => settings, projects: () => [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }],
      save: async (value) => { saves.push(value); throw new Error("Offline settings save"); } });
    try {
      panel.open();
      [...host.querySelectorAll("nav button")].find((b) => b.textContent === "Automatic execution").click();
      for (const cell of host.querySelectorAll('[data-project="p1"][name="auto_cell"]')) {
        cell.checked = true; cell.dispatchEvent(new Event("change", { bubbles: true }));
      }
      equal(host.querySelectorAll('[data-project="p1"]:checked').length, 6);
      equal(host.querySelectorAll('[data-project="p2"]:checked').length, 0);
      assert(!panel.close(), "Dirty navigation can be cancelled");
      assert(!host.hidden, "Cancellation keeps settings open");
      equal(confirms.length, 1);
      host.querySelector("form").requestSubmit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      equal(saves[0].auto_execution.p1, ["draft", "split", "today", "agent", "launch_today", "insights"]);
      assert(host.textContent.includes("Offline settings save"), "Failed save is visible");
      equal(host.querySelectorAll('[data-project="p1"]:checked').length, 6);
      [...host.querySelectorAll("nav button")].find((b) => b.textContent === "Suggestion types").click();
      equal(host.querySelectorAll('[name="suggestion_types"]').length, 7);
      assert(host.textContent.includes("Unsaved changes"), "Switching sections does not save or discard");
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Discard edits").click();
      assert(panel.close(), "Explicit discard restores saved settings");
    } finally { window.confirm = originalConfirm; host.remove(); }
  });

  test("all six execution notifications open exact returned targets without mutation or regeneration", async () => {
    const calls = [];
    const entries = [
      { id: "draft", task_id: "task-draft", action: { type: "view_task" }, focus: { fields: ["title"] } },
      { id: "split", task_id: "parent-exact", action: { type: "view_subtasks" }, focus: { task_ids: ["child-exact"] } },
      { id: "today", project_id: "project-exact", action: { type: "view_today" }, focus: { task_ids: ["today-exact"] } },
      { id: "agent", run_id: "run-exact", action: { type: "view_run" } },
      { id: "launch_today", run_id: "ready-run-exact", action: { type: "view_run" } },
      { id: "insights", task_id: "insight-exact", action: { type: "view_task" } },
    ];
    const projection = { settings: {}, summary: {}, items: entries.map((entry) => ({ ...entry, key: entry.id, kind: "execution_notification", state: "open", title: entry.id })) };
    const inbox = createInbox({ api: { load: async () => structuredClone(projection) },
      onOpenTask: (...args) => calls.push(["task", ...args]), onOpenRun: (...args) => calls.push(["run", ...args]),
      onViewToday: (...args) => calls.push(["today", ...args]), onError: (e) => { throw e; } });
    try {
      await inbox.open();
      for (const row of $("inbox-list").querySelectorAll(".inbox-row-action")) row.click();
      equal(calls.map((call) => call.slice(0, 2)), [["task", "task-draft"], ["task", "parent-exact"], ["today", "project-exact"], ["run", "run-exact"], ["run", "ready-run-exact"], ["task", "insight-exact"]]);
      equal(calls[1][2].notificationFocus.task_ids, ["child-exact"]);
      assert(calls[1][2].notificationFocus.subtasks, "Split opens the subtask locator");
      equal(calls[2][2].task_ids, ["today-exact"]);
    } finally { inbox.close(); }
  });

  test("automation settings workspace preserves independent permissions and does not trigger on save", async () => {
    const host = document.createElement("section"); host.hidden = true; document.body.append(host);
    let settings = { automation_enabled: false, startup_enabled: false, interval_enabled: false, task_change_enabled: false,
      agent_result_enabled: false, scan_interval_minutes: 15, insights_interval_minutes: 1440, suggestion_types: ["draft"], project_scope: "all",
      auto_execution: {}, auto_create_insight_tasks: false, insights_destination: "source", insights_project: "" };
    const saves = [], visibility = [];
    const panel = createAutomationSettings({ host, settings: () => settings, projects: () => [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }],
      save: async (payload) => { saves.push(payload); settings = { ...settings, ...payload }; }, onVisibility: (value) => visibility.push(value) });
    try {
      panel.open();
      equal(host.querySelectorAll('input[type="checkbox"]').length, 5);
      equal([...host.querySelectorAll("nav button")].map((b) => b.textContent), ["Automatic triggers", "Suggestion types", "Automatic execution"]);
      equal(host.querySelectorAll(".automation-check-grid .automation-card").length, 4);
      assert(host.textContent.includes("Current draft"), "Draft summary is present in every section");
      const enable = host.querySelector('[name="automation_enabled"]');
      enable.checked = true; enable.dispatchEvent(new Event("change", { bubbles: true }));
      assert(host.querySelector(".automation-draft-preview").textContent.includes("Automation enabled"), "Draft summary updates before save");
      enable.checked = false; enable.dispatchEvent(new Event("change", { bubbles: true }));
      assert(!host.querySelector('button[aria-label*="Close"]'), "Workspace has no close icon");
      [...host.querySelectorAll("nav button")].find((b) => b.textContent === "Automatic execution").click();
      equal(host.querySelectorAll('[name="auto_cell"]').length, 12);
      assert(host.textContent.includes("Insight tasks"), "Insight task controls retain their section heading");
      const cell = host.querySelector('[data-project="p2"][value="insights"]'); cell.checked = true;
      cell.dispatchEvent(new Event("change", { bubbles: true }));
      host.querySelector("form").requestSubmit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      equal(saves.length, 1);
      equal(saves[0].auto_execution, { p2: ["insights"] });
      equal(saves[0].auto_create_insight_tasks, false);
      equal(saves[0].automation_enabled, false);
      assert(panel.close(), "Saved settings return to board without discard warning");
      equal(visibility, [true, false]);
    } finally { host.remove(); }
  });

  test("Run details opens the right workspace with frozen seven-column facts", async () => {
    const projection = { settings: {}, items: [], runs: [{ id: "run", trigger: "interval", started_at: "2026-12-31T12:00:00Z", record: { project: "Original name", action_type: "Improve task", action_scope: "task-1", changes: "Prepared 2 field suggestions; not modified", automatic: false } }] };
    const inbox = createInbox({ store: { state: { projects: [] } }, api: { load: async () => structuredClone(projection) } });
    try {
      await inbox.open();
      $("inbox-run-details-button").click();
      assert(!$("inbox-records-workspace").hidden, "History uses the right workspace");
      equal($("inbox-records-workspace").querySelectorAll("th").length, 7);
      assert($("inbox-records-workspace").textContent.includes("Original name"), "Saved project name is displayed");
      assert(!$("inbox-run-details").open, "History is not the Agent/detail dialog");
      assert(inbox.closeSettings(), "Run workspace returns to the board");
    } finally { inbox.close(); $("inbox-records-workspace").hidden = true; }
  });

  test("notification locator flashes only actual modified fields and child rows", async () => {
    const root = document.createElement("section");
    root.innerHTML = '<textarea name="title"></textarea><div class="current-check"><textarea data-check="scope"></textarea></div><section class="detail-subtasks"><button data-child-id="child-1">Child One</button><button data-child-id="child-2">Child Two</button></section>';
    document.body.append(root);
    try {
      const fields = taskNotificationTargets(root, { fields: ["checks.scope"] });
      equal(fields.length, 1);
      equal(flashNotificationTargets(fields), 1);
      assert(root.querySelector(".current-check").classList.contains("notification-target"), "Changed field flashes");
      assert(!root.querySelector('[name="title"]').classList.contains("notification-target"), "Unchanged title is not flashed");
      const children = taskNotificationTargets(root, { subtasks: true, task_ids: ["child-1"] });
      equal(flashNotificationTargets(children), 2);
      assert(root.querySelector('[data-child-id="child-1"]').classList.contains("notification-target"), "Created child flashes");
      assert(!root.querySelector('[data-child-id="child-2"]').classList.contains("notification-target"), "Unrelated child does not flash");
      const reduced = [...document.styleSheets].flatMap((sheet) => { try { return [...sheet.cssRules]; } catch { return []; } })
        .some((rule) => rule.conditionText?.includes("prefers-reduced-motion") && [...(rule.cssRules || [])]
          .some((child) => child.selectorText === ".notification-target" && child.style.animationName === "none"));
      assert(reduced, "Reduced motion uses static highlighting");
      await new Promise((resolve) => setTimeout(resolve, 2500));
      equal(root.querySelectorAll(".notification-target").length, 0);
    } finally { root.remove(); }
  });

  test("execution notification opens a view without prepare, confirmation or board mutation", async () => {
    const opened = [];
    const projection = { schema_version: 1, generated_at: "2026-12-31T12:00:00Z", summary: { open: 1 }, activity: [], items: [{
      id: "notice", key: "notification:run1", kind: "execution_notification", state: "open", title: "Task suggestions applied",
      task_id: "t1", action: { type: "view_task", label: "View task", tier: "read_only" }, focus: { fields: ["title"] },
    }] };
    const inbox = createInbox({ api: { load: async () => structuredClone(projection) }, onOpenTask: (...args) => opened.push(args), onError: (error) => { throw error; } });
    try {
      await inbox.open();
      equal($("inbox-list").querySelector(".inbox-row-action").textContent, "View task");
      $("inbox-list").querySelector(".inbox-row-main").click();
      equal(opened[0][0], "t1");
      equal(opened[0][1].notificationFocus.fields, ["title"]);
    } finally { inbox.close(); }
  });

  test("Inbox preloaded draft opens one modal offline and preserves every prepared field", async () => {
    const writes = [], completions = [];
    const popup = createTaskEnrichPopup({
      taskId: "prepared", getContext: () => structuredClone(context), getRelated: () => [],
      applyFields: async (updates, expected) => writes.push({ updates, expected }),
      isActive: () => $("task-enrich-dialog").open,
      loadSettings: unavailable, generateTask: unavailable,
      onApplied: (result) => completions.push(result),
    });
    try {
      await popup.openTaskResult({ summary: "Ready offline", changes: [
        { field: "checks.scope", before: "Original", after: "Clear scope", kind: "wording" },
        { field: "checks.verify", before: "", after: "Tests passed", kind: "evidence" },
      ], questions: [], warnings: [] });
      equal(document.querySelectorAll("dialog[open]").length, 1);
      assert($("task-enrich-dialog").textContent.includes("Ready offline"), "Stored summary is shown");
      $("task-enrich-apply").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      equal(Object.keys(writes[0].updates), ["checks.scope", "checks.verify"]);
      equal(completions[0].fields, ["checks.scope", "checks.verify"]);
    } finally { popup.dispose(); }
  });

  test("Inbox preloaded split opens one modal offline and creates only reviewed children", async () => {
    const writes = [];
    const popup = createSubtaskPlanPopup({
      taskId: "prepared", getContext: () => structuredClone(context), getRelated: () => [],
      applyFields: unavailable, createSubtasks: async (rows) => writes.push(rows),
      isActive: () => $("subtask-plan-dialog").open,
      loadSettings: unavailable, generatePlan: unavailable,
    });
    try {
      await popup.openWithResult({ request_id: "prepared-split", task_id: "prepared", status: "ready",
        summary: "Ready offline", gaps: [], questions: [], warnings: [],
        subtasks: [{ title: "First part", description: "Reviewed work", checks: { scope: "Small" } }],
      });
      equal(document.querySelectorAll("dialog[open]").length, 1);
      assert(!$("subtask-plan-create").hidden, "Create works without an AI profile");
      $("subtask-plan-create").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      equal(writes[0][0].title, "First part");
    } finally { popup.dispose(); }
  });

  test("Inbox Later and Ignore menus restore to Open and return focus on Escape", async () => {
    const item = { id: "deferred", key: "task:deferred", kind: "task", task_id: "deferred", title: "Deferred reminder", state: "ignored", action: { type: "open_task" } };
    const projection = { schema_version: 1, generated_at: "2026-12-31T12:00:00Z", items: [item], summary: { ignored: 1, open: 0 }, activity: [] };
    const api = {
      load: async () => structuredClone(projection),
      restore: async (id) => {
        equal(id, "deferred"); item.state = "open";
        projection.summary = { open: 1, ignored: 0 };
        return structuredClone(projection);
      },
    };
    const inbox = createInbox({ api, onError: (error) => { throw error; } });
    await inbox.open();
    $("inbox-tabs").querySelector('[data-inbox-tab="ignored"]').click();
    $("inbox-list").querySelector(".inbox-row-more").click();
    equal(document.activeElement.textContent, "Restore to Open");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    equal(document.activeElement.className, "inbox-row-more");
    $("inbox-list").querySelector(".inbox-row-more").click();
    document.activeElement.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    equal(inbox.projection.summary.open, 1);
    assert(!$("inbox-tabs").querySelector('[data-inbox-tab="ignored"]'), "Empty Ignore tab is removed");
    inbox.close();
  });

  test("Inbox Refresh appends suggestions before opening a prefilled dialog", async () => {
    const item = { id: "prepared", key: "task:prepared", kind: "task", task_id: "prepared", title: "Prepared task", state: "open", action: { type: "draft" } };
    const projection = { schema_version: 1, generated_at: "2026-12-31T12:00:00Z", items: [item], settings: { ai_scan_enabled: false }, summary: { open: 1 }, activity: [] };
    const calls = [], opened = [];
    const api = {
      load: async () => structuredClone(projection),
      refresh: async (payload) => {
        calls.push(payload);
        item.result = { draft: { state: "pending", summary: "Generated before click", changes: [
          { field: "checks.scope", before: "Original", after: "AI prepared scope", kind: "wording" }
        ] } };
        return structuredClone(projection);
      },
    };
    const inbox = createInbox({ api, onOpenTask: (...args) => opened.push(args), onError: (error) => { throw error; } });
    await inbox.open();
    assert($("inbox-status").textContent.includes("AI not run"), "Model-free scans are explicit");
    const refreshed = inbox.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    [...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === "Append").click();
    await refreshed;
    await new Promise((resolve) => setTimeout(resolve, 0));
    equal(calls, [{ mode: "append" }]);
    const action = $("inbox-list").querySelector(".inbox-row-action");
    assert(action, "Prepared review action exists");
    action.click();
    equal(opened[0][0], "prepared");
    equal(opened[0][1].inboxDraft.changes[0].after, "AI prepared scope");
    equal(calls.length, 1);
    inbox.close();
  });
}
