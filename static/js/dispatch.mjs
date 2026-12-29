import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { todayTaskIds, fieldName, stageName } from "./workflow.mjs";
import { runPhaseOperation, runReviewSummary, adoptionTarget, adoptionPath } from "./agent-run.mjs";

const $ = (id) => document.getElementById(id);

export function dispatchApprovalReady(plan, frozenDraft, currentDraft, composing = false) {
  return Boolean(plan && !composing && frozenDraft === JSON.stringify(currentDraft));
}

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

export function createDispatch({ store, request = api, onChange = () => {}, onOpenSettings = () => {}, onOpenTask = () => {}, onTaskHistory = () => {} }) {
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
  let customBody = null;
  let frozenDraft = null;
  let composing = false;
  let continuationRun = null;
  let launchSequence = 0;
  const runViews = new Map();
  const reviewDrafts = new Map();

  function draft() {
    const fields = $("dispatch-form").elements;
    const mode = fields.namedItem("mode").value;
    return {
      mode, repo: fields.namedItem("repo").value || null,
      name: fields.namedItem("name").value.trim(),
      agent: fields.namedItem("agent").value || null,
      model: fields.namedItem("model").value.trim() || null,
      effort: fields.namedItem("effort").value.trim() || null,
      investigation_brief: mode === "investigate" ? fields.namedItem("investigation_brief").value : "",
      read_sources: mode === "investigate" ? fields.namedItem("read_sources").value.split("\n").map((v) => v.trim()).filter(Boolean) : [],
      additional_instructions: fields.namedItem("additional_instructions").value,
      prompt_body: mode === "investigate" ? customBody : null,
      source_run_id: continuationRun,
      round_goal: fields.namedItem("round_goal").value,
      focus_fields: mode === "investigate" && $("dispatch-field-focus-options").children.length
        ? [...formFocusInputs()].filter((node) => node.checked).map((node) => node.value) : null,
    };
  }

  function formFocusInputs() { return $("dispatch-field-focus-options").querySelectorAll('input[name="focus_field"]'); }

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
    button.disabled = busy || !dispatchApprovalReady(currentPlan, frozenDraft, draft(), composing);
    button.textContent = label || "Approve & launch";
  }

  function clearPlan(message) {
    currentPlan = null;
    frozenDraft = null;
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
    $("dispatch-title").textContent = continuationRun ? `Prepare next ${phaseLabel(mode)} plan` : "Launch agent";
    const issues = optionsData.readiness?.[mode] || [];
    const info = phaseInfo(mode);
    const mapped = optionsData.mapped_phase;
    const defaultNote = mapped === mode ? " Recommended by the global workflow setting for this status."
      : mapped ? ` Global workflow default for this status: ${phaseLabel(mapped)}.` : "";
    $("dispatch-mode-hint").textContent = issues.length
      ? issues.join("; ")
      : `${info?.purpose || "Ready to launch."}${defaultNote}`;
    $("dispatch-brief-row").hidden = mode !== "investigate";
    $("dispatch-field-focus").hidden = mode !== "investigate";
    $("dispatch-sources-row").hidden = mode !== "investigate";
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
    if (plan.focus_fields?.length) rows.push(["Focus fields", plan.focus_fields.join(", ")]);
    const warnings = (plan.warnings || []).map((warning) => el("p", { class: "dispatch-warning", role: "status" }, [warning]));
    $("dispatch-plan").replaceChildren(
      ...warnings,
      el("dl", { class: "dispatch-summary" }, rows.flatMap(([label, value]) => [el("dt", {}, [label]), el("dd", {}, [value])])),
    );
    const editor = $("dispatch-prompt-body");
    editor.disabled = plan.mode !== "investigate";
    if (customBody === null) editor.value = plan.prompt_body || plan.prompt || "";
    $("dispatch-prompt-reset").disabled = plan.mode !== "investigate" || customBody === null;
    $("dispatch-generated-body").textContent = plan.generated_body || "";
    $("dispatch-locked-prompt").textContent = plan.locked_prompt || "";
    $("dispatch-full-prompt").textContent = plan.prompt || "";
    $("dispatch-prompt-mode").textContent = customBody === null ? "Generated body. Edit to customize this run."
      : "Custom body retained. Compare with the generated body; current inputs are also included in the locked preview below.";
  }

  async function prepareCurrent() {
    if (!currentTaskId || !optionsData || composing || formBusy()) return;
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
    const payload = draft();
    const captured = JSON.stringify(payload);
    clearPlan("Preparing plan…");
    $("dispatch-approve").disabled = true;
    showError("dispatch-error");
    try {
      const data = await request(`/api/tasks/${encodeURIComponent(currentTaskId)}/dispatch/prepare`, {
        method: "POST",
        body: payload,
      });
      if (mine !== prepareSequence || captured !== JSON.stringify(draft()) || composing) return;
      currentPlan = data.plan;
      frozenDraft = captured;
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

  function formBusy() { return $("dispatch-form").dataset.busy === "true"; }

  function invalidatePlan() {
    clearTimeout(prepareTimer);
    prepareSequence += 1;
    clearPlan("Plan needs an update…");
    $("dispatch-prompt-mode").textContent = customBody === null ? "Preview stale — preparing current inputs…"
      : "Inputs changed. Custom body preserved; review refreshed locked inputs and generated comparison before approving.";
    updateModeHint();
    $("dispatch-prompt-reset").disabled = $("dispatch-form").elements.namedItem("mode").value !== "investigate" || customBody === null;
    if (!composing) schedulePrepare();
  }

  function openLaunch(taskId, continuation = null) {
    const launch = ++launchSequence;
    const task = taskById(taskId);
    if (!task) return;
    if (!inToday(taskId)) throw new Error("Move this task to Today Focus before launching an agent.");
    currentTaskId = taskId;
    optionsData = null;
    currentPlan = null;
    customBody = null;
    frozenDraft = null;
    composing = false;
    continuationRun = continuation?.id || null;
    prepareSequence += 1;
    clearTimeout(prepareTimer);
    const form = $("dispatch-form");
    form.reset();
    $("dispatch-field-focus-options").replaceChildren();
    $("dispatch-continuation-row").hidden = !continuation;
    $("dispatch-inherited-summary").hidden = !continuation;
    $("dispatch-inherited-summary").textContent = continuation ? `继承已审阅轮次 ${continuation.id}：${continuation.review?.confirmed_facts?.length || 0} 条确认事实，${continuation.review?.adopted_changes?.length || 0} 个已采用字段，以及已否定方案和遗留问题。填写本轮目标后只准备冻结计划；仍须 Approve & launch 才会启动新的 Agent。` : "";
    $("dispatch-prompt-body").value = "";
    $("dispatch-prompt-body").disabled = true;
    for (const id of ["dispatch-prompt-mode", "dispatch-generated-body", "dispatch-locked-prompt", "dispatch-full-prompt"]) $(id).textContent = "";
    form.dataset.busy = "false";
    showError("dispatch-error");
    $("dispatch-plan").replaceChildren();
    $("dispatch-plan-status").textContent = "Loading options…";
    $("dispatch-approve").disabled = true;
    $("dispatch-approve").textContent = "Approve & launch";
    $("dispatch-task").textContent = `${task.title}`;
    $("dispatch-title").textContent = continuation ? "Prepare next Implement plan" : "Launch agent";
    $("dispatch-settings-link").hidden = true;
    openDialog("dispatch-dialog");
    const project = store.state.projects.find((item) => (item.tasks || []).some((candidate) => candidate.id === taskId));
    const currentProjectId = project?.id || projectId;
    request(`/api/tasks/${encodeURIComponent(taskId)}/dispatch/options`).then(async (data) => {
      if (currentTaskId !== taskId || launch !== launchSequence) return;
      optionsData = data;
      $("dispatch-field-focus-options").replaceChildren(...Object.entries(data.field_guidance || {}).map(([field, hint]) =>
        el("label", { title: hint }, [el("input", { type: "checkbox", name: "focus_field", value: field,
          checked: data.focus_fields?.includes(field), "data-dispatch-field": "true" }), field])
      ));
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
      fillSelect(fields.namedItem("mode"), modeEntries, continuation ? "implement" : data.recommended_phase ?? data.recommended_mode);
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
      if (currentTaskId !== taskId || launch !== launchSequence) return;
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
    const found = runsFor(detail.task_id);
    const list = found.length ? found : [{ ...detail, live_state: detail.live?.state,
      review_status: detail.review ? "reviewed" : "not_reviewed", adopted_fields: detail.review?.adopted_changes?.map((p) => p.field) || [] }];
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
          `${runPhaseOperation(run)}${run.created_at ? ` · ${formatRunTime(run.created_at)}` : ""}`,
        ]),
        el("span", { class: "dispatch-run-history-review" }, [runReviewSummary(run)]),
        run.review_status === "reviewed" && run.confirmed_fact_count != null ? el("span", { class: "field-hint" }, [`人工确认事实：${run.confirmed_fact_count}${run.reviewed_at ? ` · 审阅时间：${formatRunTime(run.reviewed_at)}` : ""}`]) : null,
        run.task_stage ? el("span", { class: "field-hint" }, [`任务阶段（启动时）：${stageName(run.task_stage)}`]) : null,
        run.branch ? el("span", { class: "field-hint" }, [run.branch]) : null,
        run.source_run_id ? el("span", { class: "field-hint" }, [`接续来源：${run.source_run_id}`]) : null,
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
      el("p", { class: "field-hint" }, ["阶段与授权操作类型 · Agent 执行状态 · 人工审阅/字段采用分别记录；Agent done 不等于任务完成。"]),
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
      ["Authorized operation", runPhaseOperation(detail)],
      ["Agent", detail.agent || "—"],
      ["Run", detail.id],
      ["Worktree", detail.worktree_path || "—"],
      ["Branch", detail.branch || "—"],
      ["Orca session", detail.agent_handle || "—"],
      ["Prompt delivery", detail.prompt_outcome || "—"],
      ["Started", detail.created_at || "—"],
    ];
    if (detail.source_run_id) rows.push(["Previous reviewed run", detail.source_run_id], ["This round's goal", detail.round_goal || "—"]);
    if (detail.task_stage) rows.push(["Task stage at launch", stageName(detail.task_stage)]);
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
    if (detail.source_run_id) {
      const previous = el("button", { type: "button", class: "text-button", "data-run-previous": detail.source_run_id }, ["查看接续来源轮次"]);
      previous.addEventListener("click", () => openRun(detail.source_run_id));
      content.push(previous);
    }
    const report = [];
    if (!detail.live?.available) {
      report.push(el("p", { class: "form-error" }, [detail.live?.error || "The agent conversation is not available from Orca right now."]));
      if (detail.final_message) {
        report.push(el("h3", {}, ["Saved agent output"]));
        report.push(el("div", { class: "dispatch-output", tabindex: "0", "aria-label": "Saved agent output" }, [renderMarkdown(detail.final_message)]));
      }
    } else {
      const messages = (detail.live.entries || []).filter((entry) => entry.kind === "message" && entry.text);
      const lastAssistant = [...messages].reverse().find((entry) => entry.role === "assistant");
      report.push(el("h3", {}, ["Latest agent output"]));
      report.push(el("div", { class: "dispatch-output", tabindex: "0", "aria-label": "Latest agent output" }, [renderMarkdown(lastAssistant?.text || detail.final_message || "No agent message yet.")]));
      if (messages.length > 1) {
        report.push(el("details", { class: "dispatch-conversation" }, [
          el("summary", {}, [`Conversation (${messages.length} messages)`]),
          ...messages.map((entry) => el("div", { class: "dispatch-message" }, [
            el("strong", {}, [entry.role === "assistant" ? "Agent" : "Prompt"]),
            el("div", { class: "dispatch-message-body" }, [renderMarkdown(entry.text)]),
          ])),
        ]));
      }
    }
    const panels = {
      review: el("section", { "data-run-panel": "review" }, [renderReview(detail)]),
      report: el("section", { "data-run-panel": "report" }, report),
      prompt: el("section", { "data-run-panel": "prompt" }, [
        el("h3", {}, ["Approved frozen Prompt"]),
        detail.prompt ? el("pre", { class: "dispatch-prompt-text", tabindex: "0", "aria-label": "Approved frozen Prompt" }, [detail.prompt])
          : el("p", { class: "field-hint" }, ["This legacy run has no saved approved Prompt. Its conversation remains available under Agent report."]),
      ]),
    };
    const buttons = Object.entries({ review: "Field review", report: "Agent report", prompt: "Approved Prompt" }).map(([id, label]) => {
      const button = el("button", { type: "button", class: "button secondary", "data-run-view": id }, [label]);
      button.addEventListener("click", () => selectView(id));
      return button;
    });
    function selectView(id, resetScroll = true) {
      runViews.set(detail.id, id);
      for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== id;
      buttons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.runView === id)));
      if (resetScroll) contentNode.scrollTop = 0;
    }
    selectView(runViews.get(detail.id) || (detail.structured_result ? "review" : "report"), false);
    content.push(el("nav", { class: "dispatch-run-views", "aria-label": "Agent run sections" }, buttons), ...Object.values(panels));
    if (detail.error) content.push(el("p", { class: "form-error" }, [detail.error]));
    if (detail.result_collected_at) content.push(el("p", { class: "field-hint" }, [`Result snapshot saved locally at ${detail.result_collected_at}.`]));
    contentNode.replaceChildren(...content);
    contentNode.scrollTop = previousScroll;
  }

  function renderReview(detail) {
    const section = el("section", { class: "dispatch-result-review", "aria-label": "Investigate result review" }, [
      el("h3", {}, ["Result review — Agent done ≠ Task done"]),
    ]);
    const result = detail.structured_result;
    if (!result) {
      section.append(el("p", { class: "field-hint" }, [detail.result_issue || "No structured final result yet. Read the report; request a new Investigate run for structured review."]));
      return section;
    }
    const key = `${detail.id}:${detail.result_hash}`;
    if (!reviewDrafts.has(key)) reviewDrafts.set(key, {
      fields: new Set(detail.review?.adopted_changes?.map((p) => p.field) || []),
      facts: new Set(detail.review?.confirmed_facts?.map((f) => f.id) || []),
      rejected_options: new Set(detail.review?.rejected_options?.map((o) => o.id) || []),
    });
    const draft = reviewDrafts.get(key);
    const task = taskById(detail.task_id) || { id: detail.task_id, title: detail.task_title };
    let refreshAdoption = () => {};
    const select = (group, id, label) => {
      const adopted = group === "fields" && detail.review?.adopted_changes?.some((p) => p.field === id);
      const input = el("input", { type: "checkbox", checked: adopted || draft[group].has(id), disabled: adopted, "data-review-group": group, value: id });
      input.addEventListener("change", () => {
        if (input.checked) draft[group].add(id); else draft[group].delete(id);
        refreshAdoption();
      });
      return el("label", {}, [input, label, adopted ? " (already adopted; not an undo action)" : null]);
    };
    section.append(el("p", { class: "field-hint" }, ["Evidence references are Agent claims, not independently verified acceptance. Select facts you confirm and fields you want to adopt. Unselected fields remain unchanged."]));
    section.append(el("h4", {}, ["Facts & evidence — explicitly confirm"]));
    for (const fact of result.facts) section.append(el("div", {}, [select("facts", fact.id, fact.text), el("pre", {}, [fact.evidence.join("\n")])]));
    section.append(el("h4", {}, ["Task field assessment & proposals"]));
    const labels = { wording: "表达润色", evidence: "证据整理", requirement: "新增/改变要求" };
    const states = { proposed: "可采用提案", no_change: "有依据无需修改", needs_input: "缺信息 / 待确认", not_assessed: "未逐字段评估" };
    if (!result.proposals.length) section.append(el("p", { class: "field-hint" }, ["No adoptable field changes. This is not a failure or proof that fields need no improvement; review the field gaps/questions below."]));
    const renderProposal = (proposal) => {
      const target = el("button", { type: "button", class: "text-button" }, [`查看任务的 ${fieldName(proposal.field)} 字段`]);
      target.addEventListener("click", () => { $("dispatch-run-dialog").close(); onOpenTask(detail.task_id, proposal.field); });
      return el("div", { class: "dispatch-proposal", "data-field-proposal": proposal.field }, [
      select("fields", proposal.field, `${proposal.field} · ${labels[proposal.kind] || proposal.kind}`),
      el("p", { class: "field-hint" }, [`采用去向：当前任务「${task.title || task.id}」→ Task details · ${fieldName(proposal.field)} (${adoptionPath(proposal.field)})`]),
      target,
      el("p", {}, [proposal.reason]),
      el("strong", {}, ["Before (at launch)"]), el("pre", {}, [proposal.before]),
      el("strong", {}, ["After (proposal)"]), el("pre", {}, [proposal.after]),
      el("p", { class: "field-hint" }, [proposal.evidence.join(" · ")]),
    ]);
    };
    const covered = new Set();
    for (const row of detail.field_assessments || []) {
      const proposal = result.proposals.find((p) => p.field === row.field);
      if (proposal) covered.add(row.field);
      const assessment = el("div", { class: "dispatch-field-assessment", "data-field-assessment": row.field }, [
        el("strong", {}, [`${row.field} · ${states[row.status] || row.status}`]),
        el("p", { class: "field-hint" }, [row.guidance]),
        el("p", {}, [row.summary]),
        proposal ? renderProposal(proposal) : el("div", {}, [el("strong", {}, ["Current at launch"]), el("pre", {}, [row.before || "(empty)"])]),
        row.evidence?.length ? el("p", { class: "field-hint" }, [row.evidence.join(" · ")]) : null,
        el("ul", {}, (row.questions || []).map((question) => el("li", {}, [question]))),
      ]);
      section.append(assessment);
    }
    for (const proposal of result.proposals.filter((p) => !covered.has(p.field))) section.append(renderProposal(proposal));
    section.append(el("h4", {}, ["Options & costs — select only rejected options"]));
    for (const option of result.options) section.append(select("rejected_options", option.id, `${option.text} — ${option.cost}`));
    for (const [title, entries] of [["Open questions", result.open_questions], ["Next steps", result.next_steps]]) {
      section.append(el("h4", {}, [title]), el("ul", {}, entries.map((value) => el("li", {}, [value]))));
    }
    const confirm = el("input", { type: "checkbox", "data-review-confirm": "true" });
    section.append(el("label", {}, [confirm, "I reviewed this final result, field gaps/questions and confirm the selected changes/facts and retained open questions. This does not confirm the work agreement or complete the task."]));
    const target = el("p", { class: "dispatch-adoption-target", "data-adoption-target": "true", role: "status" });
    const apply = el("button", { type: "button", class: "button primary", "data-review-apply": "true" });
    refreshAdoption = () => {
      const fields = result.proposals.filter((p) => draft.fields.has(p.field) && !detail.review?.adopted_changes?.some((old) => old.field === p.field)).map((p) => p.field);
      target.textContent = `${adoptionTarget(task, fields)}。审阅和字段写入均记录到该任务的 Change history；不会修改任务阶段、Today 或 Decide。`;
      apply.textContent = fields.length ? `确认审阅并写回 ${fields.length} 个选中字段` : "仅确认审阅（不修改任务字段）";
    };
    refreshAdoption();
    apply.addEventListener("click", async () => {
      if (!confirm.checked) { showError("dispatch-run-error", "Confirm your result review first."); return; }
      apply.disabled = true;
      try {
        await store.mutate(`/api/dispatch/runs/${encodeURIComponent(detail.id)}/review`, { method: "POST", body: {
          result_hash: detail.result_hash, fields: [...draft.fields], facts: [...draft.facts], rejected_options: [...draft.rejected_options], confirm: true,
        }});
        await load(projectId || detail.project_id, true);
        await openRun(detail.id);
        onChange();
      } catch (error) { showError("dispatch-run-error", error.message); }
      finally { apply.disabled = false; }
    });
    section.append(target, apply);
    if (detail.review?.status === "reviewed" && detail.review.result_hash === detail.result_hash) {
      const adopted = detail.review.adopted_changes.map((p) => p.field);
      section.append(el("p", { class: "dispatch-adoption-target" }, [adopted.length
        ? `审阅已保存；${adoptionTarget(task, adopted)}。来源轮次：${detail.id}。`
        : `审阅已保存到任务「${task.title || task.id}」的 Change history；未修改任务字段。${result.proposals.length ? "本轮未选择字段修改。" : "Agent 未提出可采用的字段修改，只记录了审阅。"} 来源轮次：${detail.id}。`]));
      section.append(el("p", { class: "field-hint" }, [`本轮审阅摘要：确认事实 ${detail.review.confirmed_facts?.length || 0} 条，否定方案 ${detail.review.rejected_options?.length || 0} 个；开放问题随审阅保留，不等于任务验收。`]));
      const history = el("button", { type: "button", class: "text-button", "data-review-history": "true" }, ["查看本轮审阅与字段修改历史"]);
      history.addEventListener("click", () => { $("dispatch-run-dialog").close(); onTaskHistory(detail.task_id, detail.id); });
      section.append(history);
      const next = el("button", { type: "button", class: "button secondary", disabled: !inToday(detail.task_id) || detail.review_current === false || detail.next_round?.available === false, "data-review-continue": "true" }, ["Prepare Implement plan（需另行批准）"]);
      next.addEventListener("click", () => { $("dispatch-run-dialog").close(); openLaunch(detail.task_id, detail); });
      section.append(next);
      section.append(el("details", {}, [el("summary", {}, ["下一轮如何准备？"]),
        el("p", { class: "field-hint" }, ["①继承已确认发现、已采用字段、否定方案和遗留问题；②填写本轮目标；③服务端检查 Today、Decide 与 Who/Scope/Deliverable/Criteria，冻结完整计划；④你批准该计划后才创建新轮次并启动 Agent（复用任务 worktree）；⑤Agent 结束后再人工审阅。准备与启动不是任务状态流转，也不会自动完成任务。"]),
        ...(detail.next_round?.issues || []).map((issue) => el("p", { class: "field-hint" }, [issue])),
      ]));
      if (detail.review_current === false) section.append(el("p", { class: "field-hint" }, ["Historical adoption preserved. Continue from the task's latest reviewed summary rather than an older result."]));
    }
    return section;
  }

  function openAgent(taskId) {
    const run = watch(taskId);
    if (run) openRun(run.id);
    else openLaunch(taskId);
  }

  function bind() {
    const form = $("dispatch-form");
    $("dispatch-dialog").addEventListener("close", () => {
      // Native close events can arrive after a rapid reopen (especially in a
      // background tab). An old close must not invalidate the new launch draft.
      if ($("dispatch-dialog").open) return;
      clearTimeout(prepareTimer);
      prepareSequence += 1;
      launchSequence += 1;
      currentTaskId = null;
    });
    const onInput = (event) => {
      if (formBusy()) return;
      if (event.target.id === "dispatch-prompt-body") customBody = event.target.value;
      else if (!event.target.closest("[data-dispatch-field]")) return;
      invalidatePlan();
    };
    form.addEventListener("input", onInput);
    form.addEventListener("compositionstart", (event) => {
      if (event.target.matches("textarea, input")) { composing = true; invalidatePlan(); }
    });
    form.addEventListener("compositionend", (event) => { composing = false; onInput(event); });
    form.addEventListener("change", (event) => {
      if (!event.target.closest("[data-dispatch-field]")) return;
      onInput(event);
    });
    $("dispatch-prompt-reset").addEventListener("click", () => {
      if (formBusy()) return;
      customBody = null;
      invalidatePlan();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.dataset.busy === "true") return;
      if (!dispatchApprovalReady(currentPlan, frozenDraft, draft(), composing)) { invalidatePlan(); return; }
      const plan = currentPlan;
      clearTimeout(prepareTimer);
      form.dataset.busy = "true";
      const controls = [...form.querySelectorAll("input, textarea, select, #dispatch-prompt-reset")];
      const disabled = controls.map((node) => node.disabled);
      controls.forEach((node) => { node.disabled = true; });
      setApproving(true, "Launching…");
      showError("dispatch-error");
      try {
        const result = await request(`/api/dispatch/plans/${encodeURIComponent(plan.id)}/approve`, { method: "POST", body: { prompt_hash: plan.prompt_hash, input_hash: plan.input_hash } });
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
      } finally {
        controls.forEach((node, index) => { node.disabled = disabled[index]; });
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
