import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";

const $ = (id) => document.getElementById(id);
const STATUS_LABELS = {
  backlog: "Backlog",
  defining: "Defining",
  in_progress: "In progress",
  blocked: "Blocked",
  delivering: "Delivering",
  archived: "Archived",
};
const PHASE_ORDER = ["investigate", "enrich", "implement"];

const clone = (value) => structuredClone(value);

/** Editable draft excludes tracked file paths; prompts are edited as markdown text. */
export function workflowDraft(projection) {
  return {
    policy: String(projection?.policy ?? ""),
    status_defaults: Object.fromEntries(
      (projection?.statuses || Object.keys(STATUS_LABELS)).map((status) => [
        status,
        projection?.status_defaults?.[status] ?? null,
      ]),
    ),
    phases: Object.fromEntries(
      (projection?.phases ? Object.keys(projection.phases) : PHASE_ORDER).map((phase) => [
        phase,
        {
          label: String(projection?.phases?.[phase]?.label ?? phase),
          purpose: String(projection?.phases?.[phase]?.purpose ?? ""),
          prompt: String(projection?.phases?.[phase]?.prompt ?? ""),
        },
      ]),
    ),
  };
}

export function workflowPayload(draft) {
  return {
    policy: draft.policy,
    status_defaults: { ...draft.status_defaults },
    phases: Object.fromEntries(Object.entries(draft.phases).map(([phase, item]) => [
      phase,
      { label: item.label, purpose: item.purpose, prompt: item.prompt },
    ])),
  };
}

/** Session keeps the original projection for dirty detection and failed-save retry. */
export function createAgentWorkflowSession(projection) {
  const initial = workflowDraft(projection);
  let draft = clone(initial);
  return {
    get draft() { return clone(draft); },
    get dirty() { return JSON.stringify(draft) !== JSON.stringify(initial); },
    update(next) { draft = clone(next); },
    payload() { return workflowPayload(draft); },
  };
}

export function createAgentWorkflowSettings({ request = api, onChange = () => {} } = {}) {
  const dialog = $("agent-workflow-dialog"), form = $("agent-workflow-form");
  let projection = null, session = null, busy = false;

  function setBusy(value) {
    busy = value;
    form.dataset.busy = String(value);
    for (const control of dialog.querySelectorAll("button, input, select, textarea")) control.disabled = value;
  }

  function capture() {
    if (!session) return;
    const next = session.draft;
    next.policy = $("agent-workflow-policy").value;
    for (const row of $("agent-workflow-statuses").querySelectorAll("[data-status]")) {
      const select = row.querySelector("select");
      next.status_defaults[row.dataset.status] = select.value || null;
    }
    for (const card of $("agent-workflow-phases").querySelectorAll("[data-phase]")) {
      const phase = card.dataset.phase;
      next.phases[phase] = {
        label: card.querySelector('[data-phase-field="label"]').value,
        purpose: card.querySelector('[data-phase-field="purpose"]').value,
        prompt: card.querySelector('[data-phase-field="prompt"]').value,
      };
    }
    session.update(next);
    $("agent-workflow-status").textContent = session.dirty ? "Unsaved changes." : "";
  }

  function phaseOptions(selected) {
    return [
      el("option", { value: "" }, ["None"]),
      ...PHASE_ORDER.map((phase) => el("option", { value: phase, selected: selected === phase }, [
        projection?.phases?.[phase]?.label || phase,
      ])),
    ];
  }

  function render() {
    const draft = session.draft;
    $("agent-workflow-config-file").textContent =
      `Tracked files: ${projection?.config_file || "config/agent-workflow.json"} and ${projection?.policy_file || "config/prompts/agent/policy.md"}. Saving writes these files; review and commit the diff in git.`;
    $("agent-workflow-statuses").replaceChildren(...(projection?.statuses || Object.keys(STATUS_LABELS)).map((status) => {
      const select = el("select", {}, phaseOptions(draft.status_defaults[status]));
      select.addEventListener("change", capture);
      return el("label", { class: "agent-workflow-status-row", "data-status": status }, [
        el("span", {}, [STATUS_LABELS[status] || status]),
        select,
      ]);
    }));
    $("agent-workflow-policy").value = draft.policy;
    $("agent-workflow-policy").oninput = capture;
    $("agent-workflow-phases").replaceChildren(...Object.entries(draft.phases).map(([phase, item]) => {
      const label = el("input", { type: "text", maxlength: 80, value: item.label, "data-phase-field": "label", required: true });
      const purpose = el("textarea", { rows: 2, maxlength: 1000, "data-phase-field": "purpose", required: true }, [item.purpose]);
      const prompt = el("textarea", { rows: 8, maxlength: 32000, "data-phase-field": "prompt", required: true }, [item.prompt]);
      for (const control of [label, purpose, prompt]) control.addEventListener("input", capture);
      return el("fieldset", { class: "agent-workflow-phase", "data-phase": phase }, [
        el("legend", {}, [`${phase} · ${item.label}`]),
        el("label", {}, ["Display label", label]),
        el("label", {}, ["Purpose shown to the user", purpose]),
        el("label", {}, ["Markdown prompt template", prompt]),
      ]);
    }));
  }

  function requestClose() {
    if (busy || !session) return false;
    capture();
    if (session.dirty && !window.confirm("Discard unsaved Agent workflow changes?")) return false;
    dialog.close();
    return true;
  }

  async function open() {
    if (busy || dialog.open) return false;
    $("agent-workflow-status").textContent = "Loading Agent workflow…";
    showError("agent-workflow-error");
    try {
      const data = await request("/api/agent-workflow");
      projection = data;
      session = createAgentWorkflowSession(data);
      render();
      $("agent-workflow-status").textContent = "";
      $("agent-workflow-policy").focus();
      openDialog("agent-workflow-dialog");
      return true;
    } catch (error) {
      $("agent-workflow-status").textContent = "";
      // The settings dialog is the visible entry point; surface load failure there.
      const settingsError = $("settings-error");
      if (settingsError) {
        settingsError.textContent = error.message;
        settingsError.hidden = false;
      }
      return false;
    }
  }

  function bind() {
    for (const button of dialog.querySelectorAll("[data-agent-workflow-close]")) {
      button.addEventListener("click", () => requestClose());
    }
    dialog.addEventListener("cancel", (event) => {
      if (busy || (session?.dirty && !window.confirm("Discard unsaved Agent workflow changes?"))) event.preventDefault();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || !session || !form.reportValidity()) return;
      capture();
      showError("agent-workflow-error");
      setBusy(true);
      try {
        const saved = await request("/api/agent-workflow", { method: "PUT", body: session.payload() });
        projection = saved;
        session = createAgentWorkflowSession(saved);
        render();
        $("agent-workflow-status").textContent = "Saved. Review and commit the tracked config/prompt diff in git.";
        onChange(saved);
      } catch (error) {
        showError("agent-workflow-error", error.message);
      } finally {
        setBusy(false);
      }
    });
  }

  bind();

  return {
    open,
    requestClose,
    get isOpen() { return dialog.open; },
    get dirty() { return Boolean(session?.dirty); },
    get busy() { return busy; },
  };
}
