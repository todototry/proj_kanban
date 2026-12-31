import { el } from "./ui.mjs";

export const SUGGESTION_TYPES = { draft: "Improve task", split: "Split task", today: "Today planning", follow: "Blocker and risk analysis", agent: "Agent plans", launch_today: "Auto launch ready Today tasks", insights: "Auto generate insights" };
export const AUTOMATIC_ACTIONS = { draft: "Apply task suggestions", split: "Create subtasks", today: "Add to Today", agent: "Launch Agent", launch_today: "Launch ready Today tasks", insights: "Create insight tasks" };

export function createAutomationSettings({ host, projects, settings, save, onVisibility = () => {} }) {
  let draft = null, section = "Automatic triggers", dirty = false, saving = false, error = "";
  const tabs = ["Automatic triggers", "Suggestion types", "Automatic execution"];
  const checkbox = (name, label) => el("label", { class: "checkbox-field automation-card" }, [el("input", { type: "checkbox", name, checked: Boolean(draft[name]) }), label]);
  const options = () => projects().map((p) => el("option", { value: p.id, selected: p.id === draft.insights_project }, [p.name]));
  function capture(form) {
    if (section === "Automatic triggers") {
      for (const key of ["automation_enabled", "startup_enabled", "interval_enabled", "task_change_enabled", "agent_result_enabled"]) draft[key] = form.elements[key].checked;
      draft.scan_interval_minutes = Number(form.elements.scan_interval_minutes.value);
    } else if (section === "Suggestion types") {
      draft.suggestion_types = [...form.querySelectorAll('[name="suggestion_types"]:checked')].map((n) => n.value);
      draft.project_scope = form.elements.project_scope.value;
      draft.insights_interval_minutes = Number(form.elements.insights_interval_minutes.value);
    } else {
      draft.auto_execution = {};
      for (const input of form.querySelectorAll('[name="auto_cell"]:checked')) (draft.auto_execution[input.dataset.project] ||= []).push(input.value);
      draft.auto_create_insight_tasks = form.elements.auto_create_insight_tasks.checked;
      draft.insights_destination = form.elements.insights_destination.value;
      draft.insights_project = form.elements.insights_project.value;
    }
    dirty = JSON.stringify(draft) !== JSON.stringify(settings());
  }
  function close() {
    if (saving || dirty && !window.confirm("Discard unsaved automation settings?")) return false;
    host.hidden = true; onVisibility(false); return true;
  }
  function render() {
    const form = el("form", { class: "automation-settings-form" });
    const body = el("div", { class: "automation-settings-content" });
    if (section === "Automatic triggers") body.append(
      checkbox("automation_enabled", "Enable automation"),
      el("div", { class: "automation-check-grid" }, [checkbox("startup_enabled", "Generate on app startup"), checkbox("interval_enabled", "Generate at time intervals"), checkbox("task_change_enabled", "Generate after task changes"), checkbox("agent_result_enabled", "Add Agent results to Inbox")]),
      el("label", {}, ["Time interval (minutes)", el("input", { name: "scan_interval_minutes", type: "number", min: 1, max: 1440, step: 1, value: draft.scan_interval_minutes ?? 15, required: true })]),
      el("p", { class: "field-hint" }, ["Automatic triggers append directly, even with pending content: no warnings, overwriting or content deduplication. Automation runs only while the service is running; the first interval waits a full interval. No restart resumption."]),
      el("p", { class: "field-hint" }, ["Task changes and Agent results trigger only the directly related task, not a project-wide or global scan. A subtask may use its parent and same-parent siblings as context, never unrelated tasks. Project scope filters eligible events; it does not widen their targets."]));
    if (section === "Suggestion types") body.append(
      el("label", {}, ["Project scope", el("select", { name: "project_scope" }, [el("option", { value: "all", selected: draft.project_scope === "all" }, ["All projects"]), ...projects().map((p) => el("option", { value: p.id, selected: draft.project_scope === p.id }, [p.name]))])]),
      el("div", { class: "automation-check-grid" }, Object.entries(SUGGESTION_TYPES).map(([id, label]) => el("label", { class: "checkbox-field automation-card" }, [el("input", { type: "checkbox", name: "suggestion_types", value: id, checked: draft.suggestion_types?.includes(id) }), label]))),
      el("label", {}, ["Insights interval (minutes)", el("input", { name: "insights_interval_minutes", type: "number", min: 1, max: 43200, step: 1, value: draft.insights_interval_minutes ?? 1440, required: true })]),
      el("p", { class: "field-hint" }, ["Insights generation runs at most once per interval (default 1440 minutes = once a day). Other suggestion types continue on their normal triggers."]),
      el("p", { class: "field-hint" }, ["Each trigger generates new suggestions without comparing older content. At most 10 open messages are shown at once; lower-priority items are hidden. Today planning is prepared once for all projects, not once per project. Blocker analysis prepares next-step field suggestions, not recurring reminders. Manual refresh only prepares suggestions."]));
    if (section === "Automatic execution") body.append(el("h3", {}, ["Project × action permissions"]),
      el("div", { class: "inbox-table-wrap" }, [el("table", { class: "inbox-run-table automation-matrix" }, [
        el("caption", {}, ["Checked: allow this action for this project. Unchecked: require manual review."]),
        el("thead", {}, [el("tr", {}, [el("th", { scope: "col" }, ["Project"]), ...Object.values(AUTOMATIC_ACTIONS).map((label) => el("th", { scope: "col" }, [label]))])]),
        el("tbody", {}, projects().map((p) => el("tr", {}, [el("th", { scope: "row" }, [p.name]), ...Object.entries(AUTOMATIC_ACTIONS).map(([id, label]) => el("td", {}, [el("input", { name: "auto_cell", type: "checkbox", "data-project": p.id, value: id, checked: draft.auto_execution?.[p.id]?.includes(id), "aria-label": `${p.name} · ${label}` })]))]))),
      ])]),
      el("p", { class: "field-hint" }, ["Each project has independent action permissions, not shared action switches. Only checked cells run automatically on automatic triggers. Unchecked actions require review. Manual refresh only prepares suggestions; there are no field-level permissions."]),
      el("p", { class: "field-hint" }, ["Task stages remain independent. Requirement proposals in existing-task suggestions and Agent result adoption stay manual; insight task creation has its own explicit opt-in below."]),
      el("h3", {}, ["Insight tasks"]), checkbox("auto_create_insight_tasks", "Auto create insight tasks"),
      el("label", {}, ["Insight task destination", el("select", { name: "insights_destination" }, [el("option", { value: "source", selected: draft.insights_destination !== "fixed" }, ["Use the insight's project"]), el("option", { value: "fixed", selected: draft.insights_destination === "fixed" }, ["Collect in a specific project"])])]),
      el("label", {}, ["Collection project", el("select", { name: "insights_project", disabled: draft.insights_destination !== "fixed" }, [el("option", { value: "", selected: !draft.insights_project }, ["Choose a project"]), ...options()])]),
      el("p", { class: "field-hint" }, ["Generation is separate from task creation. Auto creation needs this switch AND the destination project's Create insight tasks permission. Default: use the insight's project, with automatic creation off. A fixed collection project does not inherit the source project's permissions. Each suggestion retains its prepared destination; changing settings affects new suggestions only. An unavailable destination fails without fallback. Created tasks start in Backlog; no automatic Today addition, launch or result adoption."]),
      el("p", { class: "field-hint" }, ["Launch ready Today tasks uses its own matrix column and the existing launch flow: active in Today, In progress, scope and approach available, unchanged inputs and no active or unknown Agent run. All existing launch checks still apply."]));
    const preview = el("div", { class: "automation-draft-preview", "aria-live": "polite" });
    function updatePreview() {
      const permissions = projects().map((p) => `${p.name}: ${(draft.auto_execution?.[p.id] || []).map((id) => AUTOMATIC_ACTIONS[id]).join(", ") || "Manual review"}`).join(" · ");
      preview.replaceChildren(el("strong", {}, ["Current draft"]), el("p", {}, [`${draft.automation_enabled ? "Automation enabled" : "Automation paused"} · ${(draft.suggestion_types || []).map((id) => SUGGESTION_TYPES[id]).join(", ") || "No suggestion types selected"}`]), el("p", {}, [`Automatic execution: ${permissions || "None"}`]));
    }
    updatePreview();
    const discard = el("button", { type: "button", class: "button secondary", disabled: saving }, ["Discard edits"]);
    discard.onclick = () => { draft = structuredClone(settings()); dirty = false; error = ""; render(); };
    const back = el("button", { type: "button", class: "button quiet", disabled: saving }, ["Back to board"]); back.onclick = close;
    form.append(body, preview, el("p", { class: "form-error", role: "alert", hidden: !error }, [error]),
      el("footer", { class: "dialog-actions automation-settings-actions" }, [el("span", { role: "status", class: "field-hint" }, [dirty ? "Unsaved changes" : "Settings saved"]), el("button", { type: "submit", class: "button primary", disabled: saving }, [saving ? "Saving…" : "Save settings"]), discard]));
    form.oninput = form.onchange = (event) => {
      capture(form);
      if (event.target.name === "insights_destination") {
        form.elements.insights_project.disabled = draft.insights_destination !== "fixed";
      }
      form.querySelector('[role="status"]').textContent = dirty ? "Unsaved changes" : "Settings saved";
      updatePreview();
    };
    form.onsubmit = async (event) => {
      event.preventDefault(); if (saving) return; capture(form); saving = true; error = ""; render();
      try {
        const keys = ["automation_enabled", "startup_enabled", "interval_enabled", "task_change_enabled", "agent_result_enabled", "scan_interval_minutes", "insights_interval_minutes", "suggestion_types", "project_scope", "auto_execution", "auto_create_insight_tasks", "insights_destination", "insights_project"];
        await save(Object.fromEntries(keys.map((key) => [key, draft[key]])));
        draft = structuredClone(settings());
        dirty = false;
      } catch (e) { error = e.message || "Settings could not be saved."; }
      finally { saving = false; render(); }
    };
    host.replaceChildren(el("header", { class: "automation-settings-heading" }, [el("div", {}, [el("h2", {}, ["AI automation"]), el("p", { class: "field-hint" }, ["Choose when to generate, what to prepare and which actions each project may run automatically."])]), back]),
      el("div", { class: "automation-settings-layout" }, [el("nav", { "aria-label": "Automation settings sections" }, tabs.map((name) => { const b = el("button", { type: "button", class: `button quiet${section === name ? " is-active" : ""}`, "aria-current": section === name ? "page" : null }, [name]); b.onclick = () => { if (saving) return; capture(form); section = name; render(); }; return b; })), form]));
  }
  return { open() { if (host.hidden) { draft = structuredClone(settings()); dirty = false; error = ""; } host.hidden = false; render(); onVisibility(true); }, close, get isOpen() { return !host.hidden; } };
}
