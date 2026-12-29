import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { todayTaskIds } from "./workflow.mjs";

const $ = (id) => document.getElementById(id);

function runLabel(run) {
  if (!run) return null;
  if (run.state === "reserved" || run.state === "worktree_created") return { label: "Launching…", tone: "pending" };
  if (run.state === "unknown") return { label: "Needs check", tone: "warn" };
  if (run.live_state === "working") return { label: "Agent working", tone: "active" };
  if (run.live_state === "done") return { label: "Agent done", tone: "done" };
  if (run.live_state === "failed") return { label: "Agent failed", tone: "warn" };
  if (run.state === "launched") return { label: "Agent launched", tone: "active" };
  return { label: "Agent run", tone: "idle" };
}

export function runBadge(run) {
  return runLabel(run);
}

const MODE_LABELS = { implement: "Implement", investigate: "Investigate (read-only)", enrich: "Enrich" };
const SELECTION_LABELS = {
  explicit: "explicitly selected",
  task_alias: "matched the task title or notes",
  default: "project default repository",
  single_target: "the only configured repository",
};

export function createDispatch({ store, request = api, onChange = () => {}, onOpenSettings = () => {} }) {
  let projectId = null;
  let loadedProject = null;
  let runs = [];
  let sequence = 0;
  let pollTimer = null;
  let optionsData = null;
  let currentTaskId = null;
  let currentPlan = null;
  let prepareSequence = 0;
  let prepareTimer = null;
  let currentDetail = null;
  let runOpenSequence = 0;

  const taskById = (id) => store.state?.projects?.flatMap((project) => project.tasks || []).find((task) => task.id === id) || null;
  const inToday = (taskId) => {
    const project = store.state?.projects?.find((item) => (item.tasks || []).some((task) => task.id === taskId));
    return Boolean(project && todayTaskIds(project).has(taskId));
  };

  function runsFor(taskId) {
    return runs.filter((run) => run.task_id === taskId);
  }

  function watch(taskId) {
    const forTask = runsFor(taskId);
    const run = forTask.find((item) => item.active) || forTask[0] || null;
    return run ? { ...run, runCount: forTask.length } : null;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!projectId || !runs.some((run) => run.active)) return;
    pollTimer = setTimeout(() => {
      if (document.hidden) { schedulePoll(); return; }
      load(projectId, true);
    }, 4000);
  }

  async function load(nextProject, force = false) {
    if (!nextProject) { projectId = null; loadedProject = null; runs = []; onChange(); return; }
    if (!force && projectId === nextProject && loadedProject === nextProject) return;
    projectId = nextProject;
    loadedProject = nextProject;
    const mine = ++sequence;
    try {
      const data = await request(`/api/dispatch/runs?project_id=${encodeURIComponent(nextProject)}`);
      if (mine !== sequence || projectId !== nextProject) return;
      runs = data.runs || [];
    } catch (error) {
      if (mine !== sequence) return;
      runs = [];
    }
    onChange();
    schedulePoll();
  }

  function syncProject(nextProject) {
    if (nextProject !== loadedProject) load(nextProject, true);
  }

  function fillSelect(select, entries, value) {
    select.replaceChildren(...entries.map(([id, label, disabled]) => el("option", { value: id, disabled: Boolean(disabled) }, [label])));
    if (value != null && entries.some(([id]) => id === value)) select.value = value;
  }

  function setApproving(busy, label) {
    const form = $("dispatch-form");
    form.dataset.busy = busy ? "true" : "false";
    const button = $("dispatch-approve");
    button.disabled = busy || !currentPlan;
    button.textContent = label || "Approve & launch";
  }

  function clearPlan(message) {
    currentPlan = null;
    setApproving(false);
    $("dispatch-plan").replaceChildren();
    $("dispatch-plan-status").textContent = message || "";
  }

  function phaseInfo(mode) {
    return (optionsData?.phases || []).find((phase) => phase.id === mode) || null;
  }

  function phaseLabel(mode) {
    return phaseInfo(mode)?.label || MODE_LABELS[mode] || mode || "—";
  }

  function updateModeHint() {
    if (!optionsData) return;
    const form = $("dispatch-form");
    const mode = form.elements.namedItem("mode").value;
    const issues = optionsData.readiness?.[mode] || [];
    const info = phaseInfo(mode);
    const mapped = optionsData.mapped_phase;
    const defaultNote = mapped === mode ? " Recommended by the global workflow setting for this status."
      : mapped ? ` Global workflow default for this status: ${phaseLabel(mapped)}.` : "";
    $("dispatch-mode-hint").textContent = issues.length
      ? issues.join("; ")
      : `${info?.purpose || "Ready to launch."}${defaultNote}`;
    $("dispatch-brief-row").hidden = mode !== "investigate";
  }

  function renderPlan(plan) {
    const rows = [
      ["Plan", plan.id],
      ["Phase", phaseLabel(plan.phase || plan.mode)],
      ["Repository", plan.target?.path || ""],
      ["Worktree", plan.worktree_path || ""],
      ["Branch", plan.branch || ""],
      ["Base", `${String(plan.base_ref || "").replace(/^refs\/(?:heads|remotes)\//, "") || "—"} @ ${(plan.base_commit || "").slice(0, 12)}`],
      ["Agent", `${plan.agent?.id || ""}${plan.agent?.model ? ` · ${plan.agent.model}` : ""}${plan.agent?.effort ? ` · ${plan.agent.effort}` : ""}`],
    ];
    const warnings = (plan.warnings || []).map((warning) => el("p", { class: "dispatch-warning", role: "status" }, [warning]));
    $("dispatch-plan").replaceChildren(
      ...warnings,
      el("dl", { class: "dispatch-summary" }, rows.flatMap(([label, value]) => [el("dt", {}, [label]), el("dd", {}, [value])])),
      el("p", { class: "field-hint" }, ["Prompt sent to the agent:"]),
      el("pre", { class: "dispatch-prompt-text" }, [plan.prompt || ""]),
    );
  }

  async function prepareCurrent() {
    if (!currentTaskId || !optionsData) return;
    const form = $("dispatch-form");
    const fields = form.elements;
    const mode = fields.namedItem("mode").value;
    const repo = fields.namedItem("repo").value;
    const name = fields.namedItem("name").value.trim();
    if (!mode || optionsData.readiness?.[mode]?.length) {
      clearPlan(optionsData.recommended_mode ? "Choose an available mode." : "Execution is complete; review delivery rather than launching an agent.");
      return;
    }
    if (!name) {
      clearPlan("Enter a short English name for the worktree and branch.");
      showError("dispatch-error");
      return;
    }
    const mine = ++prepareSequence;
    clearPlan("Preparing plan…");
    $("dispatch-approve").disabled = true;
    showError("dispatch-error");
    try {
      const data = await request(`/api/tasks/${encodeURIComponent(currentTaskId)}/dispatch/prepare`, {
        method: "POST",
        body: {
          mode, repo: repo || null, name,
          agent: fields.namedItem("agent").value || null,
          model: fields.namedItem("model").value.trim() || null,
          effort: fields.namedItem("effort").value.trim() || null,
          investigation_brief: mode === "investigate" ? fields.namedItem("investigation_brief").value : "",
          additional_instructions: fields.namedItem("additional_instructions").value,
        },
      });
      if (mine !== prepareSequence) return;
      currentPlan = data.plan;
      $("dispatch-plan-status").textContent = "Plan frozen. Approve to create the worktree and start the agent.";
      renderPlan(data.plan);
      setApproving(false);
    } catch (error) {
      if (mine !== prepareSequence) return;
      clearPlan("");
      $("dispatch-plan-status").textContent = "No plan ready yet.";
      showError("dispatch-error", error.message);
    }
  }

  function schedulePrepare() {
    clearTimeout(prepareTimer);
    prepareTimer = setTimeout(() => { prepareCurrent(); }, 200);
  }

  function invalidatePlan() {
    clearTimeout(prepareTimer);
    prepareSequence += 1;
    clearPlan("Plan needs an update…");
    updateModeHint();
    schedulePrepare();
  }

  function openLaunch(taskId) {
    const task = taskById(taskId);
    if (!task) return;
    if (!inToday(taskId)) throw new Error("Move this task to Today Focus before launching an agent.");
    currentTaskId = taskId;
    optionsData = null;
    currentPlan = null;
    prepareSequence += 1;
    clearTimeout(prepareTimer);
    const form = $("dispatch-form");
    form.reset();
    form.dataset.busy = "false";
    showError("dispatch-error");
    $("dispatch-plan").replaceChildren();
    $("dispatch-plan-status").textContent = "Loading options…";
    $("dispatch-approve").disabled = true;
    $("dispatch-approve").textContent = "Approve & launch";
    $("dispatch-task").textContent = `${task.title}`;
    $("dispatch-title").textContent = "Launch agent";
    $("dispatch-settings-link").hidden = true;
    openDialog("dispatch-dialog");
    const project = store.state.projects.find((item) => (item.tasks || []).some((candidate) => candidate.id === taskId));
    const currentProjectId = project?.id || projectId;
    request(`/api/tasks/${encodeURIComponent(taskId)}/dispatch/options`).then(async (data) => {
      if (currentTaskId !== taskId) return;
      optionsData = data;
      const fields = form.elements;
      const phases = data.phases?.length ? data.phases : [
        { id: "investigate", label: "Investigate" },
        { id: "enrich", label: "Enrich" },
        { id: "implement", label: "Implement" },
      ];
      const modeEntries = phases.map((phase) => {
        const issues = data.readiness?.[phase.id] || [];
        return [phase.id, `${phase.label || MODE_LABELS[phase.id] || phase.id}${issues.length ? ` — unavailable: ${issues.join("; ")}` : ""}`, Boolean(issues.length)];
      });
      fillSelect(fields.namedItem("mode"), modeEntries, data.recommended_phase ?? data.recommended_mode);
      const targets = data.targets || [];
      const repoEntries = targets.length
        ? [...(data.selected_target ? [] : [["", "Choose a repository…"]]), ...targets.map((target) => [target.key, `${target.name}${target.default ? " (default)" : ""}`])]
        : [["", "No repositories configured"]];
      fillSelect(fields.namedItem("repo"), repoEntries, data.selected_target || (targets.length === 1 ? targets[0].key : ""));
      $("dispatch-repo-hint").textContent = data.target_error
        ? data.target_error
        : data.target_selection ? `Selected because it is ${SELECTION_LABELS[data.target_selection] || data.target_selection}.` : "";
      $("dispatch-settings-link").hidden = targets.length > 0 && !data.target_error;
      const agents = data.agents || [];
      const defaultAgent = data.preferences?.agent || data.default_agent || agents[0]?.id || "";
      const agentEntries = agents.length ? agents.map((agent) => [agent.id, `${agent.name || agent.id}${agent.default ? " (Orca default)" : ""}`]) : [["", "No installed agents"]];
      fillSelect(fields.namedItem("agent"), agentEntries, defaultAgent);
      fields.namedItem("model").value = data.preferences?.model || "";
      fields.namedItem("effort").value = data.preferences?.effort || "";
      fields.namedItem("name").value = data.suggested_name || "";
      fields.namedItem("investigation_brief").value = "";
      fields.namedItem("additional_instructions").value = "";
      if (data.orca_error) {
        $("dispatch-plan-status").textContent = "";
        showError("dispatch-error", `Orca is not available: ${data.orca_error}`);
      }
      updateModeHint();
      if (data.warnings?.length) $("dispatch-plan-status").textContent = data.warnings.join(" ");
      if (!(data.recommended_phase ?? data.recommended_mode)) {
        clearPlan("");
        if (!data.orca_error) showError("dispatch-error", data.task?.status === "delivering" || data.task?.status === "archived"
          ? "Execution is complete; review delivery rather than launching an agent."
          : "No launch phase is available for this task.");
        return;
      }
      await prepareCurrent();
    }).catch((error) => {
      if (currentTaskId !== taskId) return;
      $("dispatch-plan-status").textContent = "";
      showError("dispatch-error", error.message);
    });
  }

  async function openRun(runId, options = {}) {
    if (!runId) return;
    const content = $("dispatch-run-content");
    const alreadyOpen = $("dispatch-run-dialog").open && Boolean(currentDetail);
    const previousId = currentDetail?.id || null;
    const mine = ++runOpenSequence;
    showError("dispatch-run-error");
    if (!alreadyOpen) {
      $("dispatch-run-title").textContent = "Agent run";
      $("dispatch-run-new").hidden = true;
      content.replaceChildren(el("p", { class: "field-hint" }, ["Loading run…"]));
      openDialog("dispatch-run-dialog");
    } else {
      content.classList.add("is-updating");
    }
    try {
      const detail = await request(`/api/dispatch/runs/${encodeURIComponent(runId)}`);
      if (mine !== runOpenSequence) return;
      currentDetail = detail;
      renderRun(detail, { preserveScroll: previousId === detail.id });
    } catch (error) {
      if (mine !== runOpenSequence) return;
      currentDetail = options.fallbackRun || currentDetail;
      if (alreadyOpen) showError("dispatch-run-error", error.message);
      else content.replaceChildren(el("p", { class: "form-error" }, [`Could not load this run: ${error.message}`]));
    } finally {
      if (mine === runOpenSequence) content.classList.remove("is-updating");
    }
  }

  function formatRunTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  async function activateRun(runId, trigger) {
    if (!runId) return;
    if (trigger) trigger.disabled = true;
    showError("dispatch-run-error");
    try {
      await request(`/api/dispatch/runs/${encodeURIComponent(runId)}/activate`, { method: "POST", body: {} });
      if (trigger) {
        const original = trigger.dataset.label || trigger.textContent;
        trigger.dataset.label = original;
        trigger.textContent = "Opened";
        setTimeout(() => { if (trigger) trigger.textContent = original; }, 1800);
      }
    } catch (error) {
      showError("dispatch-run-error", error.message);
    } finally {
      if (trigger) trigger.disabled = false;
    }
  }

  function renderRunHistory(detail) {
    const list = runsFor(detail.task_id);
    if (list.length <= 1) return null;
    const rows = list.map((run) => {
      const badge = runLabel(run);
      const select = el("button", {
        type: "button",
        class: `dispatch-run-history-item${run.id === detail.id ? " is-current" : ""}`,
        "aria-current": run.id === detail.id ? "true" : null,
        title: `${run.mode || "run"} · ${run.worktree_path || run.id}`,
      }, [
        el("span", { class: `dispatch-run-history-state tone-${badge.tone}` }, [badge.label]),
        el("span", { class: "dispatch-run-history-meta" }, [
          `${MODE_LABELS[run.phase || run.mode] || run.phase || run.mode || "Run"}${run.branch ? ` · ${run.branch}` : ""}${run.created_at ? ` · ${formatRunTime(run.created_at)}` : ""}`,
        ]),
      ]);
      select.addEventListener("click", () => openRun(run.id));
      const jump = el("button", {
        type: "button", class: "button quiet dispatch-run-history-open",
        title: "Open this run in Orca", "aria-label": `Open run ${run.id} in Orca`,
      }, ["Orca"]);
      jump.addEventListener("click", () => activateRun(run.id, jump));
      return el("div", { class: `dispatch-run-history-row${run.id === detail.id ? " is-current" : ""}` }, [select, jump]);
    });
    return el("section", { class: "dispatch-run-history", "aria-label": "Agent runs for this task" }, [
      el("h3", {}, [`Runs for this task (${list.length})`]),
      ...rows,
    ]);
  }

  function renderRun(detail, { preserveScroll = false } = {}) {
    const task = taskById(detail.task_id);
    const canLaunch = inToday(detail.task_id);
    $("dispatch-run-new").hidden = !canLaunch;
    const contentNode = $("dispatch-run-content");
    const previousScroll = preserveScroll ? contentNode.scrollTop : 0;
    $("dispatch-run-title").textContent = detail.task_title || task?.title || "Agent run";
    const badge = runLabel({ ...detail, live_state: detail.live?.state, active: detail.active });
    const rows = [
      ["State", `${badge.label}${detail.state !== "launched" ? ` (${detail.state})` : ""}`],
      ["Phase", MODE_LABELS[detail.phase || detail.mode] || detail.mode || "—"],
      ["Agent", detail.agent || "—"],
      ["Run", detail.id],
      ["Worktree", detail.worktree_path || "—"],
      ["Branch", detail.branch || "—"],
      ["Orca session", detail.agent_handle || "—"],
      ["Prompt delivery", detail.prompt_outcome || "—"],
      ["Started", detail.created_at || "—"],
    ];
    const meta = el("details", { class: "dispatch-run-meta" }, [
      el("summary", {}, [
        el("span", { class: `dispatch-run-state tone-${badge.tone}` }, [badge.label]),
        el("span", { class: "dispatch-run-meta-toggle" }, [
          el("span", { class: "dispatch-run-meta-closed" }, ["View run details"]),
          el("span", { class: "dispatch-run-meta-open" }, ["Hide run details"]),
          el("span", { class: "dispatch-run-meta-chevron", "aria-hidden": "true" }, ["▾"]),
        ]),
      ]),
      el("dl", { class: "dispatch-summary" }, rows.flatMap(([label, value]) => [el("dt", {}, [label]), el("dd", {}, [value])])),
    ]);
    const content = [
      renderRunHistory(detail),
      meta,
      canLaunch ? null : el("p", { class: "field-hint dispatch-run-today-hint" }, ["Move this task to Today Focus to launch a new Agent run."]),
    ].filter(Boolean);
    if (!detail.live?.available) {
      content.push(el("p", { class: "form-error" }, [detail.live?.error || "The agent conversation is not available from Orca right now."]));
      if (detail.final_message) {
        content.push(el("h3", {}, ["Saved agent output"]));
        content.push(el("div", { class: "dispatch-output" }, [renderMarkdown(detail.final_message)]));
      }
    } else {
      const messages = (detail.live.entries || []).filter((entry) => entry.kind === "message" && entry.text);
      const lastAssistant = [...messages].reverse().find((entry) => entry.role === "assistant");
      content.push(el("h3", {}, ["Latest agent output"]));
      content.push(el("div", { class: "dispatch-output" }, [renderMarkdown(lastAssistant?.text || detail.final_message || "No agent message yet.")]));
      if (messages.length > 1) {
        content.push(el("details", { class: "dispatch-conversation" }, [
          el("summary", {}, [`Conversation (${messages.length} messages)`]),
          ...messages.map((entry) => el("div", { class: "dispatch-message" }, [
            el("strong", {}, [entry.role === "assistant" ? "Agent" : "Prompt"]),
            el("div", { class: "dispatch-message-body" }, [renderMarkdown(entry.text)]),
          ])),
        ]));
      }
    }
    if (detail.error) content.push(el("p", { class: "form-error" }, [detail.error]));
    if (detail.result_collected_at) content.push(el("p", { class: "field-hint" }, [`Result snapshot saved locally at ${detail.result_collected_at}.`]));
    contentNode.replaceChildren(...content);
    contentNode.scrollTop = previousScroll;
  }

  function openAgent(taskId) {
    const run = watch(taskId);
    if (run) openRun(run.id);
    else openLaunch(taskId);
  }

  function bind() {
    const form = $("dispatch-form");
    form.addEventListener("change", (event) => {
      if (!event.target.closest("[data-dispatch-field]")) return;
      invalidatePlan();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.dataset.busy === "true") return;
      if (!currentPlan) { await prepareCurrent(); return; }
      const plan = currentPlan;
      form.dataset.busy = "true";
      setApproving(true, "Launching…");
      showError("dispatch-error");
      try {
        const result = await request(`/api/dispatch/plans/${encodeURIComponent(plan.id)}/approve`, { method: "POST", body: {} });
        form.dataset.busy = "false";
        setApproving(false);
        $("dispatch-dialog").close();
        await load(projectId, true);
        openRun(result.run.id, { fallbackRun: result.run });
      } catch (error) {
        form.dataset.busy = "false";
        setApproving(false);
        showError("dispatch-error", error.message);
        load(projectId, true);
      }
    });
    $("dispatch-settings-link").addEventListener("click", () => {
      $("dispatch-dialog").close();
      onOpenSettings();
    });
    $("dispatch-run-refresh").addEventListener("click", () => {
      if (currentDetail?.id) openRun(currentDetail.id);
    });
    $("dispatch-run-new").addEventListener("click", () => {
      if (!currentDetail?.task_id) return;
      if (!inToday(currentDetail.task_id)) {
        showError("dispatch-run-error", "Move this task to Today Focus before launching an agent.");
        return;
      }
      $("dispatch-run-dialog").close();
      openLaunch(currentDetail.task_id);
    });
    $("dispatch-run-open").addEventListener("click", () => activateRun(currentDetail?.id, $("dispatch-run-open")));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && projectId) load(projectId, true);
    });
  }

  bind();

  return {
    syncProject,
    load: (nextProject) => load(nextProject, true),
    watch,
    runsFor,
    openAgent,
    openLaunch,
    openRun,
  };
}
