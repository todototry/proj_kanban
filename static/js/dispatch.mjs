import { api } from "./api.mjs";
import { el, openDialog, showError } from "./ui.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { todayTaskIds, fieldName, stageName } from "./workflow.mjs";
import { runTemplateLabel, adoptionTarget, adoptionPath, decisionLabel, decisionTone, resultStatusText } from "./agent-run.mjs";
import { renderLaunchPrompt, stageLabel } from "./agent-templates.mjs";
import { setActiveAgentTab } from "./agent-tabs.mjs";
import {
  formatRunTime, runIsActive, runTemplateName, runDecisionStatus, runReviewStatus,
  decisionCounts, decisionCountsText, artifactKinds, timelineItems, timelineItemText,
  latestPendingRun, latestRun,
} from "./agent-history.mjs";
import { openArtifactDetail } from "./artifact-detail.mjs";

const $ = (id) => document.getElementById(id);
const STAGE_ORDER = ["backlog", "defining", "in_progress", "blocked", "delivering", "specialist"];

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

function badge(text, tone = "") {
  return el("span", { class: `badge${tone ? ` ${tone}` : ""}` }, [text]);
}

function proposalList(result) {
  if (!result) return [];
  if (Array.isArray(result.field_proposals)) return result.field_proposals;
  if (result.target_field) {
    return [{ field: result.target_field, content: result.content || "", reason: "", evidence: result.evidence || [], before: result.before || "" }];
  }
  return [];
}

function artifactList(result) {
  if (!result) return [];
  return Array.isArray(result.artifacts) ? result.artifacts : [];
}

function metricPills(metrics) {
  if (!Array.isArray(metrics) || !metrics.length) return el("span", { class: "muted" }, ["—"]);
  return el("div", { class: "metrics" }, metrics.map((metric) => el("span", { class: "metric" }, [
    `${metric.name} = ${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`,
  ])));
}

