import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { todayTaskIds, fieldName, stageName } from "./workflow.mjs";
import { runTemplateLabel, adoptionTarget, adoptionPath, decisionLabel, decisionTone, resultStatusText } from "./agent-run.mjs";
import { renderLaunchPrompt } from "./agent-templates.mjs";
import { setActiveAgentTab } from "./agent-tabs.mjs";

const $ = (id) => document.getElementById(id);

export function dispatchApprovalReady(plan, frozenDraft, currentDraft, composing = false) {
  return Boolean(plan && !composing && frozenDraft === JSON.stringify(currentDraft));
}

function runLabel(run) {
  if (!run) return null;
  if (run.state === "reserved" || run.state === "worktree_created") return { label: "Launching…", tone: "pending" };
  if (run.state === "unknown") return { label: "Needs check", tone: "warn" };
  if (run.live_state === "working") return { label: "Agent working", tone: "active" };
  if (run.live_state === "done") return { label: "Completed", tone: "done" };
  if (run.live_state === "failed") return { label: "Agent failed", tone: "warn" };
  if (run.state === "launched") return { label: "Agent launched", tone: "active" };
  return { label: "Agent run", tone: "idle" };
}

export function runBadge(run) {
  return runLabel(run);
}

const SELECTION_LABELS = {
  explicit: "explicitly selected",
  task_alias: "matched the task title or notes",
  default: "project default repository",
  single_target: "the only configured repository",
};

