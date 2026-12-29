/** Today Planner view model, dialog wiring and explicit apply helper. */
import { api } from "./api.mjs";
import { planToday, previewAiPrompt } from "./ai-api.mjs";
import { el, openDialog } from "./ui.mjs";
import { focusState, readsSummary } from "./focus.mjs";
import { formatDay, stageName } from "./workflow.mjs";

const PRIORITY_LABELS = ["Very high", "High", "Medium", "Low"];
const PRIORITY_TONE = ["high", "high", "mid", "low"];

export function priorityInfo(value) {
  const id = Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 3 ? Number(value) : 2;
  return { id, label: PRIORITY_LABELS[id], tone: PRIORITY_TONE[id] };
}

export function formatSuggestedHours(hours) {
  const value = Number(hours);
  if (!Number.isFinite(value) || value <= 0) return "0h";
  const rounded = Math.round(value * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded : rounded}h`;
}

export function planEntries(plan) {
  const urgent = (plan?.urgent || []).map((item) => ({
    key: `urgent:${item.task_id}`, kind: "urgent", item, hours: Number(item.hours) || 0,
  }));
  const candidates = (plan?.candidates || []).map((item) => ({
    key: `candidate:${item.task_id}`, kind: "candidate", item, hours: Number(item.hours) || 0,
  }));
  const seen = new Set();
  return [...urgent, ...candidates].filter((entry) => {
    if (seen.has(entry.item.task_id)) return false;
    seen.add(entry.item.task_id);
    return true;
  });
}

export function defaultCheckedKeys(plan) {
  return planEntries(plan).map((entry) => entry.key);
}

export function summarizeSelection(entries, checkedKeys, freeHours) {
  const checked = entries.filter((entry) => checkedKeys.has(entry.key));
  const rawHours = checked.reduce((sum, entry) => sum + (Number.isFinite(entry.hours) ? entry.hours : 0), 0);
  const hours = Math.round(rawHours * 1e10) / 1e10;
  const free = Number.isFinite(Number(freeHours)) ? Number(freeHours) : 0;
  const over = checked.length > 0 && hours > free + 1e-9;
  const summaryText = over
    ? `Selected ${checked.length} · ${hours.toFixed(1)}h — over free time by ${(hours - free).toFixed(1)}h`
    : `Selected ${checked.length} · ${hours.toFixed(1)} / ${free.toFixed(1)}h free`;
  return { count: checked.length, hours, free, over, summaryText, checked };
}

export function urgentReminder(plan, checkedKeys) {
  const left = (plan?.urgent || []).filter((item) => !checkedKeys.has(`urgent:${item.task_id}`));
  if (!left.length) return "";
  const names = left.map((item) => `“${item.title}”`).join(", ");
  return `${left.length} urgent board signal${left.length === 1 ? "" : "s"} left out of today's plan: ${names}. Pick ${left.length === 1 ? "it" : "them"} or acknowledge and leave ${left.length === 1 ? "it" : "them"} for later.`;
}

export function sourceLabel(item) {
  const source = item?.source || {};
  if (source.type === "focus_match") return `Focus match · “${source.quote || ""}”`;
  return `Board signal · ${source.evidence || "board record"}`;
}

export function planSubtitle(plan) {
  const board = plan?.board || {};
  const projects = Number(board.projects) || 0;
  const open = Number(board.open_tasks) || 0;
  const subtasks = Number(board.subtasks) || 0;
  const used = Number(board.today_used) || 0;
  const remaining = Number(board.remaining) || 0;
  const capacity = Number(board.daily_bandwidth) || 0;
  const freeText = remaining < 0 ? `${Math.abs(remaining).toFixed(1)}h over of ${capacity}h shared bandwidth` : `${remaining.toFixed(1)}h free of ${capacity}h shared bandwidth`;
  return `${projects} project${projects === 1 ? "" : "s"} · ${open} open task${open === 1 ? "" : "s"} (${subtasks} subtask${subtasks === 1 ? "" : "s"}) · ${used.toFixed(1)}h already in Today · ${freeText}`;
}

