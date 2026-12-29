import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";

const optional = (value) => String(value ?? "").trim() || null;
const clone = (value) => structuredClone(value);
const makeKey = () => `repo_${crypto.randomUUID().replaceAll("-", "")}`;

/** A UI draft has editable names/aliases, never an editable internal identity. */
export function executionDraft(execution = null) {
  return {
    targets: (execution?.targets || []).map((repo) => ({
      key: repo.key, name: repo.name || repo.path?.split("/").filter(Boolean).at(-1) || "",
      aliases: [...(repo.aliases || [])], path: repo.path || "", environment: "local", base_branch: repo.base_branch || "",
      run_instructions: repo.run_instructions || "", test_instructions: (repo.verification || []).join("\n\n"),
      productive_branches: [...(repo.productive_branches || [])],
    })),
    default_target: execution?.default_target || null,
    agent: execution?.agent || "", model: execution?.model || "", effort: execution?.effort || "",
  };
}

export function executionPayload(draft) {
  const targets = draft.targets.map((repo) => ({
    key: repo.key, name: repo.name.trim(), aliases: repo.aliases.map((value) => value.trim()).filter(Boolean),
    path: repo.path.trim(), environment: "local", base_branch: optional(repo.base_branch), run_instructions: repo.run_instructions.trim(),
    verification: repo.test_instructions.trim() ? [repo.test_instructions.trim()] : [],
    productive_branches: [...repo.productive_branches],
  }));
  return { targets, default_target: draft.default_target || null, agent: optional(draft.agent), model: optional(draft.model), effort: optional(draft.effort) };
}

/** Save failures keep the complete draft and original optimistic snapshot. */
export function createProjectSettingsSession(project) {
  const expected = clone(project.execution ?? null);
  const initial = executionDraft(expected);
  let draft = clone(initial);
  return {
    projectId: project.id,
    get draft() { return clone(draft); },
    get dirty() { return JSON.stringify(draft) !== JSON.stringify(initial); },
    update(next) { draft = clone(next); },
    add(key = makeKey()) {
      if (draft.targets.length >= 30) throw new Error("A project supports up to 30 repositories.");
      draft.targets.push({ key, name: "", aliases: [], path: "", environment: "local", base_branch: "", run_instructions: "", test_instructions: "", productive_branches: [] });
    },
    remove(key) {
      draft.targets = draft.targets.filter((repo) => repo.key !== key);
      if (draft.default_target === key) draft.default_target = null;
    },
    importCandidates(candidates) {
      const knownKeys = new Set(draft.targets.map((repo) => repo.key));
      const knownPaths = new Set(draft.targets.map((repo) => repo.path.replace(/\/+$/, "")));
      const incoming = executionDraft({ targets: candidates }).targets;
      const next = clone(draft);
      for (const repo of incoming) {
        if (knownKeys.has(repo.key) || knownPaths.has(repo.path.replace(/\/+$/, ""))) continue;
        if (next.targets.length >= 30) throw new Error("Import would exceed 30 repositories; your draft was kept.");
        next.targets.push(repo); knownKeys.add(repo.key); knownPaths.add(repo.path.replace(/\/+$/, ""));
      }
      draft = next;
      // Never import a default, Agent choice, or launch authorization from the old file.
    },
    payload() { return { execution: executionPayload(draft), expected_execution: clone(expected) }; },
  };
}

