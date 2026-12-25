// End-to-end checks use tests/browser_server.py's temporary store only.
const assert = (value, message) => { if (!value) throw new Error(message); };
const request = async (path, method = "GET", body) => {
  const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert(response.ok, `${path}: ${await response.clone().text()}`);
  return response.json();
};
const results = [];
async function check(name, run) {
  try { await run(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: error.message, stack: error.stack }); }
}
let frame, projectId, taskId, milestoneId, doc, win, bundle;
const keys = ["proj_kanban_project", "proj_kanban_view", "proj_kanban_plate"];
const previous = keys.map(key => localStorage.getItem(key));
try {
  assert(location.pathname.startsWith("/__tests__/"), "Never run against the personal board");
  await check("Migration UI creates a separate history layer and preserves original events", async () => {
    let state = await request("/api/projects", "POST", { name: "Portable history UI" });
    projectId = state.projects.at(-1).id;
    state = await request("/api/tasks", "POST", { project_id: projectId, title: "Portable task", status: "defining",
      checks: { pain: "Original pain", value: "Useful change", class: "decided", scope: "Original scope", deliverable: "Export", criteria: "Readable", who: "Owner" } });
    taskId = state.projects.find(p => p.id === projectId).tasks.at(-1).id;
    await request(`/api/tasks/${taskId}`, "PATCH", { checks: { scope: "Expanded scope" }, record_log: true, attention_action: "at_risk", attention_note: "Original attention" });
    await request(`/api/tasks/${taskId}/plate`, "POST", { bandwidth: 1 });
    await request(`/api/tasks/${taskId}/plate`, "PATCH", { bandwidth: 2 });
    await request(`/api/tasks/${taskId}/unplate`, "POST", {});
    await request(`/api/projects/${projectId}/plate/close`, "POST", { agree: "Recorded review", open: "Open item", watch: "Watch next" });
    state = await request(`/api/projects/${projectId}/milestones`, "POST", { title: "Portable outcome", criteria: "Readable export", task_ids: [taskId] });
    milestoneId = state.projects.find(p => p.id === projectId).milestones.at(-1).id;
    localStorage.setItem(keys[0], projectId); localStorage.setItem(keys[1], "board"); localStorage.setItem(keys[2], "open");
    frame = document.createElement("iframe"); frame.src = "/"; frame.title = "History UI"; frame.style = "width:1400px;height:1000px";
    await new Promise(resolve => { frame.addEventListener("load", resolve, { once: true }); document.body.append(frame); });
    doc = frame.contentDocument; win = frame.contentWindow;
    // Observe the iframe as well as the report document.
    await waitFrame(() => doc.querySelector(`.card[data-task-id="${taskId}"]`), "board load");
    doc.getElementById("open-settings").click();
    assert(!doc.getElementById("migrate-history-button").hidden, "Explicit cutover button is available");
    doc.getElementById("migrate-history-button").click();
    await waitFrame(() => doc.getElementById("migrate-history-button").hidden && doc.getElementById("backup-result").textContent.includes("History separated"), "migration");
    state = await request("/api/state");
    assert(state.history_ref, "State identifies its matching history revision");
    assert(state.projects.every(p => p.tasks.every(t => !Object.hasOwn(t, "action_log"))), "No embedded task logs");
    assert(state.projects.every(p => !p.plate?.reviews && p.plate?.entries.every(e => e.active && !e.bandwidth_log)), "Today stores only current entries");
    doc.querySelector('[data-dismiss="settings-dialog"]').click();
  });
  await check("Task, field, Attention and agreement entry points query the same events", async () => {
    const card = () => doc.querySelector(`.card[data-task-id="${taskId}"][data-source="board"]`);
    card().querySelector(".card-menu").click();
    [...doc.querySelectorAll('[role="menuitem"]')].find(button => button.textContent.includes("View change history")).click();
    await waitFrame(() => doc.getElementById("history-dialog").open, "global history");
    assert(doc.getElementById("history-content").textContent.includes("Expanded scope"), "Global history retains scope changes");
    doc.querySelector('[data-dismiss="history-dialog"]').click();
    card().click(); await waitFrame(() => doc.getElementById("task-detail").open, "task detail");
    doc.querySelector('[data-check-preview="pain"]').click();
    await waitFrame(() => doc.getElementById("check-editor").textContent.includes("Original pain"), "field history");
    doc.querySelector('.agreement-history-button').click();
    await waitFrame(() => !doc.querySelector(".scope-history").hidden && doc.querySelector(".scope-history").textContent.includes("Expanded scope"), "agreement history");
    doc.querySelector('[aria-label="Attention history"]').click();
    await waitFrame(() => doc.getElementById("history-dialog").open, "attention history");
    assert(doc.getElementById("history-content").textContent.includes("Original attention"), "Attention uses event values");
    doc.querySelector('[data-dismiss="history-dialog"]').click();
    doc.getElementById("detail-done").click(); await waitFrame(() => !doc.getElementById("task-detail").open, "close details");
  });
  await check("Milestone and Today histories remain visible after split", async () => {
    doc.getElementById("open-reviews").click();
    await waitFrame(() => doc.getElementById("history-dialog").open, "Today review");
    const text = doc.getElementById("history-content").textContent;
    assert(text.includes("Recorded review") && text.includes("Bandwidth") && text.includes("Today exit"), "Today reviews, allocation and entry changes use events");
    doc.querySelector('[data-dismiss="history-dialog"]').click();
    doc.getElementById("view-gantt").click();
    doc.querySelector(`[data-milestone-id="${milestoneId}"] [aria-label="History: Portable outcome"]`).click();
    await waitFrame(() => [...doc.querySelectorAll("dialog[open]")].some(d => d.textContent.includes("Milestone history") && d.textContent.includes("Readable export")), "milestone history");
    doc.querySelector("dialog[open]").close();
  });
  await check("Complete export/import UI restores exact event identities after confirmation and backup", async () => {
    bundle = await request("/api/export");
    assert(bundle.schema_version === 1 && bundle.data && bundle.history, "Export includes both readable layers");
    const identities = bundle.history.events.map(e => e.id);
    await request(`/api/tasks/${taskId}`, "PATCH", { title: "Temporary change", record_log: true });
    doc.getElementById("open-settings").click();
    win.confirm = () => true;
    const input = doc.getElementById("import-history-file"), transfer = new win.DataTransfer();
    transfer.items.add(new win.File([JSON.stringify(bundle)], "board-export.json", { type: "application/json" }));
    input.files = transfer.files; input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await waitFrame(() => doc.getElementById("backup-result").textContent.startsWith("Imported"), "complete import");
    const restored = await request("/api/export");
    assert(JSON.stringify(restored.history.events.map(e => e.id)) === JSON.stringify(identities), "Import preserves exact event identities/order");
    assert(restored.data.projects.find(p => p.id === projectId).tasks.find(t => t.id === taskId).title === "Portable task", "Import restores state, not just history");
    const backup = await request("/api/backup", "POST"); assert(backup.paired, "Manual backups contain both layers");
  });
} finally {
  frame?.remove();
  keys.forEach((key, i) => previous[i] == null ? localStorage.removeItem(key) : localStorage.setItem(key, previous[i]));
  const summary = { passed: results.filter(r => r.passed).length, total: results.length, results };
  document.getElementById("history-test-results").textContent = JSON.stringify(summary, null, 2);
  document.title = `${summary.passed}/${summary.total} portable history checks`;
}

function waitFrame(predicate, label) {
  return new Promise((resolve, reject) => {
    if (predicate()) { resolve(); return; }
    const observer = new MutationObserver(() => { if (predicate()) { observer.disconnect(); clearTimeout(timer); resolve(); } });
    observer.observe(doc, { subtree: true, attributes: true, childList: true, characterData: true });
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error(`Timed out: ${label}; ${doc.getElementById("settings-error")?.textContent}`)); }, 15000);
  });
}