export function staleBannerText(plan) {
  const focus = plan?.focus || {};
  if (!focus.stale) return "";
  if (focus.stale_days != null) return `Your focus note is ${focus.stale_days} days old. Treat matches as weaker, or edit it before applying.`;
  return "Your focus note is stale (older than 7 days). Treat matches as weaker, or edit it before applying.";
}

export function planMemoryNote(plan) {
  const board = plan?.board || {};
  const projects = Number(board.projects) || 0;
  const open = Number(board.open_tasks) || 0;
  const urgent = (plan?.urgent || []).length;
  if (!plan?.focus?.present) {
    return `No focus note — planning from board signals, history and dependencies only. Scanned ${open} open task${open === 1 ? "" : "s"} across ${projects} project${projects === 1 ? "" : "s"}; ${urgent} deterministic urgent signal${urgent === 1 ? "" : "s"} cannot be suppressed.`;
  }
  return `Combined your focus with the whole board: ${open} open task${open === 1 ? "" : "s"} across ${projects} project${projects === 1 ? "" : "s"} scanned; ${urgent} deterministic urgent signal${urgent === 1 ? "" : "s"} pinned independently and never suppressed. Missing, conflicting or stale items are flagged.`;
}

export function buildPlanView(plan, checkedKeys, { replaceRelated = false, needsReplace = false } = {}) {
  const entries = planEntries(plan);
  const freeHours = Number(plan?.board?.remaining) || 0;
  const summary = summarizeSelection(entries, checkedKeys, freeHours);
  const checkedSet = checkedKeys instanceof Set ? checkedKeys : new Set(checkedKeys || []);
  const decorate = (entry) => {
    const item = entry.item;
    const priority = priorityInfo(item.priority);
    return {
      ...entry,
      checked: checkedSet.has(entry.key),
      off: !checkedSet.has(entry.key),
      priorityLabel: priority.label,
      priorityTone: priority.tone,
      priorityClass: `p${priority.id}`,
      statusLabel: stageName(item.status),
      dueLabel: item.deadline ? `Due ${formatDay(item.deadline)}` : "",
      isSubtask: Boolean(item.parent_id),
      sourceText: sourceLabel(item),
      sourceClass: item.source?.type === "focus_match" ? "focus-match" : "board-signal",
      allocLabel: formatSuggestedHours(entry.hours),
    };
  };
  const urgent = entries.filter((entry) => entry.kind === "urgent").map(decorate);
  const candidates = entries.filter((entry) => entry.kind === "candidate").map(decorate);
  const focus = focusState({ text: plan?.focus?.text || "", updated_at: plan?.focus?.updated_at || null });
  const selectionBlocked = summary.count === 0 || summary.over || (needsReplace && !replaceRelated);
  return {
    subtitle: planSubtitle(plan),
    focus: {
      present: Boolean(plan?.focus?.present),
      text: plan?.focus?.text || "",
      metaLabel: focus.hasFocus ? focus.metaLabel : "Not written yet",
      stale: Boolean(plan?.focus?.stale),
      staleDays: plan?.focus?.stale_days ?? null,
    },
    reads: readsSummary(plan?.reads),
    memoryNote: planMemoryNote(plan),
    staleText: staleBannerText(plan),
    warnings: Array.isArray(plan?.warnings) ? plan.warnings : [],
    urgent,
    urgentReminder: urgentReminder(plan, checkedSet),
    candidates,
    empty: candidates.length === 0 && urgent.length === 0,
    beyond: Array.isArray(plan?.beyond) ? plan.beyond : [],
    decisions: Array.isArray(plan?.decisions) ? plan.decisions : [],
    selectedCount: summary.count,
    selectedHours: summary.hours,
    freeHours: summary.free,
    over: summary.over,
    summaryText: summary.summaryText,
    addLabel: summary.count ? `Add ${summary.count} to Today` : "Add to Today",
    selectionBlocked,
    needsReplace,
    replaceRelated,
  };
}