export function createDispatch({ store, request = api, onChange = () => {}, onOpenSettings = () => {}, onOpenTemplates = () => {}, onOpenTask = () => {}, onTaskHistory = () => {} }) {
  let projectId = null;
  let loadedProject = null;
  let runs = [];
  let sequence = 0;
  let pollTimer = null;
  let optionsData = null;
  let currentTaskId = null;
  let currentInboxItemId = null;
  let currentPlan = null;
  let prepareSequence = 0;
  let prepareTimer = null;
  let currentDetail = null;
  let runOpenSequence = 0;
  let templateId = null;
  let blankTemplate = false;
  let promptFooter = "";
  let lastTaskId = null;
  let lastRunId = null;
  let pendingRunView = null;
  let currentViewSetter = null;
  let frozenDraft = null;
  let composing = false;
  let launchSequence = 0;
  let historyOpen = false;
  let historyTab = "runs";
  let currentFocus = null;
  let currentRunView = "run";
  let reviewRerender = () => {};
  const historyPrefs = new Map();
  const historyEventsCache = new Map();
  const reviewSelections = new Map();

  const taskById = (id) => store.state?.projects?.flatMap((project) => project.tasks || []).find((task) => task.id === id) || null;
  const taskProject = (taskId) => store.state?.projects?.find((project) => (project.tasks || []).some((task) => task.id === taskId)) || null;
  const inToday = (taskId) => {
    const project = taskProject(taskId);
    return Boolean(project && todayTaskIds(project).has(taskId));
  };
  const runsFor = (taskId) => runs.filter((run) => run.task_id === taskId);

  function watch(taskId) {
    const forTask = runsFor(taskId);
    const run = forTask.find((item) => item.active) || forTask[0] || null;
    if (!run) return null;
    const pending = forTask.filter((item) => runDecisionStatus(item) === "pending").length;
    return { ...run, runCount: forTask.length, pendingCount: pending };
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
    const wasActive = new Set(runs.filter((run) => run.active).map((run) => run.id));
    try {
      const data = await request(`/api/dispatch/runs?project_id=${encodeURIComponent(nextProject)}`);
      if (mine !== sequence || projectId !== nextProject) return;
      runs = data.runs || [];
    } catch (error) {
      if (mine !== sequence) return;
      runs = [];
    }
    onChange();
    renderHistoryDocks();
    schedulePoll();
    if (currentDetail?.id && currentDetail.active) {
      const updated = runs.find((run) => run.id === currentDetail.id);
      if (updated && !wasActive.has(updated.id)) {
        // list may still be live; only refresh detail when it is no longer active
      }
    }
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

  function selectedTemplate() {
    return (optionsData?.templates || []).find((item) => item.id === templateId) || null;
  }

  function sortedTemplates() {
    return [...(optionsData?.templates || [])].sort((a, b) => {
      const ai = STAGE_ORDER.indexOf(a.stage);
      const bi = STAGE_ORDER.indexOf(b.stage);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
  }

  function renderTemplateTabs() {
    const host = $("dispatch-template-tabs");
    if (!host || !optionsData) return;
    const entries = [
      { id: "__blank__", label: "Blank", blank: true, stage: null, target_fields: [], expected_artifacts: [] },
      ...sortedTemplates(),
      { id: "", label: "None", stage: null, target_fields: [], expected_artifacts: [] },
    ];
    const taskStatus = optionsData.task_status || taskById(currentTaskId)?.status || "";
    const buttons = entries.map((item) => {
      const active = item.blank
        ? blankTemplate
        : !blankTemplate && (item.id ? templateId === item.id : templateId === null);
      const star = !item.blank && item.stage && item.stage === taskStatus ? " ★" : "";
      const small = item.blank
        ? "Temporary query"
        : item.id
          ? `${stageLabel(item.stage)} · ${(item.target_fields || []).length} fields · ${(item.expected_artifacts || []).length} artifacts`
          : "Free prompt";
      const button = el("button", {
        type: "button",
        class: "template-tab",
        role: "tab",
        "data-template-id": item.id,
        "aria-selected": String(active),
      }, [el("span", {}, [`${item.label || item.id || "None"}${star}`]), el("small", {}, [small])]);
      button.addEventListener("click", () => {
        if (formBusy()) return;
        blankTemplate = Boolean(item.blank);
        templateId = item.blank ? null : (item.id || null);
        renderTemplateTabs();
        renderTemplateInfo();
        applyTemplate();
        invalidatePlan();
      });
      return button;
    });
    host.replaceChildren(...buttons);
  }

  function renderTemplateInfo() {
    const host = $("dispatch-template-info");
    if (!host) return;
    const template = selectedTemplate();
    const task = taskById(currentTaskId) || {};
    const taskStatus = task.status || optionsData?.task_status || "";
    if (blankTemplate) {
      host.replaceChildren(el("div", { class: "template-info-card blank-query-card" }, [
        el("strong", {}, ["Blank temporary query"]),
        el("p", {}, ["Complete prompt starts empty and is sent exactly as typed — no template, task snapshot, output contract or footer is injected."]),
        el("p", { class: "field-hint" }, ["Launch still prepares/reuses this task's worktree and branch; check Branch / Worktree in the Prepared plan before approving."]),
      ]));
      return;
    }
    if (!template) {
      host.replaceChildren(el("div", { class: "template-info-card muted" }, [
        el("p", { class: "field-hint" }, ["None selected — the task snapshot is prefilled and fully editable."]),
      ]));
      return;
    }
    const fields = template.target_fields || [];
    const expected = template.expected_artifacts || [];
    const left = el("div", { class: "template-info-card tinted" }, [
      el("div", { class: "template-info-head" }, [
        el("strong", {}, [template.label]),
        badge(stageLabel(template.stage), "green"),
      ]),
      el("p", {}, [el("strong", {}, ["阶段目标："]), template.objective || ""]),
      el("p", { class: "field-hint" }, [template.hint || ""]),
      el("div", { class: "template-info-group" }, [
        el("span", { class: "eyebrow" }, ["target_fields（期望返回，不限制额外建议）"]),
        el("div", { class: "chips" }, fields.map((field) => el("span", { class: "chip field" }, [field]))),
      ]),
      el("div", { class: "template-info-group" }, [
        el("span", { class: "eyebrow" }, ["expected_artifacts"]),
        el("div", { class: "chips" }, expected.length ? expected.map((kind) => el("span", { class: "chip artifact" }, [kind])) : [el("span", { class: "field-hint" }, ["—"])]),
      ]),
      el("p", { class: "field-hint" }, ["可额外返回其他字段建议或 open questions；不匹配 stage 也不阻断 launch。"]),
    ]);
    const recent = optionsData?.recent_artifacts || [];
    const right = el("div", { class: "template-task-card" }, [
      el("span", { class: "eyebrow" }, ["任务快照（启动时冻结，用于 before 对比）"]),
      el("div", { class: "template-status-line" }, [
        badge(`status: ${taskStatus || "—"}`, "green"),
        badge(`priority: ${task.priority != null ? ["Very high", "High", "Medium", "Low"][Number(task.priority)] || task.priority : "—"}`),
      ]),
      el("pre", { class: "template-snapshot" }, [optionsData?.task_snapshot || ""]),
      el("p", { class: "field-hint template-recent-artifacts" }, [
        `近期 artifacts 摘要：${recent.length ? recent.map((item) => `${item.kind}${item.subtype ? `/${item.subtype}` : ""} · ${item.label}`).join("；") : "暂无"}`,
      ]),
    ]);
    host.replaceChildren(left, right);
  }

  function applyTemplate() {
    if (!optionsData) return;
    if (blankTemplate) {
      $("dispatch-prompt-body").value = "";
      $("dispatch-template-hint").textContent = "Blank temporary query — type anything. Nothing is prefilled; Launch still uses this task's worktree and branch.";
      return;
    }
    const template = selectedTemplate();
    $("dispatch-prompt-body").value = renderLaunchPrompt(optionsData.task_snapshot || "", template, promptFooter);
    $("dispatch-template-hint").textContent = template?.hint || "None selected — the task snapshot is prefilled and fully editable.";
  }

  function syncFooterInPrompt(previousFooter, nextFooter) {
    const area = $("dispatch-prompt-body");
    if (!area || blankTemplate) return;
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
      ["Template id", plan.template_id || "—"],
      ["Stage", plan.template_stage ? `${plan.template_stage} (recommended grouping only)` : "—"],
      ["Objective", plan.template_objective || "—"],
      ["Target fields", (plan.target_fields || []).join(", ") || "—"],
      ["Expected artifacts", (plan.expected_artifacts || []).join(", ") || "—"],
      ["Task context", `${plan.context?.task?.title || ""}${plan.context?.task?.status ? ` · ${plan.context.task.status}` : ""}`],
      ["Repository", plan.target?.path || ""],
      ["Worktree", plan.worktree_path || ""],
      ["Branch", plan.branch || ""],
      ["Base", `${String(plan.base_ref || "").replace(/^refs\/(?:heads|remotes)\//, "") || "—"} @ ${(plan.base_commit || "").slice(0, 12)}`],
      ["Agent", `${plan.agent?.id || ""}${plan.agent?.model ? ` · ${plan.agent.model}` : ""}${plan.agent?.effort ? ` · ${plan.agent.effort}` : ""}`],
      ["Prompt hash", plan.prompt_hash || "—"],
      ["Input hash", plan.input_hash || "—"],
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
    if (blankTemplate && !fields.namedItem("prompt").value.trim()) {
      clearPlan("Type a prompt for this blank temporary query.");
      showError("dispatch-error");
      return;
    }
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
      if (templateId && !(optionsData.templates || []).some((item) => item.id === templateId)) templateId = null;
      renderTemplateTabs();
      renderTemplateInfo();
      invalidatePlan();
    }
  }

  function agentDialogOpen() {
    return $("dispatch-dialog").open || $("dispatch-run-dialog").open;
  }

  function activeDialogTask() {
    return currentTaskId || currentDetail?.task_id || lastTaskId || null;
  }

  function persistHistoryPref(taskId) {
    if (!taskId) return;
    historyPrefs.set(taskId, { open: historyOpen, tab: historyTab });
  }

  function setHistoryOpen(next, taskId = activeDialogTask()) {
    historyOpen = Boolean(next);
    if (taskId) persistHistoryPref(taskId);
    for (const dialog of [$("dispatch-dialog"), $("dispatch-run-dialog")]) {
      dialog.classList.toggle("history-open", historyOpen);
    }
    renderHistoryDocks();
    if (historyOpen && taskId) loadHistoryEvents(taskId);
  }

  function toggleHistory() {
    const taskId = activeDialogTask();
    if (!taskId) return;
    setHistoryOpen(!historyOpen, taskId);
  }

  function setHistoryTab(tab, taskId = activeDialogTask()) {
    historyTab = tab === "timeline" ? "timeline" : "runs";
    if (taskId) persistHistoryPref(taskId);
    renderHistoryDocks();
  }

  async function loadHistoryEvents(taskId) {
    if (!taskId || !store?.history) return;
    try {
      const events = await store.history({ entity_type: "task", entity_id: taskId });
      historyEventsCache.set(taskId, events || []);
      if (activeDialogTask() === taskId) renderHistoryDocks();
    } catch {
      historyEventsCache.set(taskId, []);
      if (activeDialogTask() === taskId) renderHistoryDocks();
    }
  }

  function refreshTimelineEvents(taskId) {
    if (!taskId) return;
    historyEventsCache.delete(taskId);
    if (historyOpen && activeDialogTask() === taskId) loadHistoryEvents(taskId);
  }

  function openRunFromHistory(runId, focus = {}) {
    if (!runId) return;
    openRun(runId, { view: "review", focusField: focus.focusField || null, focusArtifact: focus.focusArtifact || null });
  }

  function renderHistoryDocks() {
    const taskId = activeDialogTask();
    const task = taskById(taskId);
    const taskRuns = taskId ? runsFor(taskId) : [];
    const taskStatus = task?.status || "";
    const isDialogOpen = agentDialogOpen();
    for (const dialog of [$("dispatch-dialog"), $("dispatch-run-dialog")]) {
      dialog.classList.toggle("history-open", historyOpen && dialog.open);
      for (const toggle of dialog.querySelectorAll("[data-history-toggle]")) {
        const pending = taskRuns.filter((run) => runDecisionStatus(run) === "pending").length;
        const label = `History & runs for ${task?.title || "task"} · ${taskRuns.length} runs${pending ? ` · ${pending} pending` : ""}`;
        toggle.setAttribute("aria-expanded", String(historyOpen));
        toggle.setAttribute("aria-label", label);
        toggle.title = label;
        const count = toggle.querySelector("[data-history-count]");
        if (count) count.textContent = String(taskRuns.length);
        toggle.classList.toggle("is-active", historyOpen);
      }
      const dock = dialog.querySelector("[data-history-dock]");
      if (!dock) continue;
      dock.hidden = !(historyOpen && dialog.open);
      if (dock.hidden) continue;
      const titleNode = dock.querySelector("[data-history-title]");
      if (titleNode) { titleNode.textContent = task?.title || currentDetail?.task_title || taskId || "Task"; titleNode.title = task?.title || ""; }
      const statusNode = dock.querySelector("[data-history-status]");
      if (statusNode) statusNode.textContent = stageName(taskStatus) || "—";
      const idNode = dock.querySelector("[data-history-task-id]");
      if (idNode) idNode.textContent = taskId || "";
      const runsTab = dock.querySelector('[data-history-tab="runs"]');
      const timelineTab = dock.querySelector('[data-history-tab="timeline"]');
      if (runsTab) {
        runsTab.textContent = `Agent runs (${taskRuns.length})`;
        runsTab.setAttribute("aria-selected", String(historyTab === "runs"));
      }
      if (timelineTab) timelineTab.setAttribute("aria-selected", String(historyTab === "timeline"));
      const body = dock.querySelector("[data-history-body]");
      if (!body) continue;
      if (historyTab === "timeline") {
        const items = timelineItems(taskRuns, historyEventsCache.get(taskId) || []);
        if (!items.length) {
          body.replaceChildren(el("div", { class: "history-empty" }, ["No agent runs yet. Launch an agent to get started."]));
        } else {
          body.replaceChildren(el("p", { class: "field-hint" }, ["Task-level History: newest first. Click a run to replay its Result review."]),
            el("div", { class: "timeline-panel" }, items.map((item) => {
              const run = item.run || taskRuns.find((candidate) => candidate.id === item.runId);
              const runTone = { run_launched: "blue", run_finished: "green", run_dismissed: "gray", field_changed: "green", artifact_adopted: "artifact" }[item.type] || "gray";
              const badgeText = item.type === "run_launched" ? "run" : item.type === "run_finished" ? "finished" : item.type === "run_dismissed" ? "decision" : item.type === "field_changed" ? "field" : "artifact";
              const text = timelineItemText(item);
              const content = el("div", {
                class: `timeline-item-content${item.runId ? " has-run" : ""}`,
                role: item.runId ? "button" : null,
                tabindex: item.runId ? "0" : null,
              }, [
                el("span", { class: `badge ${runTone}` }, [badgeText]), " ",
                el("span", {}, [text]),
                item.runId ? el("button", {
                  type: "button", class: "link mono timeline-run-link", "data-open-run": item.runId,
                  title: "Open result review",
                }, [item.runId]) : null,
                (item.evidence || []).length ? el("div", { class: "evidence timeline-evidence", "aria-label": "Evidence" }, item.evidence.map((text) => el("code", {}, [text]))) : null,
                run ? el("div", { class: "field-hint" }, [`${runTemplateName(run)}${run.template_stage ? ` · ${run.template_stage}` : ""}`]) : null,
              ]);
              const activate = () => {
                if (!item.runId) return;
                openRunFromHistory(item.runId, {
                  focusField: item.type === "field_changed" ? item.field : null,
                  focusArtifact: item.type === "artifact_adopted" ? item.artifact?.id : null,
                });
              };
              content.querySelector("[data-open-run]")?.addEventListener("click", (event) => { event.stopPropagation(); activate(); });
              if (item.runId) {
                content.addEventListener("click", activate);
                content.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } });
              }
              return el("div", { class: "timeline-item" }, [
                el("time", {}, [formatRunTime(item.time)]),
                content,
              ]);
            })));
        }
      } else if (!taskRuns.length) {
        body.replaceChildren(el("div", { class: "history-empty" }, ["No agent runs yet. Launch an agent to get started."]));
      } else {
        body.replaceChildren(el("p", { class: "field-hint" }, ["Task-level Agent runs. Click any run to replay its Result review."]),
          ...taskRuns.map((run) => {
            const review = runReviewStatus(run);
            const counts = decisionCounts(run);
            const kinds = artifactKinds(run);
            const active = currentDetail?.id === run.id || currentTaskId && lastRunId === run.id;
            const row = el("button", {
              type: "button", class: "run-row", "data-open-run": run.id,
              "aria-current": active ? "true" : "false",
              disabled: runIsActive(run) || undefined,
              title: runIsActive(run) ? "Run is still in progress" : `Open ${run.id} Result review`,
            }, [
              el("div", { class: "run-top" }, [
                el("strong", {}, [runTemplateName(run)]),
                run.template_stage ? badge(run.template_stage) : null,
                badge(review.label, review.tone),
              ].filter(Boolean)),
              el("div", { class: "run-meta" }, [
                el("span", { class: "mono" }, [run.id]), " · ", el("span", {}, [formatRunTime(run.created_at || run.updated_at || run.result_collected_at)]),
              ]),
              el("div", { class: "run-meta" }, [decisionCountsText(run)]),
              el("div", { class: "run-meta" }, [
                `Result review ${runDecisionStatus(run) === "pending" ? "待处理" : "已决策"} · ${counts.artifactsTotal} artifacts (${kinds.join(", ") || "—"})`,
              ]),
            ]);
            if (!runIsActive(run)) row.addEventListener("click", () => openRunFromHistory(run.id));
            return row;
          }));
      }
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

  function openLaunch(taskId, options = {}) {
    const incoming = options.preparedPlan && typeof options.preparedPlan === "object" ? options.preparedPlan : null;
    const launch = ++launchSequence;
    currentInboxItemId = options.inboxItemId || null;
    const task = taskById(taskId);
    if (!task) return;
    if (!inToday(taskId)) throw new Error("Move this task to Today Focus before launching an agent.");
    currentTaskId = taskId;
    lastTaskId = taskId;
    optionsData = null;
    currentPlan = null;
    templateId = null;
    blankTemplate = false;
    promptFooter = "";
    frozenDraft = null;
    composing = false;
    const prefs = historyPrefs.get(taskId);
    historyOpen = prefs?.open ?? false;
    historyTab = prefs?.tab || "runs";
    setActiveAgentTab($("dispatch-dialog"), "launch");
    prepareSequence += 1;
    clearTimeout(prepareTimer);
    const form = $("dispatch-form");
    form.reset();
    $("dispatch-prompt-body").value = "";
    $("dispatch-prompt-body").disabled = true;
    $("dispatch-template-hint").textContent = "";
    $("dispatch-template-tabs").replaceChildren();
    if ($("dispatch-template-info")) $("dispatch-template-info").replaceChildren();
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
    renderHistoryDocks();
    request(`/api/tasks/${encodeURIComponent(taskId)}/dispatch/options`).then(async (data) => {
      if (currentTaskId !== taskId || launch !== launchSequence) return;
      optionsData = data;
      promptFooter = data.prompt_footer || "";
      $("dispatch-prompt-body").disabled = false;
      if (data.task_hints?.length) {
        $("dispatch-task-hints").textContent = data.task_hints.join(" ");
        $("dispatch-task-hints").hidden = false;
      }
      const recommended = data.template_recommendation
        || (data.templates || []).find((item) => item.stage === data.task_status)?.id
        || null;
      templateId = recommended;
      renderTemplateTabs();
      renderTemplateInfo();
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
      if (incoming) {
        templateId = incoming.template_id || null;
        blankTemplate = false;
        promptFooter = incoming.prompt_footer ?? data.prompt_footer ?? "";
        renderTemplateTabs();
        renderTemplateInfo();
        const fields = form.elements;
        const repoSelect = fields.namedItem("repo");
        if (incoming.target?.key && [...repoSelect.options].some((option) => option.value === incoming.target.key)) repoSelect.value = incoming.target.key;
        const agentSelect = fields.namedItem("agent");
        if (incoming.agent?.id && [...agentSelect.options].some((option) => option.value === incoming.agent.id)) agentSelect.value = incoming.agent.id;
        fields.namedItem("model").value = incoming.agent?.model || "";
        fields.namedItem("effort").value = incoming.agent?.effort || "";
        fields.namedItem("name").value = incoming.name || fields.namedItem("name").value;
        fields.namedItem("prompt").value = incoming.prompt || "";
        currentPlan = incoming;
        frozenDraft = JSON.stringify(draft());
        $("dispatch-plan-status").textContent = "Prepared plan ready.";
        renderPlan(incoming);
        setApproving(false);
        openDialog("dispatch-dialog");
        renderHistoryDocks();
        if (historyOpen) loadHistoryEvents(taskId);
        return;
      }
      openDialog("dispatch-dialog");
      renderHistoryDocks();
      if (historyOpen) loadHistoryEvents(taskId);
      await prepareCurrent();
    }).catch((error) => {
      if (currentTaskId !== taskId || launch !== launchSequence) return;
      $("dispatch-plan-status").textContent = "";
      showError("dispatch-error", error.message);
      openDialog("dispatch-dialog");
    });
  }

  async function openHistory(taskId, options = {}) {
    if (!taskId) return;
    if (agentDialogOpen() && activeDialogTask() === taskId) {
      toggleHistory();
      return;
    }
    const project = taskProject(taskId);
    if (!project) throw new Error("Task no longer exists on the board.");
    if (projectId !== project.id || loadedProject !== project.id) {
      await load(project.id, true);
    } else if (!runs.length) {
      await load(project.id, true);
    }
    const prefs = historyPrefs.get(taskId);
    historyOpen = true;
    historyTab = prefs?.tab || "runs";
    persistHistoryPref(taskId);
    const latest = latestRun(runsFor(taskId));
    if (latest) {
      const view = runIsActive(latest) ? "run" : "review";
      await openRun(latest.id, { view, historyOpen: true });
    } else {
      openLaunch(taskId);
      renderHistoryDocks();
    }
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
    if (options.historyOpen !== undefined) {
      historyOpen = Boolean(options.historyOpen);
      const prefsTask = options.taskId || currentTaskId || lastTaskId;
      if (prefsTask) persistHistoryPref(prefsTask);
    }
    if (options.focusField || options.focusArtifact) {
      currentFocus = { runId, field: options.focusField || null, artifact: options.focusArtifact || null };
    } else if (currentFocus?.runId !== runId) {
      currentFocus = null;
    }
    try {
      const detail = await request(`/api/dispatch/runs/${encodeURIComponent(runId)}`);
      if (mine !== runOpenSequence) return;
      currentDetail = detail;
      lastRunId = detail.id;
      if (detail.task_id) {
        lastTaskId = detail.task_id;
        if (options.taskId) currentTaskId = detail.task_id;
      }
      renderRun(detail, { preserveScroll: previousId === detail.id, view: options.view || pendingRunView, focus: currentFocus });
      if (!runDialog.open) {
        if ($("dispatch-dialog").open) $("dispatch-dialog").close();
        openDialog("dispatch-run-dialog");
      }
      renderHistoryDocks();
      if (historyOpen && detail.task_id) loadHistoryEvents(detail.task_id);
    } catch (error) {
      if (mine !== runOpenSequence) return;
      currentDetail = options.fallbackRun || currentDetail;
      if (alreadyOpen) {
        showError("dispatch-run-error", error.message);
      } else {
        content.replaceChildren(el("p", { class: "form-error" }, [`Could not load this run: ${error.message}`]));
        if ($("dispatch-dialog").open) $("dispatch-dialog").close();
        openDialog("dispatch-run-dialog");
        renderHistoryDocks();
      }
    }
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
    const list = found.length ? found : [{ ...detail, live_state: detail.live?.state }];
    const rows = list.map((run) => {
      const review = runReviewStatus(run.id === detail.id ? detail : run);
      const counts = decisionCounts(run.id === detail.id ? detail : run);
      const kinds = artifactKinds(run.id === detail.id ? detail : run);
      const select = el("button", {
        type: "button",
        class: `dispatch-run-history-item${run.id === detail.id ? " is-current" : ""}`,
        "aria-current": run.id === detail.id ? "true" : null,
        title: `${run.id} · ${runTemplateName(run)} · ${run.worktree_path || run.branch || ""}`,
      }, [
        el("span", { class: "dispatch-run-history-template" }, [runTemplateName(run)]),
        run.template_stage ? badge(run.template_stage) : null,
        badge(review.label, review.tone),
        el("span", { class: "dispatch-run-history-counts" }, [decisionCountsText(run)]),
        kinds.length ? el("span", { class: "dispatch-run-history-kinds" }, [kinds.join(", ")]) : null,
        run.created_at ? el("span", { class: "dispatch-run-history-time" }, [formatRunTime(run.created_at)]) : null,
      ].filter(Boolean));
      select.addEventListener("click", () => openRun(run.id, { view: "review" }));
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

  function ensureReviewSelection(detail, proposals, artifacts) {
    if (reviewSelections.has(detail.id)) return reviewSelections.get(detail.id);
    const targetFields = Array.isArray(detail.target_fields) ? detail.target_fields : [];
    const expected = Array.isArray(detail.expected_artifacts) ? detail.expected_artifacts : [];
    const legacy = detail.structured_result?.schema === "kanban.result.v1";
    const fields = new Set(proposals
      .map((proposal) => proposal.field)
      .filter((field) => targetFields.includes(field) || (legacy && !targetFields.length)));
    const artifactSelection = new Set(artifacts
      .map((artifact, index) => expected.includes(artifact.kind) ? index : -1)
      .filter((index) => index >= 0));
    const selection = { fields, artifacts: artifactSelection };
    reviewSelections.set(detail.id, selection);
    return selection;
  }

  function renderResult(detail) {
    const section = el("section", { class: "dispatch-result-review", "aria-label": "Result review" });
    const result = detail.structured_result;
    const proposals = proposalList(result);
    const artifacts = artifactList(result);
    const status = detail.decision_status || "pending";
    const interactive = status === "pending" && detail.result_adoptable !== false && Boolean(result);
    const readonly = !interactive;
    const decision = detail.decision || null;
    const taskForHeader = taskById(detail.task_id) || { id: detail.task_id, title: detail.task_title };
    const stage = detail.template_stage || null;
    const focus = currentFocus && currentFocus.runId === detail.id ? currentFocus : null;

    section.append(
      el("div", { class: "result-review-head" }, [
        el("div", {}, [
          el("span", { class: "eyebrow" }, [`Result review${readonly ? " · 历史 run（只读回放）" : ""}`]),
          el("h2", {}, [readonly ? "已决策的 Result review" : "按字段 / 产物多选采纳"]),
          el("p", { class: "field-hint" }, ["Template 建议字段 ≠ Agent 返回字段 ≠ 最终采纳字段。"]),
        ]),
        badge(status === "adopted" ? "Adopted" : status === "partially_adopted" ? "Partially adopted" : status === "dismissed" ? "Dismissed" : "Pending",
          status === "adopted" ? "green" : status === "partially_adopted" ? "amber" : "gray"),
      ]),
    );

    const infoBadges = el("div", { class: "result-binding-badges" }, [
      badge(`Run ID: ${detail.id}`),
      badge(`Task: ${taskForHeader.title || detail.task_title || detail.task_id} · ${detail.task_id}`),
      badge(`Template: ${runTemplateLabel(detail)}${stage ? ` · stage ${stage}` : ""}`),
      badge(`Contract: ${result?.schema || detail.result_schema || "—"}`),
      badge(`Decision: ${status}`),
    ]);
    const infoPanel = el("div", { class: "panel result-info-panel" }, [
      infoBadges,
      result ? el("p", { class: "dispatch-result-summary" }, [result.summary || ""]) : null,
      result?.open_questions?.length ? el("div", { class: "result-open-questions" }, [
        el("span", { class: "field-hint" }, ["Open questions："]),
        ...result.open_questions.map((question) => el("span", { class: "chip" }, [question])),
      ]) : null,
    ].filter(Boolean));
    section.append(infoPanel);

    if (!result) {
      section.append(el("p", { class: "field-hint result-issue" }, [
        detail.result_issue || "No adoptable kanban.result.v2 result found; saved as an ordinary report and not adoptable.",
      ]));
      if (status === "dismissed") {
        section.append(el("p", { class: "dispatch-adoption-target" }, ["Not adopted. The run record was kept; no task field changed."]));
      }
      section.append(el("p", { class: "field-hint" }, ["The ordinary report and Prompt sent are available in the Run detail tab."]));
      return section;
    }

    const selection = interactive ? ensureReviewSelection(detail, proposals, artifacts) : null;
    const targetFields = Array.isArray(detail.target_fields) ? detail.target_fields : [];
    const expectedArtifacts = Array.isArray(detail.expected_artifacts) ? detail.expected_artifacts : [];
    const rerender = () => { if (typeof reviewRerender === "function") reviewRerender(); };
    const conflictFields = [];
    if (decision && decision.fields) {
      for (const [field, entry] of Object.entries(decision.fields)) if (entry?.status === "conflict") conflictFields.push(field);
    }
    if (detail.result_hash && detail.decision?.result_hash && detail.decision.result_hash !== detail.result_hash && status !== "pending") {
      // result changed after decision; keep visible via hash in decision JSON only.
    }

    const proposalsHost = el("div", { class: "proposal-list" }, proposals.map((proposal) => {
      const field = proposal.field;
      const fieldDecision = decision?.fields?.[field];
      const conflict = fieldDecision?.status === "conflict";
      const selected = readonly ? fieldDecision?.status === "adopted" : selection.fields.has(field);
      const isTarget = targetFields.includes(field);
      const cardClasses = ["proposal", selected ? "selected" : "", readonly && fieldDecision?.status === "adopted" ? "decided-adopted" : "",
        readonly && fieldDecision && fieldDecision.status !== "adopted" ? "decided-dismissed" : "", conflict ? "conflict" : "",
        focus?.field === field ? "is-focus" : ""].filter(Boolean).join(" ");
      const checkbox = el("input", {
        type: "checkbox", "data-field-check": field, checked: selected, disabled: readonly,
        "aria-label": `采纳字段 ${field}`,
      });
      checkbox.addEventListener("change", () => {
        if (!selection) return;
        if (checkbox.checked) selection.fields.add(field); else selection.fields.delete(field);
        rerender();
      });
      const head = el("div", { class: "proposal-head" }, [
        checkbox,
        el("span", { class: "chip field" }, [field]),
        isTarget ? badge("target_field", "green") : badge("额外建议 · 默认不选"),
        field === "description" ? badge("追加到 description 顶部（保留旧内容）", "blue") : badge("替换字段值"),
        readonly && fieldDecision ? badge(fieldDecision.status, fieldDecision.status === "adopted" ? "green" : fieldDecision.status === "conflict" ? "red" : "gray") : null,
        conflict ? badge("冲突：launch 后已被修改", "red") : null,
      ].filter(Boolean));
      const body = el("div", { class: "proposal-body" }, [
        el("div", { class: "text-box before" }, [
          el("span", { class: "label" }, ["Before · 启动时服务端快照"]),
          proposal.before?.trim?.() ? proposal.before : (proposal.before || "（空）"),
        ]),
        el("div", { class: "text-box after" }, [
          el("span", { class: "label" }, ["After · proposal.content"]),
          proposal.content || "",
        ]),
      ]);
      return el("div", { class: cardClasses, "data-proposal": field, "data-focus": focus?.field === field ? "true" : null }, [
        head,
        el("p", { class: "proposal-reason" }, [el("span", { class: "muted" }, ["Reason · "]), proposal.reason || ""]),
        body,
        (proposal.evidence || []).length ? el("div", { class: "evidence" }, proposal.evidence.map((item) => el("code", {}, [item]))) : null,
      ].filter(Boolean));
    }));
    section.append(el("div", { class: "section-heading" }, [el("h3", {}, [`Field proposals (${proposals.length})`])]));
    section.append(proposalsHost);

    const artifactRows = artifacts.map((artifact, index) => {
      const artifactDecision = decision?.artifacts?.[String(index)];
      const conflict = false;
      const selected = readonly ? artifactDecision?.status === "adopted" : selection.artifacts.has(index);
      const expected = expectedArtifacts.includes(artifact.kind);
      const checkbox = el("input", {
        type: "checkbox", "data-artifact-check": index, checked: selected, disabled: readonly,
        "aria-label": `采纳产物 ${artifact.label}`,
      });
      checkbox.addEventListener("change", () => {
        if (!selection) return;
        if (checkbox.checked) selection.artifacts.add(index); else selection.artifacts.delete(index);
        rerender();
      });
      const artifactForPopover = {
        ...artifact,
        id: `artifact_${detail.id}_${index}`,
        run_id: detail.id,
        template_id: detail.template_id,
        adopted_at: artifactDecision?.at || null,
        source: "agent_result",
      };
      const detailButton = el("button", { type: "button", class: "link artifact-detail-trigger", "data-artifact-detail": index }, [artifact.label || artifact.kind]);
      detailButton.addEventListener("click", (event) => {
        event.stopPropagation();
        openArtifactDetail(artifactForPopover, {
          taskId: detail.task_id, runId: detail.id, anchor: detailButton,
          onOpenRun: (sourceRunId) => openRun(sourceRunId, { view: "review", historyOpen: true, focusArtifact: artifactForPopover.id }),
        });
      });
      const focusId = focus?.artifact && (String(focus.artifact) === artifactForPopover.id || String(focus.artifact) === String(index));
      const row = el("tr", {
        "data-artifact": index,
        class: [focusId ? "is-focus" : "", readonly && artifactDecision?.status === "adopted" ? "is-adopted" : ""].filter(Boolean).join(" "),
      }, [
        el("td", { class: "c" }, [checkbox]),
        el("td", {}, [
          el("span", { class: "chip artifact" }, [`${artifact.kind}${artifact.subtype ? ` / ${artifact.subtype}` : ""}`]),
          el("div", { class: "field-hint artifact-kind-hint" }, [expected ? "预期 kind" : "额外产物"]),
          readonly && artifactDecision ? el("div", {}, [badge(artifactDecision.status, artifactDecision.status === "adopted" ? "green" : "gray")]) : null,
        ].filter(Boolean)),
        el("td", {}, [detailButton, el("div", { class: "muted artifact-summary" }, [artifact.summary || ""])]),
        el("td", { class: "mono artifact-location-cell" }, [artifact.location || "—"]),
        el("td", {}, [metricPills(artifact.metrics)]),
      ]);
      row.addEventListener("click", (event) => {
        if (event.target.closest("input")) return;
        openArtifactDetail(artifactForPopover, {
          taskId: detail.task_id, runId: detail.id, anchor: row,
          onOpenRun: (sourceRunId) => openRun(sourceRunId, { view: "review", historyOpen: true, focusArtifact: artifactForPopover.id }),
        });
      });
      return row;
    });
    const artifactsSection = el("div", { class: "artifacts-section" }, [
      el("div", { class: "section-heading" }, [el("h3", {}, [`Artifacts / Numbers (${artifacts.length})`])]),
      el("p", { class: "field-hint" }, ["未勾选的 artifacts 仍保留在 Run detail 中，不丢失；勾选的会保存到 runs/<project_id>/<run_id>/<target_key>/artifacts.json，并在 task history 记录 provenance。kind 固定小词表，subtype 为建议细分；未知 kind 归入 other 并保留 raw_kind。"]),
      artifacts.length ? el("div", { class: "artifact-table-wrap" }, [
        el("table", { class: "artifact-table" }, [
          el("thead", {}, [el("tr", {}, ["", "Kind / subtype", "Label / Summary", "Location", "Metrics"].map((text) => el("th", { scope: "col" }, [text])))]),
          el("tbody", {}, artifactRows),
        ]),
      ]) : el("p", { class: "field-hint" }, ["No artifacts returned."]),
    ]);
    section.append(artifactsSection);

    if (readonly) {
      const conflictsSummary = conflictFields.length
        ? el("div", { class: "conflict-summary" }, [
          el("p", {}, [`${conflictFields.length} field(s) not adopted: changed since launch`]),
          el("p", { class: "mono" }, [conflictFields.join(", ")]),
          el("p", {}, [`冲突字段未写入，需人工合并：${conflictFields.join(", ")}`]),
        ])
        : null;
      const pending = latestPendingRun(runsFor(detail.task_id));
      const openTask = el("button", { type: "button", class: "button primary", "data-open-task": "true" }, ["查看当前 Task →"]);
      openTask.addEventListener("click", () => onOpenTask(detail.task_id));
      const back = el("button", { type: "button", class: "button secondary", "data-open-latest-pending": "true" }, ["返回最新待审 run"]);
      back.addEventListener("click", () => { if (pending) openRun(pending.id, { view: "review" }); });
      section.append(el("div", { class: "decision-panel panel tinted" }, [
        el("strong", {}, [`Decision recorded${readonly ? "（历史，只读）" : ""}`]),
        el("p", { class: "field-hint" }, ["partial adoption：只写入勾选的字段与产物；其余字段/产物保留在 Run detail，不进入 task。"]),
        conflictsSummary,
        el("pre", { class: "decision-json mono" }, [JSON.stringify(decision || { status }, null, 2)]),
        el("div", { class: "decision-actions" }, [
          openTask,
          readonly && pending ? back : null,
          typeof onTaskHistory === "function" && detail.id ? (() => {
            const historyButton = el("button", { type: "button", class: "button quiet", "data-result-history": "true" }, ["View change history"]);
            historyButton.addEventListener("click", () => { $("dispatch-run-dialog").close(); onTaskHistory(detail.task_id, detail.id); });
            return historyButton;
          })() : null,
        ].filter(Boolean)),
      ].filter(Boolean)));
      return section;
    }

    const selectedFields = selection.fields.size;
    const selectedArtifacts = selection.artifacts.size;
    const selectAll = el("button", { type: "button", class: "button quiet", "data-select-all": "true" }, ["全选"]);
    selectAll.addEventListener("click", () => {
      selection.fields = new Set(proposals.map((proposal) => proposal.field));
      selection.artifacts = new Set(artifacts.map((_, index) => index));
      rerender();
    });
    const dismiss = el("button", { type: "button", class: "button danger", "data-result-dismiss": "true" }, ["Not adopt / Dismiss"]);
    const adopt = el("button", { type: "button", class: "button primary", "data-result-adopt": "true", disabled: selectedFields + selectedArtifacts === 0 }, ["Adopt selected"]);
    dismiss.addEventListener("click", async () => {
      if (!window.confirm("Dismiss this result? The task will not change.")) return;
      adopt.disabled = true; dismiss.disabled = true;
      showError("dispatch-run-error");
      try {
        await request(`/api/dispatch/runs/${encodeURIComponent(detail.id)}/dismiss`, { method: "POST", body: {} });
        refreshTimelineEvents(detail.task_id);
        await load(projectId || detail.project_id, true);
        await openRun(detail.id, { view: "review" });
        onChange();
      } catch (error) {
        showError("dispatch-run-error", error.message);
        adopt.disabled = false; dismiss.disabled = false;
      }
    });
    adopt.addEventListener("click", async () => {
      adopt.disabled = true; dismiss.disabled = true;
      showError("dispatch-run-error");
      try {
        await store.mutate(`/api/dispatch/runs/${encodeURIComponent(detail.id)}/adopt`, {
          method: "POST",
          body: {
            result_hash: detail.result_hash,
            fields: [...selection.fields],
            artifacts: [...selection.artifacts].sort((a, b) => a - b),
          },
        });
        refreshTimelineEvents(detail.task_id);
        await load(projectId || detail.project_id, true);
        await openRun(detail.id, { view: "review" });
        onChange();
      } catch (error) {
        showError("dispatch-run-error", error.message);
        adopt.disabled = false; dismiss.disabled = false;
      }
    });
    section.append(el("div", { class: "adopt-bar" }, [
      el("div", { class: "count" }, [
        el("span", {}, [`已选 ${selectedFields} 个字段 · ${selectedArtifacts} 个 artifacts`]),
        el("span", { class: "field-hint" }, ["（默认选中 target_fields 内字段 + 预期类型产物）"]),
      ]),
      selectAll,
      dismiss,
      adopt,
    ]));
    const conflictSummary = conflictFields.length
      ? el("div", { class: "conflict-summary" }, [
        el("p", {}, [`${conflictFields.length} field(s) not adopted: changed since launch`]),
        el("p", { class: "mono" }, [conflictFields.join(", ")]),
      ])
      : null;
    if (conflictSummary) section.append(conflictSummary);
    return section;
  }

  function renderRun(detail, { preserveScroll = false, view = null, focus = null } = {}) {
    const task = taskById(detail.task_id);
    const canLaunch = inToday(detail.task_id);
    pendingRunView = null;
    $("dispatch-run-new").hidden = !canLaunch;
    const contentNode = $("dispatch-run-content");
    const previousScroll = preserveScroll ? contentNode.scrollTop : 0;
    $("dispatch-run-title").textContent = detail.task_title || task?.title || "Agent run";
    const runPanel = el("section", { class: "dispatch-run-view", "data-run-panel": "run" });
    const reviewPanel = el("section", { class: "dispatch-run-view", "data-run-panel": "review" });
    reviewRerender = () => {
      reviewPanel.replaceChildren(renderResult(currentDetail));
    };
    reviewPanel.append(renderResult(detail));
    const runContent = [];
    const badgeState = runLabel({ ...detail, live_state: detail.live?.state, active: detail.active });
    const agentLabel = `${detail.agent || "—"}${detail.agent_model ? ` · ${detail.agent_model}` : ""}${detail.agent_effort ? ` · ${detail.agent_effort}` : ""}`;
    const reviewStatus = runReviewStatus(detail);
    const openReview = el("button", { type: "button", class: "text-button", "data-open-review": "true" }, ["Open Result review"]);
    openReview.addEventListener("click", () => { if (currentViewSetter) currentViewSetter("review"); });
    const rows = [
      ["Task", detail.task_title || task?.title || detail.task_id || "—"],
      ["State", `${badgeState.label}${detail.state !== "launched" ? ` (${detail.state})` : ""}`],
      ["Run", detail.id],
      ["Template", `${runTemplateLabel(detail)}${detail.template_stage ? ` · ${detail.template_stage}` : ""}`],
      ["Template id", detail.template_id || "—"],
      ["Stage", detail.template_stage || "—"],
      ["Target fields", (detail.target_fields || []).join(", ") || "—"],
      ["Expected artifacts", (detail.expected_artifacts || []).join(", ") || "—"],
      ["Result", detail.structured_result?.schema || detail.result_schema || "—"],
      ["Decision", decisionLabel(detail)],
      ["Review status", el("span", { class: "review-status-inline" }, [badge(reviewStatus.label, reviewStatus.tone), openReview])],
      ["Agent", agentLabel],
      ["Started", detail.created_at || "—"],
      ["Updated", detail.updated_at || "—"],
      ["Worktree", detail.worktree_path || "—"],
      ["Branch", detail.branch || "—"],
      ["Base commit", detail.base_commit || "—"],
      ["Result collected at", detail.result_collected_at || "—"],
      ["Orca session", detail.agent_handle || "—"],
      ["Prompt delivery", detail.prompt_outcome || "—"],
    ];
    const meta = el("details", { class: "dispatch-run-meta", open: true }, [
      el("summary", {}, [
        el("span", { class: `dispatch-run-state tone-${badgeState.tone}` }, [badgeState.label]),
        el("span", { class: "dispatch-run-meta-toggle" }, [
          el("span", { class: "dispatch-run-meta-closed" }, ["View run details"]),
          el("span", { class: "dispatch-run-meta-open" }, ["Hide run details"]),
          el("span", { class: "dispatch-run-meta-chevron", "aria-hidden": "true" }, ["▾"]),
        ]),
      ]),
      el("dl", { class: "dispatch-summary" }, rows.flatMap(([label, value]) => [el("dt", {}, [label]), el("dd", {}, [value])])),
    ]);
    const promptDetails = el("details", { class: "dispatch-prompt-details" }, [
      el("summary", {}, ["Prompt snapshot (expand to view)"]),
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
    const rawRecord = el("section", { class: "dispatch-raw-record panel-card" }, [
      el("h3", {}, ["Raw run record (opaque — not board data)"]),
      el("p", { class: "field-hint mono" }, [`.kanban-dispatch/ledger.sqlite3 · results/${detail.id}.json`]),
      el("pre", { class: "raw-run-message", tabindex: "0" }, [detail.final_message || (detail.structured_result ? JSON.stringify(detail.structured_result, null, 2) : "No final message saved.")]),
    ]);
    runContent.push(
      renderRunHistory(detail),
      meta,
      renderChanges(detail),
      promptDetails,
      rawRecord,
      reportSection,
      canLaunch ? null : el("p", { class: "field-hint dispatch-run-today-hint" }, ["Move this task to Today Focus to launch a new Agent run."]),
    );
    if (detail.error) runContent.push(el("p", { class: "form-error" }, [detail.error]));
    if (detail.result_collected_at) runContent.push(el("p", { class: "field-hint" }, [`Result snapshot saved locally at ${detail.result_collected_at}.`]));
    runPanel.append(...runContent.filter(Boolean));
    contentNode.replaceChildren(runPanel, reviewPanel);
    const applyView = (next) => {
      const selected = next === "review" ? "review" : "run";
      currentRunView = selected;
      runPanel.hidden = selected !== "run";
      reviewPanel.hidden = selected !== "review";
      setActiveAgentTab($("dispatch-run-dialog"), selected);
      contentNode.scrollTop = 0;
      if (selected === "review" && focus) {
        const target = focus.field
          ? reviewPanel.querySelector(`[data-proposal="${CSS.escape(focus.field)}"]`)
          : focus.artifact
            ? reviewPanel.querySelector(`[data-artifact="${CSS.escape(String(focus.artifact).split("_").pop())}"]`)
            : reviewPanel.querySelector(".proposal.is-focus, [data-artifact].is-focus");
        if (target) setTimeout(() => target.scrollIntoView({ block: "nearest" }), 0);
      }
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
    for (const dialog of [$("dispatch-dialog"), $("dispatch-run-dialog")]) {
      dialog.addEventListener("cancel", (event) => {
        if (historyOpen) {
          event.preventDefault();
          setHistoryOpen(false);
        }
      });
      for (const toggle of dialog.querySelectorAll("[data-history-toggle]")) {
        toggle.addEventListener("click", (event) => { event.preventDefault(); toggleHistory(); });
      }
      for (const close of dialog.querySelectorAll("[data-history-close]")) {
        close.addEventListener("click", () => setHistoryOpen(false));
      }
      for (const tab of dialog.querySelectorAll("[data-history-tab]")) {
        tab.addEventListener("click", () => setHistoryTab(tab.dataset.historyTab));
      }
    }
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
        if (currentInboxItemId) {
          try {
            await request(`/api/inbox/items/${encodeURIComponent(currentInboxItemId)}/complete`, { method: "POST", body: { kind: "plan", detail: `run ${result.run.id}` } });
          } catch { /* completion reminder is best effort */ }
          currentInboxItemId = null;
        }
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
      if (currentDetail?.id) openRun(currentDetail.id, { view: currentRunView });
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
    openHistory,
    openRun,
    openFlowTab,
    syncTemplateConfig,
  };
}