export function createDispatch({ store, request = api, onChange = () => {}, onOpenSettings = () => {}, onOpenTemplates = () => {}, onOpenTask = () => {}, onTaskHistory = () => {} }) {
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
  let templateId = null;
  let promptFooter = "";
  let lastTaskId = null;
  let lastRunId = null;
  let pendingRunView = null;
  let currentViewSetter = null;
  let frozenDraft = null;
  let composing = false;
  let launchSequence = 0;
  const runViews = new Map();

  function draft() {
    const fields = $("dispatch-form").elements;
    return {
      repo: fields.namedItem("repo").value || null,
      name: fields.namedItem("name").value.trim(),
      agent: fields.namedItem("agent").value || null,
      model: fields.namedItem("model").value.trim() || null,
      effort: fields.namedItem("effort").value.trim() || null,
      template_id: templateId,
      prompt: fields.namedItem("prompt").value,
    };
  }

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
    button.textContent = label || "Launch agent";
  }

  function clearPlan(message) {
    currentPlan = null;
    frozenDraft = null;
    setApproving(false);
    $("dispatch-plan").replaceChildren();
    $("dispatch-plan-status").textContent = message || "";
  }

  function selectedTemplate() {
    return (optionsData?.templates || []).find((item) => item.id === templateId) || null;
  }

  function renderTemplateTabs() {
    const host = $("dispatch-template-tabs");
    if (!host || !optionsData) return;
    const entries = [{ id: "", label: "None" }, ...(optionsData.templates || [])];
    const buttons = entries.map((item) => {
      const active = item.id ? templateId === item.id : templateId === null;
      const button = el("button", {
        type: "button",
        class: "template-tab",
        role: "tab",
        "data-template-id": item.id,
        "aria-selected": String(active),
      }, [el("span", {}, [item.label || item.id]), item.id ? el("small", {}, [`→ ${item.target_field}`]) : null]);
      button.addEventListener("click", () => {
        if (formBusy()) return;
        templateId = item.id || null;
        renderTemplateTabs();
        applyTemplate();
        invalidatePlan();
      });
      return button;
    });
    host.replaceChildren(...buttons);
  }

  function applyTemplate() {
    if (!optionsData) return;
    const template = selectedTemplate();
    $("dispatch-prompt-body").value = renderLaunchPrompt(optionsData.task_snapshot || "", template, promptFooter);
    $("dispatch-template-hint").textContent = template?.hint || "None selected — the task snapshot is prefilled and fully editable.";
  }

  function syncFooterInPrompt(previousFooter, nextFooter) {
    const area = $("dispatch-prompt-body");
    if (!area) return;
    const prompt = area.value;
    const oldFooter = String(previousFooter ?? "");
    const newFooter = String(nextFooter ?? "");
    if (oldFooter.trim() && prompt.trimEnd().endsWith(oldFooter.trim())) {
      const end = prompt.trimEnd().lastIndexOf(oldFooter.trim());
      const base = prompt.slice(0, end).replace(/\s+$/, "");
      area.value = base + (newFooter.trim() ? `\n\n${newFooter}\n` : "\n");
      return;
    }
    if (newFooter.trim() && prompt.trimEnd().endsWith(newFooter.trim())) return;
    if (!prompt.trim()) {
      area.value = newFooter.trim() ? `\n\n${newFooter}\n` : "";
      return;
    }
    area.value = prompt.replace(/\s+$/, "") + (newFooter.trim() ? `\n\n${newFooter}\n` : "\n");
  }

  function renderPlan(plan) {
    const rows = [
      ["Plan", plan.id],
      ["Template", plan.template_label || plan.template_id || "None"],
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
    );
  }

  async function prepareCurrent() {
    if (!currentTaskId || !optionsData || composing || formBusy()) return;
    const form = $("dispatch-form");
    const fields = form.elements;
    const name = fields.namedItem("name").value.trim();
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
      $("dispatch-plan-status").textContent = "Plan frozen. Launch to create/reuse the worktree and start the agent.";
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
    if (!composing) schedulePrepare();
  }

  function latestRunFor(taskId) {
    if (!taskId) return null;
    const found = runsFor(taskId);
    return found.find((item) => item.active) || found[0] || null;
  }

  function syncTemplateConfig(projection) {
    if (!optionsData || !projection) return;
    const previousFooter = promptFooter || optionsData.prompt_footer || "";
    if (Array.isArray(projection.templates)) optionsData.templates = projection.templates.map((item) => ({ ...item }));
    const nextFooter = projection.footer ?? projection.prompt_footer ?? previousFooter;
    optionsData.prompt_footer = nextFooter;
    if ($("dispatch-dialog").open) {
      syncFooterInPrompt(previousFooter, nextFooter);
      promptFooter = nextFooter;
      if (templateId) renderTemplateTabs();
      invalidatePlan();
    }
  }

  function openFlowTab(tab) {
    if (tab === "templates") {
      onOpenTemplates();
      return;
    }
    if (tab === "launch") {
      const taskId = currentTaskId || currentDetail?.task_id || lastTaskId;
      if (!taskId) throw new Error("Choose a task from the board to launch an agent.");
      if ($("dispatch-run-dialog").open) $("dispatch-run-dialog").close();
      if ($("dispatch-dialog").open && currentTaskId === taskId && !$("dispatch-dialog").hidden) {
        setActiveAgentTab($("dispatch-dialog"), "launch");
        return;
      }
      openLaunch(taskId);
      return;
    }
    if (tab === "review" || tab === "run") {
      const view = tab === "review" ? "review" : "run";
      if ($("dispatch-run-dialog").open && currentDetail?.id) {
        if (typeof currentViewSetter === "function") currentViewSetter(view);
        return;
      }
      const runId = currentDetail?.id || lastRunId || (currentTaskId && latestRunFor(currentTaskId)?.id) || (lastTaskId && latestRunFor(lastTaskId)?.id);
      if (!runId) throw new Error("No Agent run yet for this task.");
      openRun(runId, { view });
    }
  }

  function openLaunch(taskId) {
    const launch = ++launchSequence;
    const task = taskById(taskId);
    if (!task) return;
    if (!inToday(taskId)) throw new Error("Move this task to Today Focus before launching an agent.");
    currentTaskId = taskId;
    lastTaskId = taskId;
    optionsData = null;
    currentPlan = null;
    templateId = null;
    promptFooter = "";
    frozenDraft = null;
    composing = false;
    setActiveAgentTab($("dispatch-dialog"), "launch");
    prepareSequence += 1;
    clearTimeout(prepareTimer);
    const form = $("dispatch-form");
    form.reset();
    $("dispatch-prompt-body").value = "";
    $("dispatch-prompt-body").disabled = true;
    $("dispatch-template-hint").textContent = "";
    $("dispatch-template-tabs").replaceChildren();
    $("dispatch-task-hints").hidden = true;
    form.dataset.busy = "false";
    showError("dispatch-error");
    $("dispatch-plan").replaceChildren();
    $("dispatch-plan-status").textContent = "Loading options…";
    $("dispatch-approve").disabled = true;
    $("dispatch-approve").textContent = "Launch agent";
    $("dispatch-task").textContent = `${task.title}`;
    $("dispatch-task-title").textContent = task.title;
    $("dispatch-task-status").textContent = stageName(task.status);
    $("dispatch-title").textContent = "Launch agent";
    $("dispatch-settings-link").hidden = true;
    request(`/api/tasks/${encodeURIComponent(taskId)}/dispatch/options`).then(async (data) => {
      if (currentTaskId !== taskId || launch !== launchSequence) return;
      optionsData = data;
      promptFooter = data.prompt_footer || "";
      $("dispatch-prompt-body").disabled = false;
      if (data.task_hints?.length) {
        $("dispatch-task-hints").textContent = data.task_hints.join(" ");
        $("dispatch-task-hints").hidden = false;
      }
      templateId = null;
      renderTemplateTabs();
      applyTemplate();
      const targets = data.targets || [];
      const repoEntries = targets.length
        ? [...(data.selected_target ? [] : [["", "Choose a repository…"]]), ...targets.map((target) => [target.key, `${target.name}${target.default ? " (default)" : ""}`])]
        : [["", "No repositories configured"]];
      fillSelect(form.elements.namedItem("repo"), repoEntries, data.selected_target || (targets.length === 1 ? targets[0].key : ""));
      $("dispatch-repo-hint").textContent = data.target_error
        ? data.target_error
        : data.target_selection ? `Selected because it is ${SELECTION_LABELS[data.target_selection] || data.target_selection}.` : "";
      $("dispatch-settings-link").hidden = targets.length > 0 && !data.target_error;
      const agents = data.agents || [];
      const defaultAgent = data.preferences?.agent || data.default_agent || agents[0]?.id || "";
      const agentEntries = agents.length ? agents.map((agent) => [agent.id, `${agent.name || agent.id}${agent.default ? " (Orca default)" : ""}`]) : [["", "No installed agents"]];
      fillSelect(form.elements.namedItem("agent"), agentEntries, defaultAgent);
      form.elements.namedItem("model").value = data.preferences?.model || "";
      form.elements.namedItem("effort").value = data.preferences?.effort || "";
      form.elements.namedItem("name").value = data.suggested_name || "";
      if (data.orca_error) {
        $("dispatch-plan-status").textContent = "";
        showError("dispatch-error", `Orca is not available: ${data.orca_error}`);
      }
      if (data.templates_error) showError("dispatch-error", data.templates_error);
      if (data.warnings?.length) $("dispatch-plan-status").textContent = data.warnings.join(" ");
      openDialog("dispatch-dialog");
      await prepareCurrent();
    }).catch((error) => {
      if (currentTaskId !== taskId || launch !== launchSequence) return;
      $("dispatch-plan-status").textContent = "";
      showError("dispatch-error", error.message);
      openDialog("dispatch-dialog");
    });
  }

  async function openRun(runId, options = {}) {
    if (!runId) return;
    pendingRunView = options.view || null;
    const runDialog = $("dispatch-run-dialog");
    const content = $("dispatch-run-content");
    const alreadyOpen = runDialog.open && Boolean(currentDetail);
    const previousId = currentDetail?.id || null;
    const mine = ++runOpenSequence;
    showError("dispatch-run-error");
    try {
      const detail = await request(`/api/dispatch/runs/${encodeURIComponent(runId)}`);
      if (mine !== runOpenSequence) return;
      currentDetail = detail;
      lastRunId = detail.id;
      if (detail.task_id) lastTaskId = detail.task_id;
      renderRun(detail, { preserveScroll: previousId === detail.id, view: options.view || pendingRunView });
      if (!runDialog.open) {
        if ($("dispatch-dialog").open) $("dispatch-dialog").close();
        openDialog("dispatch-run-dialog");
      }
    } catch (error) {
      if (mine !== runOpenSequence) return;
      currentDetail = options.fallbackRun || currentDetail;
      if (alreadyOpen) {
        showError("dispatch-run-error", error.message);
      } else {
        content.replaceChildren(el("p", { class: "form-error" }, [`Could not load this run: ${error.message}`]));
        if ($("dispatch-dialog").open) $("dispatch-dialog").close();
        openDialog("dispatch-run-dialog");
      }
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
      decision_status: detail.decision_status, adopted_fields: detail.adopted_fields || [] }];
    const rows = list.map((run) => {
      const badge = runLabel(run);
      const tone = decisionTone(run);
      const select = el("button", {
        type: "button",
        class: `dispatch-run-history-item${run.id === detail.id ? " is-current" : ""}`,
        "aria-current": run.id === detail.id ? "true" : null,
        title: `${run.id} · ${runTemplateLabel(run)} · ${run.worktree_path || run.branch || ""}`,
      }, [
        el("span", { class: `dispatch-run-history-state tone-${badge.tone}` }, [badge.label]),
        el("span", { class: "dispatch-run-history-template" }, [runTemplateLabel(run)]),
        el("span", { class: `dispatch-run-history-decision decision-${tone}` }, [decisionLabel(run)]),
        run.created_at ? el("span", { class: "dispatch-run-history-time" }, [formatRunTime(run.created_at)]) : null,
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

  function renderChanges(detail) {
    const changes = detail.changes || { files: detail.changed_files || [], commits: detail.commits || [] };
    const files = changes.files || [], commits = changes.commits || [];
    const rows = [];
    for (const file of files) {
      const stats = [
        typeof file.additions === "number" ? `+${file.additions}` : "",
        typeof file.deletions === "number" ? `−${file.deletions}` : "",
      ].filter(Boolean).join(" ");
      rows.push(el("div", { class: "dispatch-file-row" }, [
        el("span", { class: "mono" }, [`${file.status || "M"} ${file.path}`]),
        el("span", { class: "field-hint" }, [stats || "—"]),
      ]));
    }
    return el("section", { class: "dispatch-run-changes panel-card", "aria-label": "Worktree changes" }, [
      el("h3", {}, ["Branch / worktree changes"]),
      rows.length ? el("div", {}, rows) : el("p", { class: "field-hint" }, ["No detected worktree changes."]),
      commits.length ? el("div", { class: "dispatch-commits" }, commits.map((commit) => el("div", { class: "dispatch-commit-row" }, [
        el("span", { class: "mono" }, [commit.short || String(commit.sha || "").slice(0, 7)]),
        el("span", {}, [commit.subject || ""]),
      ]))) : el("p", { class: "field-hint" }, ["No commits beyond the base commit."]),
    ]);
  }

  function renderResult(detail) {
    const section = el("section", { class: "dispatch-result-review", "aria-label": "Result review" }, [
      el("h3", {}, ["Result review"]),
    ]);
    const result = detail.structured_result;
    const taskForHeader = taskById(detail.task_id) || { id: detail.task_id, title: detail.task_title };
    const chips = el("div", { class: "dispatch-result-chips" }, [
      el("span", { class: `dispatch-chip${detail.decision_status === "adopted" ? " is-green" : ""}` }, [resultStatusText(detail)]),
      result ? el("span", { class: "dispatch-chip" }, [`Proposed field · ${result.target_field}`]) : null,
    ].filter(Boolean));
    section.append(chips);
    const templateField = detail.template_target_field && detail.template_target_field !== result?.target_field
      ? ` (template suggested ${detail.template_target_field})`
      : "";
    section.append(el("p", { class: "field-hint dispatch-result-binding", "data-result-binding": "true" }, [
      `Run ${detail.id} · Task ${taskForHeader.title || detail.task_title || detail.task_id} (${detail.task_id}) · `
      + `Template ${runTemplateLabel(detail)}${templateField} · Contract ${result?.schema || detail.result_schema || "—"}`,
    ]));
    if (!result) {
      section.append(el("p", { class: "field-hint" }, [
        detail.result_issue || "No kanban.result.v1 result found; saved as an ordinary report and not adoptable.",
      ]));
      if (detail.decision_status === "dismissed") {
        section.append(el("p", { class: "dispatch-adoption-target" }, ["Not adopted. The run record was kept; no task field changed."]));
      }
      section.append(el("p", { class: "field-hint" }, ["The ordinary report and Prompt sent are available in the Run detail tab."]));
      return section;
    }
    const task = taskById(detail.task_id) || { id: detail.task_id, title: detail.task_title };
    section.append(el("div", { class: "panel-card white" }, [
      el("h4", {}, ["Summary"]),
      el("p", { class: "dispatch-result-summary" }, [result.summary || ""]),
    ]));
    section.append(el("div", { class: "dispatch-compare" }, [
      el("div", {}, [el("span", { class: "field-hint" }, [`Before · ${result.target_field}`]), el("pre", {}, [result.before ?? ""])]),
      el("div", {}, [el("span", { class: "field-hint" }, [`After · ${result.target_field}`]), el("pre", {}, [result.content || ""])]),
    ]));
    section.append(el("div", { class: "dispatch-result-grid" }, [
      el("div", { class: "panel-card" }, [
        el("h4", {}, ["Evidence"]),
        result.evidence?.length ? el("ul", { class: "dispatch-evidence-list" }, result.evidence.map((item) => el("li", { class: "mono" }, [item])))
          : el("p", { class: "field-hint" }, ["No evidence references provided."]),
      ]),
      el("div", { class: "panel-card" }, [
        el("h4", {}, ["Open questions"]),
        result.open_questions?.length ? el("ul", { class: "dispatch-evidence-list" }, result.open_questions.map((item) => el("li", {}, [item])))
          : el("p", { class: "field-hint" }, ["No open questions."]),
      ]),
    ]));
    const status = detail.decision_status || "pending";
    if (status === "adopted") {
      section.append(el("div", { class: "dispatch-success-banner" }, [
        el("span", {}, [`Updated ${result.target_field} and recorded the change history for ${detail.id}.`]),
      ]));
      const history = el("button", { type: "button", class: "text-button", "data-result-history": "true" }, ["View change history"]);
      history.addEventListener("click", () => { $("dispatch-run-dialog").close(); onTaskHistory(detail.task_id, detail.id); });
      section.append(history);
    } else if (status === "dismissed") {
      section.append(el("p", { class: "dispatch-adoption-target" }, ["Not adopted. The run record was kept; no task field changed."]));
    } else {
      const adoptNote = result.target_field === "description"
        ? "Adopting prepends a dated Agent result record with this run ID above the existing description; the previous text is kept below."
        : "Adopting overwrites only this field; nothing changes until you confirm.";
      const target = el("p", { class: "dispatch-adoption-target", "data-adoption-target": "true", role: "status" }, [
        `${adoptionTarget(task, result.target_field)}. ${adoptNote}`,
      ]);
      const actions = el("div", { class: "dispatch-result-actions" });
      const adopt = el("button", { type: "button", class: "button primary", "data-result-adopt": "true" }, [`Adopt to ${result.target_field}`]);
      const dismiss = el("button", { type: "button", class: "button quiet", "data-result-dismiss": "true" }, ["Not adopt"]);
      adopt.addEventListener("click", async () => {
        adopt.disabled = true; dismiss.disabled = true;
        showError("dispatch-run-error");
        try {
          await store.mutate(`/api/dispatch/runs/${encodeURIComponent(detail.id)}/adopt`, { method: "POST", body: { result_hash: detail.result_hash } });
          await load(projectId || detail.project_id, true);
          await openRun(detail.id, { view: "review" });
          onChange();
        } catch (error) {
          showError("dispatch-run-error", error.message);
          adopt.disabled = false; dismiss.disabled = false;
        }
      });
      dismiss.addEventListener("click", async () => {
        adopt.disabled = true; dismiss.disabled = true;
        showError("dispatch-run-error");
        try {
          await request(`/api/dispatch/runs/${encodeURIComponent(detail.id)}/dismiss`, { method: "POST", body: {} });
          await load(projectId || detail.project_id, true);
          await openRun(detail.id, { view: "review" });
          onChange();
        } catch (error) {
          showError("dispatch-run-error", error.message);
          adopt.disabled = false; dismiss.disabled = false;
        }
      });
      actions.append(adopt, dismiss);
      section.append(target, actions);
    }
    return section;
  }

  function renderRun(detail, { preserveScroll = false, view = null } = {}) {
    const task = taskById(detail.task_id);
    const canLaunch = inToday(detail.task_id);
    pendingRunView = null;
    $("dispatch-run-new").hidden = !canLaunch;
    const contentNode = $("dispatch-run-content");
    const previousScroll = preserveScroll ? contentNode.scrollTop : 0;
    $("dispatch-run-title").textContent = detail.task_title || task?.title || "Agent run";
    const runPanel = el("section", { class: "dispatch-run-view", "data-run-panel": "run" });
    const reviewPanel = el("section", { class: "dispatch-run-view", "data-run-panel": "review" }, [renderResult(detail)]);
    const runContent = [];
    const badge = runLabel({ ...detail, live_state: detail.live?.state, active: detail.active });
    const agentLabel = `${detail.agent || "—"}${detail.agent_model ? ` · ${detail.agent_model}` : ""}${detail.agent_effort ? ` · ${detail.agent_effort}` : ""}`;
    const rows = [
      ["Task", detail.task_title || task?.title || detail.task_id || "—"],
      ["State", `${badge.label}${detail.state !== "launched" ? ` (${detail.state})` : ""}`],
      ["Template", runTemplateLabel(detail)],
      ["Template field", detail.template_target_field || "—"],
      ["Result field", detail.structured_result?.target_field || "—"],
      ["Decision", decisionLabel(detail)],
      ["Agent", agentLabel],
      ["Run", detail.id],
      ["Started", detail.created_at || "—"],
      ["Updated", detail.updated_at || "—"],
      ["Worktree", detail.worktree_path || "—"],
      ["Branch", detail.branch || "—"],
      ["Base commit", detail.base_commit || "—"],
      ["Orca session", detail.agent_handle || "—"],
      ["Prompt delivery", detail.prompt_outcome || "—"],
    ];
    if (detail.template_id) rows.push(["Template id", detail.template_id]);
    const meta = el("details", { class: "dispatch-run-meta", open: true }, [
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
    const promptDetails = el("details", { class: "dispatch-prompt-details" }, [
      el("summary", {}, ["Prompt sent (expand to view)"]),
      detail.prompt ? el("pre", { class: "dispatch-prompt-text", tabindex: "0", "aria-label": "Prompt sent" }, [detail.prompt])
        : el("p", { class: "field-hint" }, ["This legacy run has no saved Prompt."]),
    ]);
    const reportSection = el("section", { class: "dispatch-run-report panel-card white", "aria-label": "Agent report and execution log" }, [
      el("h3", {}, ["Agent report / execution log"]),
    ]);
    if (!detail.live?.available) {
      reportSection.append(el("p", { class: "form-error" }, [detail.live?.error || "The agent conversation is not available from Orca right now."]));
      if (detail.final_message) {
        reportSection.append(el("h4", {}, ["Final output"]));
        reportSection.append(el("div", { class: "dispatch-output", tabindex: "0", "aria-label": "Saved agent output" }, [renderMarkdown(detail.final_message)]));
      }
    } else {
      const messages = (detail.live.entries || []).filter((entry) => entry.kind === "message" && entry.text);
      const lastAssistant = [...messages].reverse().find((entry) => entry.role === "assistant");
      reportSection.append(el("h4", {}, ["Final output"]));
      reportSection.append(el("div", { class: "dispatch-output", tabindex: "0", "aria-label": "Latest agent output" }, [renderMarkdown(lastAssistant?.text || detail.final_message || "No agent message yet.")]));
      if (messages.length > 1) {
        reportSection.append(el("details", { class: "dispatch-conversation" }, [
          el("summary", {}, [`Conversation log (${messages.length} messages)`]),
          ...messages.map((entry) => el("div", { class: "dispatch-message" }, [
            el("strong", {}, [entry.role === "assistant" ? "Agent" : "Prompt"]),
            el("div", { class: "dispatch-message-body" }, [renderMarkdown(entry.text)]),
          ])),
        ]));
      }
    }
    runContent.push(
      renderRunHistory(detail),
      meta,
      renderChanges(detail),
      promptDetails,
      reportSection,
      canLaunch ? null : el("p", { class: "field-hint dispatch-run-today-hint" }, ["Move this task to Today Focus to launch a new Agent run."]),
    );
    if (detail.error) runContent.push(el("p", { class: "form-error" }, [detail.error]));
    if (detail.result_collected_at) runContent.push(el("p", { class: "field-hint" }, [`Result snapshot saved locally at ${detail.result_collected_at}.`]));
    runPanel.append(...runContent.filter(Boolean));
    contentNode.replaceChildren(runPanel, reviewPanel);
    const applyView = (next) => {
      const selected = next === "review" ? "review" : "run";
      runPanel.hidden = selected !== "run";
      reviewPanel.hidden = selected !== "review";
      setActiveAgentTab($("dispatch-run-dialog"), selected);
      contentNode.scrollTop = 0;
    };
    currentViewSetter = applyView;
    applyView(view || "run");
    contentNode.scrollTop = preserveScroll ? previousScroll : 0;
  }

  function openAgent(taskId) {
    const run = watch(taskId);
    if (run) openRun(run.id);
    else openLaunch(taskId);
  }

  function bind() {
    const form = $("dispatch-form");
    $("dispatch-dialog").addEventListener("close", () => {
      if ($("dispatch-dialog").open) return;
      clearTimeout(prepareTimer);
      prepareSequence += 1;
      launchSequence += 1;
      currentTaskId = null;
    });
    const onInput = (event) => {
      if (formBusy()) return;
      if (!event.target.closest("[data-dispatch-field]")) return;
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
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.dataset.busy === "true") return;
      if (!dispatchApprovalReady(currentPlan, frozenDraft, draft(), composing)) { invalidatePlan(); return; }
      const plan = currentPlan;
      clearTimeout(prepareTimer);
      form.dataset.busy = "true";
      const controls = [...form.querySelectorAll("input, textarea, select")];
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
        openRun(result.run.id, { fallbackRun: result.run, view: "run" });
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
    $("dispatch-manage-templates").addEventListener("click", () => { onOpenTemplates(); });
    for (const dialog of [$("dispatch-dialog"), $("dispatch-run-dialog")]) {
      for (const button of dialog.querySelectorAll("[data-agent-tab]")) {
        button.addEventListener("click", () => {
          const tab = button.dataset.agentTab;
          try {
            if (tab === "templates") onOpenTemplates();
            else openFlowTab(tab);
          } catch (error) {
            showError(dialog.id === "dispatch-dialog" ? "dispatch-error" : "dispatch-run-error", error.message);
          }
        });
      }
    }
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
    openFlowTab,
    syncTemplateConfig,
  };
}