export function buildApplyItems(plan, checkedKeys) {
  return planEntries(plan)
    .filter((entry) => checkedKeys.has(entry.key))
    .filter((entry) => entry.item?.task_id && entry.item?.project_id)
    .map((entry) => ({
      task_id: entry.item.task_id,
      project_id: entry.item.project_id,
      bandwidth: Number(entry.hours),
    }))
    .filter((item) => Number.isFinite(item.bandwidth) && item.bandwidth > 0);
}

/** Explicit local apply: always uses the store snapshot mutation queue. */
export function applyPlanSelection(store, items, { replaceRelated = false, force = false } = {}) {
  if (!store || typeof store.mutate !== "function") throw new Error("The board store is unavailable; reload before adding tasks.");
  const body = {
    items: (items || []).map((item) => ({ task_id: item.task_id, project_id: item.project_id, bandwidth: item.bandwidth })),
    replace_related: Boolean(replaceRelated),
    force: Boolean(force),
  };
  return store.mutate("/api/today-plan/apply", { method: "POST", body });
}

export function planBadgeView(scan) {
  const count = Number(scan?.urgent_count) || 0;
  return {
    count,
    hidden: count === 0,
    text: count === 1 ? "1 urgent" : `${count} urgent`,
    title: count
      ? `Plan today across all projects · ${count} urgent board signal${count === 1 ? "" : "s"} not in Today`
      : "Plan today across all projects",
  };
}

