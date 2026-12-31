import { el, icon, choiceField } from "./ui.mjs";
import { COLUMNS, PRIORITIES, QUESTIONS, stageName, priorityOf, stressOf, stressLevel, progressOf, progressState, questionsFor, checkPreview, detailCheckRequirement, detailCheckState, questionField, readChecks, canAddSubtask, subtaskSummary, executionComplete, transitionAllowed } from "./workflow.mjs";
import { ATTENTION_ACTIONS, attentionState, attentionNotePrompt } from "./attention.mjs";
import { historyRows, historyTable, historyFieldName } from "./history.mjs";
import { createScopePanel } from "./scope-panel.mjs";
import { AGREEMENT_FIELDS, agreementState, agreementValues, alignmentNote } from "./scope.mjs";
import { associations } from "./schedule.mjs";
import { createCollaborationEditor } from "./collaboration-editor.mjs";
import { createTaskEnrichPopup } from "./task-enrich.mjs";
import { createSubtaskPlanPopup } from "./subtask-plan.mjs";
import { generateTaskAlias } from "./ai-api.mjs";
import { openArtifactDetail } from "./artifact-detail.mjs";

const clone = (value) => structuredClone(value);
const keyOf = (value) => JSON.stringify(value);

export function normalizeAlias(value) {
  let text = String(value ?? "").trim().toLowerCase();
  if (!text) return "";
  if (!text.startsWith("task/")) text = "task/" + text;
  return text.replace(/\s+/g, "-");
}

export function aliasesToAvoid(projects, projectId, task) {
  const familyRoot = task?.parent_id || task?.id;
  const aliases = new Set();
  for (const project of projects || []) {
    for (const other of project.tasks || []) {
      const alias = String(other.alias || "").trim();
      if (!alias) continue;
      const otherFamily = other.parent_id || other.id;
      if (project.id === projectId && otherFamily === familyRoot) continue;
      aliases.add(alias);
    }
  }
  return [...aliases].sort();
}

export function taskPayload(task) {
  const known = new Set(Object.values(QUESTIONS).flat().map((item) => item.id));
  const checks = Object.fromEntries(Object.entries(task.checks || {}).filter(([id]) => known.has(id)));
  for (const item of QUESTIONS[task.status] || []) checks[item.id] ??= "";
  return {
    title: task.title || "", description: task.description || "", alias: task.alias || "", ...attentionState(task),
    priority: priorityOf(task).id, stress_score: stressOf(task),
    progress: progressOf(task),
    stakeholders: structuredClone(task.stakeholders || []), scene_ids: [...(task.scene_ids || [])],
    started_at: task.started_at || null, deadline: task.deadline || null, estimate_hours: task.estimate_hours ?? null, ticket_url: task.ticket_url || "", checks,
  };
}

/** Saving data and committing its net-change log are separate, serialized operations. */
export function createSaveSession({ initial, persist, onStatus = () => {}, idleMs = 3000, schedule = setTimeout, cancel = clearTimeout }) {
  let draft = clone(initial), origin = clone(initial), persistedKey = keyOf(initial);
  let chain = Promise.resolve(), timer = null, pending = 0, lastError = null, disposed = false;
  let attemptKey = null, attemptId = null;
  const status = () => onStatus(lastError ? "error" : pending ? "saving" : keyOf(draft) !== persistedKey ? "dirty" : "saved", lastError);
  function save({ recordLog = false } = {}) {
    cancel(timer); timer = null;
    const snapshot = clone(draft);
    pending += 1;
    status();
    const job = chain.then(async () => {
      const key = keyOf(snapshot);
      if (key === persistedKey && (!recordLog || key === keyOf(origin))) return true;
      if (!snapshot.title.trim()) throw new Error("Add a title before saving.");
      const payload = { ...snapshot, record_log: recordLog, ...(recordLog ? { log_origin: clone(origin) } : {}) };
      const requestKey = keyOf(payload);
      if (requestKey !== attemptKey) { attemptKey = requestKey; attemptId = globalThis.crypto.randomUUID(); }
      await persist(payload, { mutationId: attemptId });
      persistedKey = key;
      if (recordLog) origin = clone(snapshot);
      lastError = null;
      return true;
    });
    const settled = job.catch((error) => { lastError = error; throw error; }).finally(() => { pending -= 1; if (!disposed) status(); });
    chain = settled.catch(() => undefined);
    return settled;
  }
  status();
  return {
    get draft() { return clone(draft); },
    get dirty() { return keyOf(draft) !== persistedKey || keyOf(draft) !== keyOf(origin); },
    get pending() { return pending > 0; },
    update(next, { autosave = true } = {}) {
      draft = clone(next); lastError = null;
      cancel(timer); timer = null;
      status();
      if (autosave && keyOf(draft) !== persistedKey) timer = schedule(() => { timer = null; save().catch(() => {}); }, idleMs);
    },
    save,
    /** Sync the baseline after an awaited direct server mutation such as /agreement. */
    markSaved(next) {
      cancel(timer); timer = null;
      draft = clone(next);
      origin = clone(next);
      persistedKey = keyOf(draft);
      lastError = null;
      attemptKey = attemptId = null;
      status();
    },
    dispose() { disposed = true; cancel(timer); timer = null; },
  };
}

function textField(label, name, value, attrs = {}) {
  return el("label", {}, [label, el("input", { name, value: value || "", ...attrs })]);
}