export function createProjectSettings({ store, request = api }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("project-settings-dialog"), form = $("project-settings-form"), list = $("project-repositories");
  let session = null, busy = false, installedAgents = [], agentsLoaded = false, agentsError = "";

  function readDraft() {
    const current = session.draft;
    current.targets = [...list.querySelectorAll("[data-repo-key]")].map((row) => {
      const previous = current.targets.find((repo) => repo.key === row.dataset.repoKey);
      const value = (name) => row.querySelector(`[data-repo-field="${name}"]`).value;
      return { ...previous, name: value("name"), path: value("path"), base_branch: value("base_branch"),
        aliases: value("aliases").split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
        run_instructions: value("run_instructions"), test_instructions: value("test_instructions") };
    });
    current.default_target = form.querySelector('input[name="repo_default"]:checked')?.value || null;
    for (const key of ["agent", "model", "effort"]) current[key] = form.elements.namedItem(key).value;
    return current;
  }
  function capture() { if (session) session.update(readDraft()); }
  function fillAgentSelect(value) {
    const select = form.elements.namedItem("agent");
    if (!select) return;
    const entries = [["", "Orca default"], ...installedAgents.map((agent) => [
      agent.id, agent.name && agent.name !== agent.id ? `${agent.name} (${agent.id})` : agent.id,
    ])];
    if (value && !entries.some(([id]) => id === value)) entries.push([value, `${value} (saved; not currently installed)`]);
    select.replaceChildren(...entries.map(([id, label]) => el("option", { value: id }, [label])));
    select.value = value || "";
    const hint = $("project-agent-hint");
    if (hint) {
      hint.textContent = agentsError
        ? `Could not load installed agents: ${agentsError}. Saved value is kept.`
        : agentsLoaded
          ? (installedAgents.length ? "Installed on this Orca host." : "No installed agents reported by Orca; Orca default is used.")
          : "Loading installed agents…";
    }
  }
  async function loadAgents() {
    agentsError = ""; installedAgents = []; agentsLoaded = false;
    if (session) fillAgentSelect(session.draft.agent);
    try {
      const result = await request("/api/orca/agents");
      installedAgents = Array.isArray(result.agents) ? result.agents : [];
      agentsError = result.error || "";
    } catch (error) {
      installedAgents = []; agentsError = error.message;
    }
    agentsLoaded = true;
    if (session) fillAgentSelect(session.draft.agent);
  }
  function setBusy(value) {
    busy = value; form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, textarea, select")) control.disabled = value;
    if (!value && session) $("project-repo-add").disabled = session.draft.targets.length >= 30;
  }
  function field(label, name, value, attrs = {}, hint = "") {
    return el("label", {}, [label, el(attrs.rows ? "textarea" : "input", { "data-repo-field": name, ...attrs, value: attrs.rows ? null : value }, attrs.rows ? [value] : []), hint ? el("span", { class: "field-hint" }, [hint]) : null]);
  }
  function render() {
    const draft = session.draft;
    $("project-no-default").checked = !draft.default_target;
    list.replaceChildren(...draft.targets.map((repo, index) => {
      const remove = el("button", { class: "button quiet danger-link", type: "button", "aria-label": `Remove repository ${repo.name || index + 1}` }, ["Remove binding"]);
      remove.addEventListener("click", () => { if (!busy) { capture(); session.remove(repo.key); render(); } });
      return el("fieldset", { class: "project-repo-card", "data-repo-key": repo.key }, [
        el("legend", {}, [repo.name || `Repository ${index + 1}`]),
        el("div", { class: "project-repo-heading" }, [el("label", { class: "checkbox-field" }, [el("input", { type: "radio", name: "repo_default", value: repo.key, checked: draft.default_target === repo.key }), "Default repository"]), el("span", { class: "field-hint" }, ["Local"]), remove]),
        el("div", { class: "project-settings-grid" }, [
          field("Repository name *", "name", repo.name, { required: true, maxlength: 80 }),
          field("Short names / aliases", "aliases", repo.aliases.join(", "), { maxlength: 2000, placeholder: "For example, CPS, CPS-service" }, "Used to recognize repository mentions in tasks. Ambiguous mentions still need clarification."),
        ]),
        field("Local repository path *", "path", repo.path, { required: true, maxlength: 2048, placeholder: "/absolute/path/to/repository" }),
        field("Base branch", "base_branch", repo.base_branch, { maxlength: 200, placeholder: "For example, main or origin/main" }, "Starting branch for new branches and worktrees, not their upstream. Leave blank to use the default branch. Must be available locally when preparing work; saving does not fetch."),
        field("Run instructions", "run_instructions", repo.run_instructions, { rows: 3, maxlength: 8000 }, "How to run this repository and which existing runtime files it needs. Do not include credentials."),
        field("Tests / verification", "test_instructions", repo.test_instructions, { rows: 3, maxlength: 8000 }, "Commands, expected outputs and safety constraints for service, benchmark or pipeline work. Added to the Prompt; not run when saving."),
      ]);
    }));
    if (!draft.targets.length) list.append(el("p", { class: "field-hint" }, ["No repositories associated. Saving this explicitly keeps the project unbound, even if older local mappings exist."]));
    for (const key of ["model", "effort"]) form.elements.namedItem(key).value = draft[key];
    fillAgentSelect(draft.agent);
    $("project-repo-add").disabled = draft.targets.length >= 30;
  }
  function requestClose() {
    if (busy || !session) return false;
    capture();
    if (session.dirty) {
      $("project-settings-discard").hidden = false;
      $("project-settings-keep").focus();
      return false;
    }
    dialog.close(); return true;
  }
  function open(projectId) {
    if (busy || dialog.open) return;
    const project = store.project(projectId);
    if (!project) return;
    session = createProjectSettingsSession(project);
    installedAgents = []; agentsLoaded = false; agentsError = "";
    $("project-settings-project").textContent = project.name;
    $("project-settings-status").textContent = "";
    $("project-settings-discard").hidden = true;
    showError("project-settings-error"); render(); openDialog("project-settings-dialog");
    $("project-repo-add").focus();
    loadAgents();
  }
  form.addEventListener("input", capture);
  form.addEventListener("change", capture);
  $("project-repo-add").addEventListener("click", () => { if (!busy) { capture(); session.add(); render(); list.querySelector("[data-repo-key]:last-child input")?.focus(); } });
  $("project-repo-import").addEventListener("click", async () => {
    if (busy || !session) return;
    capture(); showError("project-settings-error"); setBusy(true);
    try {
      const result = await request(`/api/projects/${encodeURIComponent(session.projectId)}/execution/candidates`);
      if (!Array.isArray(result.targets)) throw new Error("Unexpected candidate response. Your draft was kept.");
      const count = session.draft.targets.length;
      session.importCandidates(result.targets); render();
      const added = session.draft.targets.length - count;
      $("project-settings-status").textContent = added ? `${added} candidate(s) added to the draft. Review and save to associate them.` : "No new local candidates. Your draft was kept.";
    } catch (error) { showError("project-settings-error", error.message); }
    finally { setBusy(false); }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !session || !form.reportValidity()) return;
    capture(); const payload = session.payload(), projectId = session.projectId;
    showError("project-settings-error"); setBusy(true);
    try {
      await store.mutate(`/api/projects/${encodeURIComponent(projectId)}/execution`, { method: "PATCH", body: payload });
      dialog.close();
    } catch (error) { showError("project-settings-error", error.message); }
    finally { setBusy(false); }
  });
  for (const button of dialog.querySelectorAll("[data-project-settings-close]")) button.addEventListener("click", requestClose);
  $("project-settings-keep").addEventListener("click", () => { $("project-settings-discard").hidden = true; });
  $("project-settings-discard-confirm").addEventListener("click", () => { if (!busy) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); requestClose(); });
  dialog.addEventListener("close", () => { if (!dialog.open) session = null; });
  window.addEventListener("beforeunload", (event) => { if (dialog.open && session?.dirty) { event.preventDefault(); event.returnValue = ""; } });
  return { open, requestClose, get isOpen() { return dialog.open; }, get dirty() { return Boolean(session?.dirty); }, get busy() { return busy; } };
}