export function createTodayPlanner({
  store,
  plan = (payload, options) => planToday(payload, options),
  previewPrompt = (kind, request, options) => previewAiPrompt(kind, request, options),
  loadScan = () => api("/api/today-plan/scan"),
  onEditFocus = () => {},
  onApplied = () => {},
  notify = () => {},
} = {}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("today-plan-dialog"), openButton = $("open-today-plan"), badge = $("plan-badge");
  const closeButton = $("today-plan-close"), cancelButton = $("today-plan-cancel"), addButton = $("today-plan-add");
  const retryButton = $("today-plan-retry"), retryRow = $("today-plan-retry-row");
  const subtitleNode = $("today-plan-subtitle"), statusNode = $("today-plan-status");
  const errorNode = $("today-plan-error"), content = $("today-plan-content");
  const focusStrip = $("today-plan-focus-strip"), staleNode = $("today-plan-stale"), memoryNode = $("today-plan-memory");
  const warningsNode = $("today-plan-warnings"), urgentBox = $("today-plan-urgent"), urgentList = $("today-plan-urgent-list");
  const urgentNote = $("today-plan-urgent-note"), summaryNode = $("today-plan-summary");
  const candidatesNode = $("today-plan-candidates"), emptyNode = $("today-plan-empty");
  const beyondSection = $("today-plan-beyond"), beyondList = $("today-plan-beyond-list");
  const decisionsSection = $("today-plan-decisions"), decisionsList = $("today-plan-decisions-list");
  const conflictNode = $("today-plan-conflict"), promptDetails = $("today-plan-prompt-details"), promptPre = $("today-plan-prompt");

  let scan = null, scanSequence = 0;
  let planSequence = 0, promptSequence = 0;
  let currentPlan = null, checked = new Set(), lastPayload = null;
  let requestController = null, promptController = null;
  let loading = false, busy = false, applying = false;
  let errorMessage = "", errorCode = "", conflict = null, needsReplace = false, replaceRelated = false;
  let promptText = "", promptError = "";

  function renderBadge() {
    const view = planBadgeView(scan);
    if (badge) {
      badge.hidden = view.hidden;
      badge.textContent = view.text;
    }
    if (openButton) openButton.title = view.title;
  }

  async function refreshScan() {
    const sequence = ++scanSequence;
    try {
      const result = await loadScan();
      if (sequence !== scanSequence) return null;
      scan = result;
      renderBadge();
      return result;
    } catch {
      return null;
    }
  }

  function promptDisplayText() {
    if (promptError) return `Prompt preview failed: ${promptError}`;
    if (promptText) return promptText;
    return "Expand View prompt to load the exact system and user prompt sent to the local model.";
  }

  function renderPrompt() {
    if (promptPre) promptPre.textContent = promptDisplayText();
  }

  function focusSelectedCheckbox(key) {
    if (!dialog) return;
    const target = [...dialog.querySelectorAll("[data-plan-key]")].find((input) => input.dataset.planKey === key);
    target?.focus();
  }

  function planCard(entry) {
    const checkbox = el("input", {
      type: "checkbox", "data-plan-key": entry.key, "aria-label": `Add ${entry.item.title} to Today`, checked: entry.checked,
    });
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) checked.add(entry.key); else checked.delete(entry.key);
      replaceRelated = false;
      needsReplace = false;
      conflict = null;
      errorMessage = "";
      render();
      focusSelectedCheckbox(entry.key);
    });
    const tags = [
      el("strong", {}, [entry.item.title]),
      el("span", { class: "plan-tag project" }, [entry.item.project_name || entry.item.project_id || "Project"]),
      el("span", { class: `plan-tag ${entry.priorityTone}` }, [entry.priorityLabel]),
      el("span", { class: "plan-tag" }, [entry.statusLabel]),
      entry.dueLabel ? el("span", { class: "plan-tag" }, [entry.dueLabel]) : null,
      entry.isSubtask ? el("span", { class: "plan-tag subtask" }, ["Subtask"]) : null,
      entry.kind === "urgent" ? el("span", { class: "plan-tag urgent" }, [entry.item.evidence]) : null,
    ];
    return el("label", { class: `plan-card ${entry.priorityClass}${entry.off ? " is-off" : ""}` }, [
      checkbox,
      el("div", { class: "main" }, [
        el("div", { class: "plan-top" }, tags),
        el("p", { class: "reason" }, [entry.item.reason || ""]),
        el("span", { class: `plan-source ${entry.sourceClass}` }, [entry.sourceText]),
      ]),
      el("div", { class: "alloc" }, [el("b", {}, [entry.allocLabel]), "suggested"]),
    ]);
  }

  function renderFocusStrip(view) {
    focusStrip.replaceChildren();
    focusStrip.className = view.focus.present ? "focus-strip" : "focus-strip is-empty";
    const editButton = el("button", { class: "fs-edit", type: "button" }, [view.focus.present ? "Edit" : "Add focus"]);
    editButton.addEventListener("click", () => {
      close();
      onEditFocus();
    });
    const head = el("div", { class: "fs-head" }, [el("span", { class: "eyebrow" }, ["Your focus · all projects"])]);
    if (view.focus.present) {
      head.append(el("span", { class: `fs-meta${view.focus.stale ? " warn" : ""}` }, [view.focus.metaLabel]));
      head.append(editButton);
      focusStrip.append(head, el("p", { class: "fs-raw" }, [view.focus.text]));
      focusStrip.append(el("p", { class: "fs-read" }, [
        el("b", {}, ["AI reads"]),
        ` · ${view.reads || "No short reads returned."}`,
      ]));
    } else {
      head.append(editButton);
      focusStrip.append(head, el("p", { class: "fs-empty" }, ["No focus note yet. Planning from board signals, history and dependencies only."]));
    }
  }

  function renderConflict() {
    conflictNode.replaceChildren();
    conflictNode.hidden = !conflict;
    if (!conflict) return;
    const header = el("div", { class: "ctitle" }, ["Could not add to Today"]);
    conflictNode.append(header);
    for (const item of conflict.conflicts || []) {
      conflictNode.append(el("p", {}, [item.message || "This item conflicts with the current Today state."]));
    }
    if (needsReplace) {
      const check = el("input", { type: "checkbox", name: "replace-related", checked: replaceRelated });
      check.addEventListener("change", () => { replaceRelated = check.checked; render(); });
      conflictNode.append(el("label", { class: "checkbox-field" }, [
        check,
        el("span", {}, ["Replace the related parent/subtask Today entries with these selections"]),
      ]));
    }
  }

  function render() {
    const view = currentPlan ? buildPlanView(currentPlan, checked, { replaceRelated, needsReplace }) : null;
    subtitleNode.textContent = view ? view.subtitle
      : loading ? "Reading all projects, Today allocations and your focus…"
        : errorMessage ? "Today plan could not be prepared." : "Preparing your plan…";
    statusNode.textContent = loading ? "Preparing your plan across all projects…" : "";
    statusNode.hidden = !loading;
    errorNode.textContent = conflict ? "" : errorMessage;
    errorNode.hidden = !errorMessage || Boolean(conflict);
    retryRow.hidden = !(errorMessage && !loading && !applying);
    retryButton.disabled = busy || applying;
    closeButton.disabled = applying;
    cancelButton.disabled = applying;
    content.hidden = !view;
    if (!view) {
      addButton.textContent = "Add to Today";
      addButton.disabled = true;
      renderPrompt();
      return;
    }
    renderFocusStrip(view);
    staleNode.textContent = view.staleText;
    staleNode.hidden = !view.staleText;
    memoryNode.textContent = view.memoryNote;
    warningsNode.textContent = view.warnings.join(" ");
    warningsNode.hidden = !view.warnings.length;
    urgentBox.hidden = view.urgent.length === 0;
    urgentList.replaceChildren(...view.urgent.map(planCard));
    urgentNote.textContent = view.urgentReminder;
    urgentNote.hidden = !view.urgentReminder;
    summaryNode.textContent = view.summaryText;
    summaryNode.classList.toggle("is-over", view.over);
    candidatesNode.replaceChildren(...view.candidates.map(planCard));
    emptyNode.hidden = !view.empty;
    beyondSection.hidden = view.beyond.length === 0;
    beyondList.replaceChildren(...view.beyond.map((item) => el("p", {}, [
      el("b", {}, [item.kind === "milestone" ? `Milestone “${item.title}”` : `“${item.title}”`]),
      ` · ${item.project_name || item.project_id || "Project"} · ${item.evidence || "board signal"}`,
    ])));
    decisionsSection.hidden = view.decisions.length === 0;
    decisionsList.replaceChildren(...view.decisions.map((text) => el("p", {}, [text])));
    renderConflict();
    renderPrompt();
    addButton.textContent = applying ? "Adding…" : view.addLabel;
    addButton.disabled = loading || busy || applying || view.selectionBlocked;
  }

  function resetPrompt() {
    promptSequence += 1;
    promptController?.abort();
    promptController = null;
    promptText = "";
    promptError = "";
    if (promptDetails) promptDetails.open = false;
  }

  function reset() {
    planSequence += 1;
    requestController?.abort();
    requestController = null;
    currentPlan = null;
    checked = new Set();
    lastPayload = null;
    loading = false; busy = false; applying = false;
    errorMessage = ""; errorCode = ""; conflict = null; needsReplace = false; replaceRelated = false;
    resetPrompt();
  }

  async function loadPromptPreview() {
    if (!lastPayload || !promptDetails?.open) return;
    const sequence = ++promptSequence;
    promptController?.abort();
    promptController = new AbortController();
    promptText = "";
    promptError = "";
    promptText = "Loading prompt…";
    renderPrompt();
    try {
      const result = await previewPrompt("today_plan", lastPayload, { signal: promptController.signal });
      if (sequence !== promptSequence || !promptDetails.open) return;
      promptText = `System prompt\n${String(result.system_prompt ?? "")}\n\nUser prompt\n${String(result.user_prompt ?? "")}`;
      promptError = "";
    } catch (error) {
      if (sequence !== promptSequence) return;
      if (error?.code === "cancelled") return;
      promptError = error?.message || String(error);
      promptText = "";
    }
    renderPrompt();
  }

  async function generate() {
    requestController?.abort();
    const payload = { schema_version: 1, request_id: globalThis.crypto.randomUUID() };
    lastPayload = payload;
    requestController = new AbortController();
    const sequence = ++planSequence;
    currentPlan = null;
    checked = new Set();
    loading = true; busy = true; applying = false;
    errorMessage = ""; errorCode = ""; conflict = null; needsReplace = false; replaceRelated = false;
    resetPrompt();
    render();
    try {
      const result = await plan(payload, { signal: requestController.signal });
      if (sequence !== planSequence || !dialog?.open) return;
      if (!result || result.schema_version !== 1 || result.request_id !== payload.request_id) {
        throw new Error("The AI returned an unexpected Today plan response.");
      }
      currentPlan = result;
      checked = new Set(defaultCheckedKeys(result));
      loading = false; busy = false;
      render();
      if (promptDetails?.open) loadPromptPreview();
    } catch (error) {
      if (sequence !== planSequence) return;
      loading = false; busy = false;
      if (error?.code === "cancelled") return;
      errorMessage = error?.message || String(error);
      errorCode = error?.code || "";
      render();
    }
  }

  function open() {
    if (dialog?.open) return;
    reset();
    render();
    openDialog("today-plan-dialog");
    generate();
  }

  function close() {
    if (applying) return;
    planSequence += 1;
    requestController?.abort();
    requestController = null;
    reset();
    if (dialog?.open) dialog.close();
  }

  async function addSelected() {
    if (!currentPlan || loading || busy || applying) return;
    const view = buildPlanView(currentPlan, checked, { replaceRelated, needsReplace });
    if (view.selectionBlocked) return;
    const items = buildApplyItems(currentPlan, checked);
    if (!items.length) return;
    const appliedPlan = currentPlan;
    applying = true; busy = true;
    errorMessage = ""; errorCode = ""; conflict = null;
    render();
    try {
      await applyPlanSelection(store, items, { replaceRelated: Boolean(replaceRelated && needsReplace), force: false });
      applying = false; busy = false;
      const count = items.length;
      close();
      onApplied({ count, plan: appliedPlan });
    } catch (error) {
      applying = false; busy = false;
      errorMessage = error?.message || String(error);
      errorCode = error?.code || error?.detail?.code || "";
      if (error?.detail && Array.isArray(error.detail.conflicts)) {
        conflict = error.detail;
        needsReplace = error.detail.conflicts.some((item) => item.code === "replace_related");
        if (!needsReplace) replaceRelated = false;
      } else {
        conflict = null;
      }
      render();
    }
  }

  openButton?.addEventListener("click", open);
  closeButton?.addEventListener("click", close);
  cancelButton?.addEventListener("click", close);
  retryButton?.addEventListener("click", () => { if (!busy && !applying) generate(); });
  addButton?.addEventListener("click", () => addSelected());
  promptDetails?.addEventListener("toggle", () => {
    if (promptDetails.open) loadPromptPreview();
    else {
      promptSequence += 1;
      promptController?.abort();
      promptController = null;
    }
  });
  dialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog?.addEventListener("close", () => {
    if (!applying) {
      planSequence += 1;
      requestController?.abort();
      requestController = null;
      reset();
    }
  });
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog && applying) event.stopImmediatePropagation();
  }, true);

  return { open, close, refreshScan, renderBadge, get state() { return { plan: currentPlan, checked: new Set(checked), loading, errorMessage, conflict }; } };
}