export function createTaskDetail({ store, onHistory, onMove = () => {}, onMilestone = () => {}, onManageStakeholders = () => {}, onManageMeetings = () => {}, onOpenAiSettings = () => {}, onOpenPromptSettings = () => {}, onAgentHistory = () => {}, aiLoadSettings = undefined, aiGenerate = undefined, aiPreviewPrompt = undefined, aiPlanSubtasks = undefined, aiGenerateAlias = generateTaskAlias, onInboxComplete = () => {} }) {
  const dialog = document.getElementById("task-detail");
  const form = document.getElementById("detail-form");
  const statusNode = document.getElementById("save-status");
  const retry = document.getElementById("retry-save");
  const closeButton = document.getElementById("detail-close");
  const doneButton = document.getElementById("detail-done");
  const resetSize = document.getElementById("detail-reset-size");
  const refreshResetSize = () => { resetSize.hidden = !dialog.style.width && !dialog.style.height; };
  // Native resizing writes inline dimensions; no task data or save event changes.
  new MutationObserver(refreshResetSize).observe(dialog, { attributes: true, attributeFilter: ["style"] });
  refreshResetSize();
  resetSize.addEventListener("click", () => {
    dialog.style.removeProperty("width");
    dialog.style.removeProperty("height");
    refreshResetSize();
  });
  closeButton.append(icon("x"));
  document.getElementById("detail-history").append(icon("history"));
  let session = null, taskId = null, closing = false, baseChecks = {};
  let editedChecks = new Set();
  let enrichPanel = null, subtaskPlanPanel = null, detailGeneration = 0, aiApplying = false;
  const pendingAliasRequests = new Set();
  let selectCheck = () => {}, refreshChecks = () => {}, refreshHistory = () => {};
  let scopePanel = null;
  let collaborationEditor = null;
  let agreement = null, creatingChild = false, decidingScope = false, managingCatalog = false;

  const showStatus = (status, error) => {
    statusNode.dataset.status = status;
    statusNode.textContent = error ? `${error.message} Your draft is still here.` : { dirty: "Unsaved changes", saving: "Saving…", saved: "Saved locally" }[status];
    retry.hidden = status !== "error";
  };
  function readForm() {
    const fields = form.elements;
    return {
      title: fields.title.value.trim(), description: fields.description.value.trim(),
      alias: normalizeAlias(fields.alias.value),
      attention_action: fields.attention_action.value, attention_note: fields.attention_note.value.trim(),
      priority: Number(fields.priority.value), stress_score: Number(fields.stress_score.value),
      progress: Number(fields.progress.value),
      ...collaborationEditor?.read(),
      started_at: fields.started_at.value || null, deadline: fields.deadline.value || null, estimate_hours: fields.estimate_hours.value === "" ? null : Number(fields.estimate_hours.value), ticket_url: fields.ticket_url.value.trim(),
      checks: { ...baseChecks, ...Object.fromEntries(Object.entries(readChecks(form)).filter(([id, value]) => id in baseChecks || value || editedChecks.has(id))) },
      agreement_note: scopePanel?.getNote() || "",
    };
  }
  async function commit() {
    if (!session) return true;
    if (!form.reportValidity()) return false;
    session.update(readForm(), { autosave: false });
    try { await session.save({ recordLog: true }); return true; } catch { return false; }
  }
  async function close({ restoreFocus = true } = {}) {
    if (!dialog.open) return true;
    if (creatingChild || decidingScope || managingCatalog || collaborationEditor?.busy || aiApplying) return false;
    enrichPanel?.cancelGeneration();
    subtaskPlanPanel?.cancelGeneration();
    if (closing) return false;
    if (!form.reportValidity()) return false;
    closing = true;
    closeButton.disabled = true;
    form.inert = true;
    form.setAttribute("aria-busy", "true");
    const footerButtons = [...dialog.querySelectorAll(".detail-footer button, #detail-history")];
    footerButtons.forEach((button) => { button.disabled = true; });
    try {
      if (!await commit()) return false;
      const id = taskId;
      session.dispose(); session = null; taskId = null;
      enrichPanel?.dispose(); enrichPanel = null;
      subtaskPlanPanel?.dispose(); subtaskPlanPanel = null;
      detailGeneration += 1;
      dialog.close();
      if (restoreFocus) {
        const discussion = document.querySelector(`#discussion-workspace:not([hidden]) [data-discussion-task-id="${CSS.escape(id)}"]`);
        const target = discussion
          || document.querySelector(`.card[data-task-id="${CSS.escape(id)}"]`)
          || document.querySelector(`.plan-details[data-plan-details="${CSS.escape(id)}"]`);
        target?.focus({ preventScroll: true });
      }
      return true;
    } finally {
      closing = false; closeButton.disabled = false; form.inert = false;
      form.setAttribute("aria-busy", "false");
      footerButtons.forEach((button) => { button.disabled = false; });
    }
  }
  async function afterClose(action) { const id = taskId; if (await close({ restoreFocus: false })) await action(id); }
  async function manageCollaboration(projectId, action) {
    if (managingCatalog || closing || creatingChild || decidingScope || aiApplying) return;
    managingCatalog = true;
    try { if (await commit()) await action(projectId); }
    finally { managingCatalog = false; }
  }
  function refreshCollaboration(projectId) {
    if (!dialog.open || collaborationEditor?.projectId !== projectId || !session) return;
    collaborationEditor.refresh();
    session.update(readForm(), { autosave: false });
    session.save().catch(() => {});
  }
  async function history(field = null) { if (await commit()) onHistory(taskId, field); }

  const focusAttention = () => { const input = form.querySelector('[name="attention_note"]'); input?.focus({ preventScroll: true }); input?.closest(".detail-attention-group")?.scrollIntoView({ block: "nearest" }); };
  async function open(id, { checks = false, checkId = null, scope = false, attention = false, ai = null, inboxDraft = null, inboxSplit = null, inboxItemId = null, subtaskPlan = false } = {}) {
    if (creatingChild || decidingScope || managingCatalog || aiApplying) return;
    if (taskId === id && dialog.open) {
      if (ai === "task") { if (inboxDraft) enrichPanel?.openTaskResult?.(inboxDraft); else enrichPanel?.openTask?.(); }
      else if (typeof ai === "string" && ai) enrichPanel?.openField?.(ai);
      if (inboxSplit) subtaskPlanPanel?.openWithResult?.(inboxSplit);
      else if (subtaskPlan) subtaskPlanPanel?.open?.();
      if (attention) focusAttention(); else if (scope) { scopePanel?.focus(); } else if (checkId) selectCheck(checkId); else form.querySelector(checks ? "[data-check]" : '[name="title"]')?.focus();
      return;
    }
    if (dialog.open && !await close({ restoreFocus: false })) return;
    const task = store.task(id);
    if (!task) return;
    const embeddedArtifacts = [];
    taskId = id;
    detailGeneration += 1;
    const panelGeneration = detailGeneration;
    enrichPanel?.dispose(); enrichPanel = null;
    subtaskPlanPanel?.dispose(); subtaskPlanPanel = null;
    aiApplying = false;
    const initial = taskPayload(task);
    initial.agreement_note = alignmentNote(task);
    baseChecks = initial.checks;
    editedChecks = new Set();
    scopePanel = null;
    collaborationEditor = null;
    let openEnrichPanel = () => {};
    let openSubtaskPlan = () => {};
    const fieldAiButton = (field, label) => {
      const button = el("button", { type: "button", class: "field-ai-button", "data-ai-field": field, "aria-label": `AI improve ${label}`, title: `AI improve ${label}` }, ["✨"]);
      button.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); openEnrichPanel(field); });
      return button;
    };
    form.replaceChildren();
    const titleAiButton = fieldAiButton("title", "Title");
    const aiImproveButton = el("button", { type: "button", class: "button quiet detail-ai-button", "aria-haspopup": "dialog", title: "AI improve task" }, [el("span", { "aria-hidden": "true" }, ["✨"]), " AI improve task"]);
    const detailHeading = el("div", { class: "detail-heading" }, [
      el("textarea", { class: "detail-title-input", name: "title", rows: 1, maxlength: 200, required: true, "aria-label": "Task title" }, [initial.title]),
      titleAiButton,
      el("span", { class: "detail-status", "data-current-status": task.status }, [el("span", { class: `status-dot ${task.status}`, "aria-hidden": "true" }), stageName(task.status)]),
      aiImproveButton,
    ]);
    form.append(detailHeading);
    const completionButton = (child) => {
      if (child.status === "archived" || !transitionAllowed(child.status, "delivering", store.workflow) && child.status !== "delivering") return null;
      const reopen = child.status === "delivering";
      const button = el("button", { type: "button", class: "text-button child-complete", "data-child-action": reopen ? "reopen" : "deliver", "data-child-id": child.id, "aria-label": `${reopen ? "Reopen" : "Mark delivered"}: ${child.title}` }, [reopen ? "Reopen" : "Mark delivered"]);
      button.addEventListener("click", () => afterClose(() => onMove(child.id, reopen ? "in_progress" : "delivering")));
      return button;
    };
    if (task.parent_id) form.querySelector(".detail-heading").append(completionButton(task) || el("span"));
    const properties = el("section", { class: "detail-properties", "aria-label": "Task properties" });
    const checkSection = el("section", { class: "detail-checks", "aria-label": "All task checks" });
    form.append(el("div", { class: "detail-layout" }, [properties, checkSection]));
    const openRunSource = (runId, { artifact = null, field = null } = {}) => {
      if (!runId) return;
      const fire = () => document.dispatchEvent(new CustomEvent("kanban:open-agent-run", {
        bubbles: true,
        detail: { runId, taskId: id, focusArtifact: artifact?.id || null, focusField: field, view: "review", historyOpen: true },
      }));
      Promise.resolve(close({ restoreFocus: false })).then(fire, fire);
    };
    const openArtifactSource = (runId, artifact = null) => openRunSource(runId, { artifact });
    const evidenceRowsFrom = (rows) => historyRows(rows || []).map((row) => ({
      row,
      evidence: Array.isArray(row?.evidence) ? row.evidence.filter((item) => typeof item === "string" && item.trim()) : [],
    })).filter((item) => item.evidence.length);
    let artifactRecords = Array.isArray(embeddedArtifacts) ? embeddedArtifacts : [];
    let evidenceRows = evidenceRowsFrom(task.action_log);
    const artifactSection = el("section", { class: "detail-section detail-artifacts", "aria-label": "Artifacts and evidence" });
    const renderArtifactCards = () => {
      const artifactCards = artifactRecords.filter((artifact) => artifact && typeof artifact === "object");
      const historyButton = el("button", {
        type: "button", class: "text-button artifact-history-entry", "data-agent-history": "true",
        "aria-label": "Open agent run history for this task", title: "Task history and agent runs",
      }, [icon("history", 14), "Agent run history"]);
      historyButton.addEventListener("click", () => afterClose(() => onAgentHistory(id)));
      artifactSection.replaceChildren(
        el("div", { class: "detail-section-heading detail-artifacts-heading" }, [
          el("h3", {}, [`Artifacts / Evidence (${artifactCards.length})`]),
          historyButton,
        ]),
        el("p", { class: "field-hint" }, ["采纳自 Agent result 的交付物；字段采纳的 evidence 一并保留在下方。点击查看详情或打开来源 run。"]),
      );
      if (!artifactCards.length) {
        artifactSection.append(el("div", { class: "artifacts-empty" }, ["No adopted artifacts yet. Adopted artifacts from Result review appear here."]));
      } else {
        artifactSection.append(el("div", { class: "artifact-card-list" }, artifactCards.map((artifact) => {
          const kind = artifact.kind || "other";
          const subtype = artifact.subtype ? ` / ${artifact.subtype}` : "";
          const metrics = Array.isArray(artifact.metrics) ? artifact.metrics : [];
          const metricsNode = metrics.length
            ? el("div", { class: "metrics" }, metrics.map((metric) => el("span", { class: "metric" }, [
              `${metric.name} = ${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`,
            ])))
            : null;
          const runButton = el("button", { type: "button", class: "link artifact-run-link", "data-artifact-run": artifact.run_id || "" }, ["打开 run review"]);
          runButton.addEventListener("click", (event) => {
            event.stopPropagation();
            openArtifactSource(artifact.run_id, artifact);
          });
          const card = el("div", {
            class: "artifact-card", tabindex: "0", role: "button",
            "aria-label": `Artifact ${artifact.label || kind}. Open details`,
            "data-artifact-id": artifact.id || "",
          }, [
            el("div", { class: "artifact-card-head" }, [
              el("span", { class: "chip artifact" }, [`${kind}${subtype}`]),
              el("strong", {}, [artifact.label || "(untitled)"]),
              el("span", { class: "badge" }, [`source: ${artifact.source || "agent_result"}`]),
              artifact.run_id ? el("span", { class: "badge mono" }, [`run: ${artifact.run_id}`]) : null,
            ].filter(Boolean)),
            el("div", { class: "muted artifact-card-summary" }, [artifact.summary || "—"]),
            el("div", { class: "artifact-card-location-row" }, [
              el("span", { class: "mono artifact-card-location" }, [artifact.location || "—"]),
              metricsNode,
            ].filter(Boolean)),
            el("div", { class: "field-hint artifact-card-provenance" }, [
              `template: ${artifact.template_id || "—"} · adopted_at: ${artifact.adopted_at || "—"} · `,
              runButton,
            ]),
          ].filter(Boolean));
          const openDetails = () => openArtifactDetail(artifact, {
            taskId: id, runId: artifact.run_id || null, anchor: card,
            onOpenRun: (runId) => openArtifactSource(runId, artifact),
          });
          card.addEventListener("click", openDetails);
          card.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openDetails(); }
          });
          return card;
        })));
      }
      if (evidenceRows.length) {
        artifactSection.append(el("div", { class: "artifact-evidence-block" }, [
          el("h4", {}, [`Adopted field evidence (${evidenceRows.length})`]),
          ...evidenceRows.map(({ row, evidence }) => {
            const runButton = row.agent_run_id
              ? el("button", { type: "button", class: "link artifact-evidence-run", "data-evidence-run": row.agent_run_id }, [row.agent_run_id])
              : null;
            if (runButton) runButton.addEventListener("click", (event) => {
              event.stopPropagation();
              openRunSource(row.agent_run_id, { field: row.field_name });
            });
            return el("div", { class: "artifact-evidence-row", "data-evidence-field": row.field_name || "" }, [
              el("div", { class: "artifact-evidence-head" }, [
                el("span", { class: "chip field" }, [historyFieldName(row)]),
                runButton,
                el("span", { class: "muted" }, [row.timestamp || "—"]),
              ].filter(Boolean)),
              el("div", { class: "evidence" }, evidence.map((text) => el("code", {}, [text]))),
            ]);
          }),
        ]));
      }
    };
    renderArtifactCards();
    const planningProject = store.state.projects.find((item) => item.tasks?.some((t) => t.id === id));
    const linked = associations(planningProject, id);
    const tools = el("div", { class: "detail-tools" });
    if (task.parent_id && store.task(task.parent_id)) {
      const back = el("button", { type: "button", class: "button quiet detail-parent" }, ["← Back to parent"]);
      back.addEventListener("click", () => open(task.parent_id));
      tools.append(back);
    }
    if (linked.length) {
      const milestones = el("nav", { class: "detail-milestones", "aria-label": "Associated milestones" });
      for (const item of linked) {
        const link = el("button", { type: "button", class: "text-button", "data-detail-milestone": item.id, "aria-label": `Open milestone ${item.title}`, title: item.title }, [item.title]);
        link.addEventListener("click", () => { afterClose(() => onMilestone(planningProject.id, item.id)); });
        milestones.append(link);
      }
      tools.append(milestones);
    }
    properties.append(tools);
    const scoreInput = el("input", { type: "range", name: "stress_score", min: 0, max: 10, value: initial.stress_score, "aria-label": "Stress score" });
    const score = el("output");
    const stressField = el("label", { class: "stress-field" }, [el("span", { tabindex: "0", "data-tooltip": "Stress score (0–10)\nLow: 0–3\nMedium: 4–5\nHigh: 6–8\nVery high: 9–10" }, ["Stress"]), el("span", { class: "range-field" }, [scoreInput, score])]);
    const refreshStress = () => { const level = stressLevel(scoreInput.value); stressField.dataset.level = level.id; score.value = `${scoreInput.value}/10 · ${level.label}`; };
    scoreInput.addEventListener("input", refreshStress);
    refreshStress();
    const progressInput = el("input", { type: "number", name: "progress", min: 0, max: 100, step: 1, required: true, value: initial.progress, "aria-label": "Completion percentage" });
    const progressSlider = el("input", { type: "range", min: 0, max: 100, step: 1, value: initial.progress, "aria-label": "Completion progress" });
    const progressField = el("label", { class: "completion-field" }, ["Completion progress", el("span", { class: "range-field" }, [progressSlider, progressInput, "%"])]);
    const refreshProgress = () => {
      const state = progressState({ ...task, progress: progressInput.value, started_at: form.elements.started_at?.value, deadline: form.elements.deadline?.value });
      progressField.dataset.pace = state.state;
    };
    progressSlider.addEventListener("input", () => { progressInput.value = progressSlider.value; refreshProgress(); });
    progressInput.addEventListener("input", () => { progressSlider.value = progressInput.value; refreshProgress(); });
    const attentionHistory = el("button", { type: "button", class: "field-history-button", "aria-label": "Attention history", title: "Attention and Attention note history" }, [icon("history", 14)]);
    attentionHistory.addEventListener("click", (event) => { event.preventDefault(); history("attention"); });
    const attentionChoices = choiceField("Attention", "attention_action", ATTENTION_ACTIONS, initial.attention_action, { groupLabel: "Attention" });
    const noteInput = el("textarea", { id: "detail-attention-note", name: "attention_note", rows: 2, maxlength: 500, "aria-label": "Attention note" }, [initial.attention_note]);
    const attentionNote = el("div", { class: "detail-wide-field" }, [
      el("div", { class: "attention-note-heading" }, [
        el("label", { for: "detail-attention-note" }, ["Attention note"]),
        fieldAiButton("attention_note", "Attention note"),
        attentionHistory,
      ]),
      noteInput,
    ]);
    const attentionGroup = el("section", { class: "detail-attention-group", "aria-label": "Task attention" }, [attentionChoices, attentionNote]);
    const refreshAttention = () => {
      const action = attentionChoices.querySelector("input:checked")?.value;
      const prompt = attentionNotePrompt(action);
      noteInput.placeholder = prompt;
      noteInput.setAttribute("aria-label", `Attention note: ${prompt}`);
    };
    attentionGroup.addEventListener("change", refreshAttention);
    refreshAttention();
    const effortField = el("label", {}, [
      el("span", { tabindex: "0", "data-tooltip": "Total work hours, not calendar duration or today's allocation." }, ["Estimated effort (hours)"]),
      el("input", { name: "estimate_hours", value: initial.estimate_hours ?? "", type: "number", min: 0, max: 10000, step: "any" }),
    ]);
    const aliasInput = el("input", { id: "detail-alias", name: "alias", value: initial.alias || "", maxlength: 48, autocomplete: "off", spellcheck: "false", placeholder: "task/short-english-name", "aria-label": "Alias for branch and worktree naming" });
    const aliasStatus = el("span", { id: "alias-status", class: "field-hint", role: "status" }, ["Used for branch/worktree naming (task/xxxxx). Auto-generated when empty."]);
    const aliasField = el("div", { class: "detail-wide-field detail-alias-field" }, [
      el("div", { class: "attention-note-heading" }, [el("label", { for: "detail-alias" }, ["Alias"]), aliasStatus]),
      aliasInput,
    ]);
    aliasInput.addEventListener("blur", () => { const normalized = normalizeAlias(aliasInput.value); if (normalized !== aliasInput.value) aliasInput.value = normalized; });
    const grid = el("div", { class: "detail-grid" }, [
      choiceField("Priority", "priority", PRIORITIES, initial.priority),
      attentionGroup,
      textField("Start date", "started_at", initial.started_at, { type: "date" }),
      textField("Due date", "deadline", initial.deadline, { type: "date" }),
      stressField, progressField,
      effortField, textField("Ticket link", "ticket_url", initial.ticket_url, { type: "url", maxlength: 500, placeholder: "https://…" }),
    ]);
    grid.addEventListener("input", refreshProgress);
    properties.append(aliasField);
    properties.append(grid);
    refreshProgress();
    collaborationEditor = createCollaborationEditor({ projectId: planningProject.id, initial, store,
      onManageStakeholders: (projectId) => manageCollaboration(projectId, onManageStakeholders),
      onManageMeetings: (projectId) => manageCollaboration(projectId, onManageMeetings), onChange: () => {
      if (session) { session.update(readForm(), { autosave: false }); session.save().catch(() => {}); }
    } });
    properties.append(collaborationEditor.node);
    const descriptionInput = el("textarea", { id: "detail-description", name: "description", rows: 2, placeholder: "Context, ideas, or the next small step…" }, [initial.description]);
    properties.append(el("div", { class: "detail-wide-field detail-description-field" }, [
      el("div", { class: "attention-note-heading" }, [el("label", { for: "detail-description" }, ["Description"]), fieldAiButton("description", "Description")]),
      descriptionInput,
    ]));
    properties.append(artifactSection);
    const definitionIds = new Set(["pain", "value", ...AGREEMENT_FIELDS]);
    const current = questionsFor(task.status, store.workflow).filter((item) => !definitionIds.has(item.id));
    const currentFields = new Map();
    const previews = new Map();
    const agreementQuestions = AGREEMENT_FIELDS.map((id) => QUESTIONS.defining.find((item) => item.id === id));
    let selectedField = null;
    const previewButton = (item, isCurrent = false) => {
      const requirement = detailCheckRequirement(item.id, task, store.workflow);
      const button = el("button", { type: "button", class: "check-tag", "data-requirement": requirement.kind, "data-check-preview": item.id, "data-preview-label": item.label, "data-preview-hint": item.hint, "aria-expanded": "false", "aria-controls": "check-editor" }, [item.label, el("span", { class: "required-star", "aria-hidden": "true", hidden: true }, ["*"]), isCurrent ? icon("history", 12) : el("span", { class: "check-value" })]);
      button.addEventListener("click", () => selectCheck(item.id));
      previews.set(item.id, { button, item, isCurrent });
      return button;
    };
    const detailQuestionField = (item, value) => {
      const field = questionField(item, value);
      for (const input of field.querySelectorAll('textarea[data-check], input[data-check][type="text"]')) {
        input.setAttribute("placeholder", item.prompt);
        input.setAttribute("aria-label", `${item.label}: ${item.prompt}`);
      }
      return field;
    };
    const editableCheck = (item, { definition = false } = {}) => {
      const button = previewButton(item, true);
      const field = detailQuestionField(item, initial.checks[item.id] || "");
      field.querySelector(".question-head, .choice-label").classList.add("sr-only");
      field.querySelector("textarea")?.setAttribute("rows", "1");
      const hint = el("span", { id: `required-${item.id}`, class: "required-check-hint", hidden: true });
      field.append(hint);
      currentFields.set(item.id, { field, hint, item });
      for (const input of field.querySelectorAll("[data-check]")) {
        input.setAttribute("aria-describedby", hint.id);
        input.setAttribute("aria-required", String(detailCheckRequirement(item.id, task, store.workflow).kind === "required"));
      }
      const aiButton = !item.options && item.type !== "date" ? fieldAiButton(`checks.${item.id}`, item.label) : null;
      return el("div", { class: `current-check${definition ? " definition-check" : ""}` }, [el("div", { class: "current-check-row" }, [button, field, aiButton])]);
    };
    const definition = el("section", { class: "task-definition detail-section", "aria-label": "Task definition" }, [
      el("h3", {}, ["Task definition"]),
      el("div", { class: "definition-fields check-rows" }, questionsFor("backlog", store.workflow).map(item => editableCheck(item, { definition: true }))),
    ]);
    agreement = el("section", { class: "work-agreement detail-section", "aria-label": "Work agreement" });
    const agreementHeader = el("div", { class: "agreement-header" }, [el("h3", {}, ["Work agreement"]), el("span", { class: "agreement-notice", "data-tooltip": "Review changed fields below." })]);
    const agreementEditors = ["scope", "deliverable", "criteria", "who", "class"].map((id) => editableCheck(agreementQuestions.find((item) => item.id === id), { definition: true }));
    agreement.append(agreementHeader, el("div", { class: "agreement-fields check-rows" }, agreementEditors));
    let alignmentAttemptKey = null, alignmentAttemptId = null;
    scopePanel = createScopePanel({ task, readAgreement: () => readForm().checks, onHistoryOpen: commit,
      onLoadHistory: store.history ? () => store.history({ entity_type: "task", entity_id: id }) : null,
      onRecorded: () => session?.markSaved(readForm()), onOperation: async (note) => {
      if (aiApplying) throw new Error("Wait for the AI apply to finish before recording alignment.");
      decidingScope = true;
      form.inert = true;
      form.setAttribute("aria-busy", "true");
      try {
        if (!await commit()) throw new Error("Save the task before recording alignment.");
        let saved = store.task(id);
        // An untouched legacy scope draft may not have needed any session save.
        if (!saved.agreement_pending && saved.scope_pending) {
          await store.mutate(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: { checks: agreementValues(saved.checks) } });
          saved = store.task(id);
        }
        const pending = saved.agreement_pending;
        const body = { operation: "align", pending_id: pending?.id || "", expected_agreement: agreementValues(saved.checks), note };
        const attempt = JSON.stringify(body);
        if (attempt !== alignmentAttemptKey) { alignmentAttemptKey = attempt; alignmentAttemptId = globalThis.crypto.randomUUID(); }
        await store.mutate(`/api/tasks/${encodeURIComponent(id)}/agreement`, { method: "POST", body, mutationId: alignmentAttemptId });
        refreshChecks();
      } finally { decidingScope = false; form.inert = false; form.setAttribute("aria-busy", "false"); }
    } });
    agreement.append(scopePanel.node);
    agreementHeader.append(scopePanel.realignButton, scopePanel.historyButton);
    definition.append(agreement);
    checkSection.append(definition);
    if (current.length) checkSection.append(el("section", { class: "detail-section" }, [el("h3", {}, ["Current checks"]), el("div", { class: "check-rows" }, current.map(item => editableCheck(item)))]));
    const subtasks = el("section", { class: "detail-section detail-subtasks" });
    const childList = el("div", { class: "subtask-list" });
    const childInput = el("input", { name: "subtask_title", maxlength: 200, placeholder: "New subtask title", "aria-label": "New subtask title" });
    const childError = el("p", { class: "field-error", role: "alert", hidden: true });
    const childSummary = el("p", { class: "subtask-progress", "data-subtask-progress": id });
    const refreshChildren = () => {
      const parentProject = store.state.projects.find((project) => project.tasks.some((candidate) => candidate.id === id));
      const children = (parentProject?.tasks || []).filter((candidate) => candidate.parent_id === id);
      const summary = subtaskSummary(parentProject?.tasks || [], id);
      childSummary.textContent = `${summary.completed}/${summary.total} completed${summary.allComplete && !executionComplete(store.task(id)) ? " · All subtasks delivered; review parent delivery." : ""}`;
      childList.replaceChildren(...children.map((child) => {
        const button = el("button", { type: "button", class: "detail-child", "data-child-id": child.id, "aria-label": `${child.title}. ${stageName(child.status)}. Open subtask.` }, [el("span", { class: `status-dot ${child.status}`, title: stageName(child.status), "aria-hidden": "true" }), el("span", {}, [child.title]), el("span", { class: "field-hint" }, [stageName(child.status)])]);
        button.addEventListener("click", () => open(child.id));
        return el("div", { class: `detail-child-row${executionComplete(child) ? " is-delivered" : ""}` }, [button, completionButton(child)]);
      }));
    };
    const addChild = async () => {
      if (creatingChild || aiApplying) return;
      const title = childInput.value.trim();
      if (!title) { childInput.focus(); return; }
      creatingChild = true; childInput.disabled = true; childError.hidden = true;
      try {
        if (!await commit()) throw new Error("Save the parent task before adding a subtask.");
        const parentProject = store.state.projects.find((project) => project.tasks.some((candidate) => candidate.id === id));
        const parent = store.task(id);
        if (!parentProject || !parent) throw new Error("The parent task is no longer available. Reload the board and try again.");
        await store.mutate("/api/tasks", { method: "POST", body: { project_id: parentProject.id, parent_id: id, title, status: parent.status } });
        childInput.value = ""; refreshChildren();
      } catch (error) { childError.textContent = error.message; childError.hidden = false; }
      finally { creatingChild = false; childInput.disabled = false; if (taskId === id) childInput.focus(); }
    };
    childInput.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); addChild(); } });
    const subtasksHeading = el("div", { class: "detail-section-heading" }, [el("h3", {}, ["Subtasks"])]);
    subtasks.append(subtasksHeading, childSummary, childList);
    if (canAddSubtask(task)) {
      const planButton = el("button", { type: "button", class: "button quiet field-ai-button subtask-plan-button", "aria-haspopup": "dialog", title: "AI plan subtasks", "aria-label": "AI plan subtasks" }, [el("span", { "aria-hidden": "true" }, ["✨"]), " AI plan subtasks"]);
      planButton.addEventListener("click", (event) => { event.preventDefault(); if (!aiApplying) openSubtaskPlan(); });
      subtasksHeading.append(planButton);
      subtasks.append(el("div", { class: "subtask-create" }, [childInput]), childError);
    }
    refreshChildren();
    const other = el("section", { class: "detail-section other-checks" }, [el("h3", {}, ["Other checks"])]);
    for (const column of COLUMNS) {
      if (column.id === task.status) continue;
      const items = questionsFor(column.id, store.workflow).filter((item) => !definitionIds.has(item.id));
      if (!items.length) continue;
      other.append(el("div", { class: "check-stage" }, [el("span", { class: "check-stage-name" }, [column.name]), el("div", { class: "check-tags" }, items.map((item) => el("div", { class: "check-item" }, [previewButton(item)])))]));
    }
    if (other.childNodes.length > 1) checkSection.append(other);
    if (!task.parent_id) checkSection.append(subtasks);
    const editor = el("section", { id: "check-editor", class: "check-editor", hidden: true, "aria-label": "Edit check and view history" });
    checkSection.append(editor);
    const applyFeedback = (field, hint, item, values) => {
      const state = detailCheckState(item, values[item.id], task, store.workflow);
      field.classList.toggle("missing-required", state.attention);
      // Missing answers keep their markers; inline text is reserved for invalid values.
      hint.textContent = state.error;
      hint.hidden = !state.error;
      for (const input of field.querySelectorAll("[data-check]")) {
        // Advisory only: never set native `required` or block save/close.
        input.setAttribute("aria-required", String(state.requirement.kind === "required"));
        input.setAttribute("aria-invalid", String(state.attention));
        input.setAttribute("aria-describedby", hint.id);
        if (!state.valid) input.dataset.tooltip = state.error;
        else input.removeAttribute("data-tooltip");
      }
    };
    refreshChecks = () => {
      const values = { ...baseChecks, ...readChecks(form) };
      for (const { field, hint, item } of currentFields.values()) {
        applyFeedback(field, hint, item, values);
      }
      const selected = previews.get(selectedField);
      if (selected && !selected.isCurrent && !editor.hidden) {
        const field = editor.querySelector(":scope > label, :scope > fieldset");
        if (field) {
          let hint = field.querySelector(".required-check-hint");
          if (!hint) { hint = el("span", { id: `required-editor-${selectedField}`, class: "required-check-hint", hidden: true }); field.append(hint); }
          applyFeedback(field, hint, selected.item, values);
        }
      }
      for (const { button, item, isCurrent } of previews.values()) {
        const preview = checkPreview(item, values[item.id]);
        button.classList.toggle("filled", preview.filled);
        button.classList.toggle("empty", !preview.filled);
        const state = detailCheckState(item, values[item.id], task, store.workflow);
        button.classList.toggle("check-attention", state.attention);
        button.querySelector(".required-star").hidden = !state.attention;
        button.dataset.previewHint = item.hint;
        button.dataset.previewValue = preview.value;
        button.setAttribute("aria-label", `${item.label}: ${preview.value}. ${button.dataset.previewHint}. Click ${isCurrent ? "for history" : "to edit and view history"}`);
        if (!isCurrent) button.querySelector(".check-value").textContent = preview.filled ? "•" : "—";
      }
      const summary = agreementState(store.task(id));
      const notice = agreement.querySelector(".agreement-notice");
      const hasDraft = Boolean(scopePanel.getNote().trim());
      notice.textContent = summary.pending ? "Awaiting alignment" : hasDraft ? "Alignment draft" : "";
      notice.classList.toggle("pending", summary.pending || hasDraft);
      scopePanel.refresh(store.task(id));
    };
    const hideEditor = () => {
      baseChecks = readForm().checks;
      const selected = previews.get(selectedField);
      selected?.button.setAttribute("aria-expanded", "false");
      editor.replaceChildren(); editor.hidden = true; selectedField = null;
      selected?.button.focus();
      refreshChecks();
    };
    let historyRequest = 0;
    refreshHistory = async () => {
      const host = editor.querySelector(".check-history");
      if (!host) return;
      const field = selectedField, request = ++historyRequest;
      try {
        const rows = store.history ? await store.history({ entity_type: "task", entity_id: id }) : store.task(id)?.action_log;
        if (taskId === id && request === historyRequest && selectedField === field && host.isConnected)
          host.replaceChildren(historyTable(historyRows(rows, field), `${previews.get(field).item.label} history`));
      } catch (error) {
        if (taskId === id && request === historyRequest && host.isConnected)
          host.replaceChildren(el("p", { role: "alert", class: "field-error" }, [error.message]));
      }
    };
    selectCheck = (field) => {
      const selected = previews.get(field);
      if (!selected) return;
      if (selectedField === field) { hideEditor(); return; }
      // Preserve the previous editor's draft before replacing its inputs.
      baseChecks = readForm().checks;
      selectedField = field;
      for (const [key, { button }] of previews) button.setAttribute("aria-expanded", String(key === field));
      const historyList = el("div", { class: "check-history" });
      editor.setAttribute("aria-label", `${selected.item.label} ${selected.isCurrent ? "history" : "edit and history"}`);
      const editorAi = !selected.isCurrent && !selected.item.options && selected.item.type !== "date"
        ? el("div", { class: "check-editor-ai" }, [fieldAiButton(`checks.${selected.item.id}`, selected.item.label)]) : null;
      editor.replaceChildren(...(selected.isCurrent ? [] : [detailQuestionField(selected.item, baseChecks[field] || ""), ...(editorAi ? [editorAi] : [])]), historyList);
      editor.querySelector(".question-head, .choice-label")?.classList.add("sr-only");
      editor.querySelector("[data-check]")?.setAttribute("data-tooltip", selected.button.dataset.previewHint);
      // Keep the chip row intact; the Other panel spans the whole stage below it.
      const host = selected.button.closest(selected.isCurrent ? ".current-check" : ".check-stage");
      host.append(editor);
      editor.hidden = false;
      if (!store.history) refreshHistory();
      else historyList.append(el("p", { role: "status" }, ["Loading saved history…"]));
      refreshChecks();
      if (!selected.isCurrent) editor.querySelector("[data-check]")?.focus({ preventScroll: true });
      editor.scrollIntoView({ block: "nearest" });
      // Viewing history confirms the session's net changes, never individual keystrokes.
      commit().then(saved => { if (saved && taskId === id) refreshHistory(); });
    };
    refreshChecks();
    const readEnrichFields = (fieldIds = []) => {
      const data = readForm();
      const values = {};
      for (const fieldId of fieldIds) {
        if (fieldId === "title") values[fieldId] = data.title;
        else if (fieldId === "description") values[fieldId] = data.description;
        else if (fieldId === "attention_note") values[fieldId] = data.attention_note;
        else if (fieldId.startsWith("checks.")) values[fieldId] = data.checks[fieldId.slice("checks.".length)] ?? "";
      }
      return values;
    };
    const clipRelated = (value, max) => {
      const text = String(value ?? "").trim();
      return text.length > max ? text.slice(0, max).trimEnd() : text;
    };
    const relatedSummary = (task, relation) => {
      const entry = { title: task.title, status: task.status, relation };
      const description = clipRelated(task.description, relation === "parent" ? 1000 : 400);
      if (description) entry.description = description;
      const keys = relation === "parent"
        ? ["pain", "value", "scope", "deliverable", "criteria", "who"]
        : ["deliverable", "criteria"];
      const max = relation === "parent" ? 1000 : 400;
      const checks = {};
      for (const key of keys) {
        const value = clipRelated(task.checks?.[key], max);
        if (value) checks[key] = value;
      }
      if (Object.keys(checks).length) entry.checks = checks;
      return entry;
    };
    const getRelated = () => {
      const related = [];
      const currentTask = store.task(id);
      if (currentTask?.parent_id) {
        const parent = store.task(currentTask.parent_id);
        if (parent) related.push(relatedSummary(parent, "parent"));
        for (const candidate of planningProject?.tasks || []) {
          if (candidate.parent_id === currentTask.parent_id && candidate.id !== id) related.push(relatedSummary(candidate, "sibling"));
        }
      }
      for (const candidate of planningProject?.tasks || []) {
        if (candidate.parent_id === id) related.push(relatedSummary(candidate, "child"));
      }
      return related;
    };
    const applyEnrichment = async (updates, expected) => {
      if (aiApplying || closing || !session || !dialog.open || taskId !== id || detailGeneration !== panelGeneration) {
        throw new Error("This task is no longer active. Reopen it to apply suggestions.");
      }
      const current = readEnrichFields(Object.keys(updates));
      for (const [field, before] of Object.entries(expected)) {
        if ((current[field] ?? "") !== (before ?? "")) {
          throw new Error("A selected field changed after generation. Regenerate before applying it.");
        }
      }
      aiApplying = true;
      try {
        for (const [field, value] of Object.entries(updates)) {
          if (field === "title") form.elements.title.value = value;
          else if (field === "description") form.elements.description.value = value;
          else if (field === "attention_note") form.elements.attention_note.value = value;
          else if (field.startsWith("checks.")) {
            const checkId = field.slice("checks.".length);
            for (const input of form.querySelectorAll(`[data-check="${CSS.escape(checkId)}"]`)) {
              if (input.type === "radio") continue;
              input.value = value;
            }
            baseChecks[checkId] = value;
            editedChecks.add(checkId);
          }
        }
        session.update(readForm(), { autosave: false });
        refreshChecks();
        try {
          await session.save();
        } catch (error) {
          const wrapped = new Error(error?.message || "Saving failed.");
          wrapped.valuesApplied = true;
          throw wrapped;
        }
        if (taskId === id) refreshHistory();
      } finally {
        aiApplying = false;
      }
    };
    session = createSaveSession({ initial, persist: async (payload, request) => {
      await store.mutate(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: payload, mutationId: request.mutationId });
      if (taskId === id) refreshHistory();
      if (taskId === id) refreshChecks();
    }, onStatus: showStatus });
    enrichPanel = createTaskEnrichPopup({
      taskId: id,
      projectTitle: planningProject?.name || "",
      getContext: () => {
        const data = readForm();
        return {
          status: task.status,
          title: data.title,
          description: data.description,
          attention_action: data.attention_action,
          attention_note: data.attention_note,
          checks: data.checks,
        };
      },
      getRelated,
      applyFields: applyEnrichment,
      isActive: () => dialog.open && !closing && taskId === id && detailGeneration === panelGeneration,
      openAiSettings: () => onOpenAiSettings(),
      openPromptSettings: () => onOpenPromptSettings(),
      loadSettings: aiLoadSettings,
      generateField: aiGenerate,
      generateTask: aiGenerate,
      ...(aiPreviewPrompt ? { previewPrompt: aiPreviewPrompt } : {}),
      onApplied: () => {
        if (inboxItemId) {
          try { Promise.resolve(onInboxComplete(inboxItemId, "draft")).catch(() => {}); } catch { /* best effort */ }
        }
      },
    });
    openEnrichPanel = (field) => {
      if (aiApplying || !enrichPanel || !field) return;
      enrichPanel.openField(field);
    };
    const createPlannedSubtasks = async (planned) => {
      if (creatingChild || aiApplying || closing || !session || !dialog.open || taskId !== id || detailGeneration !== panelGeneration) {
        throw new Error("This task is no longer active. Reopen it to plan subtasks.");
      }
      creatingChild = true;
      try {
        if (!await commit()) throw new Error("Save the parent task before adding subtasks.");
        const parent = store.task(id);
        if (!parent || !canAddSubtask(parent)) throw new Error("Subtasks can only be added to an active top-level task.");
        await store.mutate(`/api/tasks/${encodeURIComponent(id)}/subtasks`, { method: "POST", body: { subtasks: planned } });
        refreshChildren();
      } finally {
        creatingChild = false;
      }
    };
    subtaskPlanPanel = createSubtaskPlanPopup({
      taskId: id,
      projectTitle: planningProject?.name || "",
      getContext: () => {
        const data = readForm();
        return {
          status: task.status,
          title: data.title,
          description: data.description,
          attention_action: data.attention_action,
          attention_note: data.attention_note,
          checks: data.checks,
        };
      },
      getRelated,
      applyFields: applyEnrichment,
      createSubtasks: createPlannedSubtasks,
      isActive: () => dialog.open && !closing && taskId === id && detailGeneration === panelGeneration,
      openAiSettings: () => onOpenAiSettings(),
      loadSettings: aiLoadSettings,
      generatePlan: aiPlanSubtasks,
      onCreated: () => {
        if (inboxItemId) {
          try { Promise.resolve(onInboxComplete(inboxItemId, "split")).catch(() => {}); } catch { /* best effort */ }
        }
      },
    });
    openSubtaskPlan = () => {
      if (aiApplying || creatingChild || !subtaskPlanPanel) return;
      subtaskPlanPanel.open();
    };
    aiImproveButton.addEventListener("click", () => {
      if (aiApplying || !enrichPanel) return;
      enrichPanel.openTask();
    });
    dialog.showModal();
    refreshResetSize();
    if (typeof store.artifacts === "function" || typeof store.history === "function") {
      const artifactsTask = typeof store.artifacts === "function"
        ? Promise.resolve(store.artifacts(id)).catch(() => null) : Promise.resolve(null);
      const historyTask = typeof store.history === "function"
        ? Promise.resolve(store.history({ entity_type: "task", entity_id: id })).catch(() => null) : Promise.resolve(null);
      const [loadedArtifacts, loadedEvents] = await Promise.all([artifactsTask, historyTask]);
      if (taskId === id && dialog.open) {
        if (Array.isArray(loadedArtifacts)) artifactRecords = loadedArtifacts;
        if (Array.isArray(loadedEvents) && loadedEvents.length) evidenceRows = evidenceRowsFrom(loadedEvents);
        renderArtifactCards();
      }
    }
    if (!initial.alias.trim()) {
      const requestTitle = readForm().title.trim();
      if (!requestTitle) {
        aliasStatus.textContent = "Add a title to generate an alias, or enter one manually.";
      } else if (pendingAliasRequests.has(id)) {
        aliasStatus.textContent = "Generating alias in background…";
      } else {
        pendingAliasRequests.add(id);
        aliasStatus.textContent = "Generating alias in background…";
        const payload = {
          schema_version: 1,
          request_id: globalThis.crypto.randomUUID(),
          task_id: id,
          title: requestTitle,
          description: readForm().description,
          avoid_aliases: aliasesToAvoid(store.state.projects, planningProject?.id, task),
        };
        Promise.resolve(aiGenerateAlias(payload)).then(async (result) => {
          const alias = normalizeAlias(result?.alias || "");
          if (!alias) return;
          const stored = store.task(id);
          if (!stored) return;
          if (String(stored.alias || "").trim()) return;
          if (taskId === id && dialog.open && form.elements.alias?.value.trim()) return;
          await store.mutate(`/api/tasks/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: { alias, record_log: true },
          });
          if (taskId === id && dialog.open && form.elements.alias && !form.elements.alias.value.trim()) {
            form.elements.alias.value = alias;
            const status = document.getElementById("alias-status");
            if (status) status.textContent = "Alias generated and saved.";
            session?.update(readForm(), { autosave: false });
          }
        }).catch(() => {
          if (taskId === id && dialog.open && !form.elements.alias?.value.trim()) {
            const status = document.getElementById("alias-status");
            if (status) status.textContent = "Alias was not generated automatically; enter one manually.";
          }
        }).finally(() => { pendingAliasRequests.delete(id); });
      }
    }
    if (ai === "task") {
      if (inboxDraft) enrichPanel?.openTaskResult?.(inboxDraft);
      else enrichPanel?.openTask?.();
    } else if (typeof ai === "string" && ai) {
      openEnrichPanel(ai);
    }
    if (inboxSplit) subtaskPlanPanel?.openWithResult?.(inboxSplit);
    else if (subtaskPlan) openSubtaskPlan();
    if (attention) focusAttention();
    else if (scope) { scopePanel.focus(); }
    else if (checkId || checks && (current.length || task.status === "backlog")) selectCheck(checkId || current[0]?.id || "pain");
    else if (!ai && !inboxSplit && !subtaskPlan) form.querySelector('[name="title"]')?.focus();
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); close(); });
  const markEdited = (event) => { if (event.target.dataset.check) editedChecks.add(event.target.dataset.check); };
  form.addEventListener("input", (event) => { if (session && !event.isComposing) { markEdited(event); session.update(readForm()); refreshChecks(); } });
  form.addEventListener("compositionend", (event) => { if (session) { markEdited(event); session.update(readForm()); refreshChecks(); } });
  form.addEventListener("change", (event) => { if (session) { markEdited(event); session.update(readForm(), { autosave: false }); refreshChecks(); session.save().catch(() => {}); } });
  form.addEventListener("focusout", () => { if (session && !closing) { session.update(readForm(), { autosave: false }); session.save().catch(() => {}); } });
  form.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); close(); } });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  // Native resize grips also target the dialog. Only a click that starts and
  // finishes on the backdrop may close it, never a resize release or drag-out.
  let backdropStart = null;
  const outsideDialog = (event) => {
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  dialog.addEventListener("pointerdown", (event) => {
    backdropStart = event.target === dialog && event.button === 0 && outsideDialog(event)
      ? { x: event.clientX, y: event.clientY } : null;
  });
  dialog.addEventListener("pointercancel", () => { backdropStart = null; });
  dialog.addEventListener("close", () => { backdropStart = null; });
  dialog.addEventListener("click", (event) => {
    const start = backdropStart;
    backdropStart = null;
    if (event.target === dialog && start && outsideDialog(event)
      && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 5) close();
  });
  closeButton.addEventListener("click", () => { close(); });
  doneButton.addEventListener("click", () => { close(); });
  retry.addEventListener("click", async () => { if (session) { session.update(readForm(), { autosave: false }); try { await session.save(); } catch { /* Status includes retry and keeps the draft visible. */ } } });
  document.getElementById("detail-history").addEventListener("click", () => { history(); });
  window.addEventListener("beforeunload", (event) => { if (session?.dirty || session?.pending) { event.preventDefault(); event.returnValue = ""; } });
  return { open, close, refreshCollaboration, refreshAi: () => (dialog.open ? Promise.all([enrichPanel?.refreshSettings(), subtaskPlanPanel?.refreshSettings()]).then(() => {}) : Promise.resolve()), get isOpen() { return dialog.open; }, get dirty() { return Boolean(session?.dirty); } };
}
