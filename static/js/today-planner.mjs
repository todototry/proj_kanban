/** Today Planner view model, dialog wiring and explicit apply helper. */
import { api } from "./api.mjs";
import { planToday, previewAiPrompt } from "./ai-api.mjs";
import { el, icon, openDialog } from "./ui.mjs";
import { caresState, readsSummary } from "./cares.mjs";
import { formatDay, stageName, localDay, overdue } from "./workflow.mjs";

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
  const entries = planEntries(plan);
  const free = Math.max(0, Number(plan?.board?.remaining) || 0);
  const order = new Map(PLAN_CATEGORIES.map((category, index) => [category.id, index]));
  const sorted = [...entries].sort((left, right) => {
    const leftOrder = order.get(planCategory(left)) ?? 99;
    const rightOrder = order.get(planCategory(right)) ?? 99;
    return leftOrder - rightOrder;
  });
  const picked = [];
  let used = 0;
  for (const entry of sorted) {
    const hours = Number.isFinite(entry.hours) ? entry.hours : 0;
    if (hours <= 0 || used + hours <= free + 1e-9) {
      picked.push(entry.key);
      used += hours;
    }
  }
  return picked;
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
  if (source.type === "cares_match") return `Cares match · “${source.quote || ""}”`;
  return `Board signal · ${source.evidence || "board record"}`;
}

export const PLAN_CATEGORIES = [
  { id: "cares", label: "Cares" },
  { id: "high", label: "High priority" },
  { id: "push", label: "Needs push" },
  { id: "other", label: "Other" },
];

export function planCategory(entry, today = localDay()) {
  const item = entry?.item || {};
  if (item.source?.type === "cares_match" || (Array.isArray(item.cares_matches) && item.cares_matches.length > 0)) return "cares";
  if (priorityInfo(item.priority).id <= 1) return "high";
  const evidence = [item.evidence, item.reason, ...(Array.isArray(item.evidence_list) ? item.evidence_list : [])].join(" ");
  const urgentWording = /overdue|blocked|urgent|deadline|acceptance|delivering|delivered|asap|紧急|加急|尽快|截止/i.test(evidence);
  if (entry?.kind === "urgent" || item.status === "blocked" || item.status === "delivering" || overdue(item, today) || urgentWording) return "push";
  return "other";
}

export function groupPlanEntries(entries, today = localDay()) {
  const grouped = new Map(PLAN_CATEGORIES.map((category) => [category.id, []]));
  for (const entry of entries || []) grouped.get(planCategory(entry, today)).push(entry);
  return PLAN_CATEGORIES
    .map((category) => ({ ...category, single: category.id === "cares", entries: grouped.get(category.id) }))
    .filter((category) => category.entries.length > 0);
}

export function planSubtitle(plan) {
  const board = plan?.board || {};
  const projects = Number(board.projects) || 0;
  const open = Number(board.open_tasks) || 0;
  const subtasks = Number(board.subtasks) || 0;
  const used = Number(board.today_used) || 0;
  const remaining = Number(board.remaining) || 0;
  const capacity = Number(board.daily_bandwidth) || 0;
  const freeText = remaining < 0 ? `${Math.abs(remaining).toFixed(1)}h over (${capacity}h cap)` : `${remaining.toFixed(1)}h free / ${capacity}h`;
  return `${projects} project${projects === 1 ? "" : "s"} · ${open} open${subtasks ? ` (${subtasks} subtasks)` : ""} · ${used.toFixed(1)}h in Today · ${freeText}`;
}

export function staleBannerText(plan) {
  const cares = plan?.cares || {};
  if (!cares.stale) return "";
  if (cares.stale_days != null) return `Your cares are ${cares.stale_days} days old. Treat matches as weaker, or edit them before applying.`;
  return "Your cares are stale (older than 7 days). Treat matches as weaker, or edit them before applying.";
}

export function planMemoryNote(plan) {
  const board = plan?.board || {};
  const projects = Number(board.projects) || 0;
  const open = Number(board.open_tasks) || 0;
  const urgent = (plan?.urgent || []).length;
  if (!plan?.cares?.present) {
    return `No cares yet — planning from board signals, history and dependencies only. Scanned ${open} open task${open === 1 ? "" : "s"} across ${projects} project${projects === 1 ? "" : "s"}; ${urgent} deterministic urgent signal${urgent === 1 ? "" : "s"} cannot be suppressed.`;
  }
  return `Combined your cares with the whole board: ${open} open task${open === 1 ? "" : "s"} across ${projects} project${projects === 1 ? "" : "s"} scanned; ${urgent} deterministic urgent signal${urgent === 1 ? "" : "s"} pinned independently and never suppressed. Missing, conflicting or stale items are flagged.`;
}

export function buildPlanView(plan, checkedKeys, { replaceRelated = false, needsReplace = false } = {}) {
  const entries = planEntries(plan);
  const freeHours = Number(plan?.board?.remaining) || 0;
  const summary = summarizeSelection(entries, checkedKeys, freeHours);
  const checkedSet = checkedKeys instanceof Set ? checkedKeys : new Set(checkedKeys || []);
  const decorate = (entry) => {
    const item = entry.item;
    const priority = priorityInfo(item.priority);
    const chips = [];
    if (item.status === "blocked") chips.push({ text: "Blocked", cls: "blocked" });
    if (item.status === "delivering") chips.push({ text: "Delivering", cls: "delivering" });
    if (item.attention_action === "at_risk") chips.push({ text: "At Risk", cls: "overdue" });
    if (item.attention_action === "follow_up") chips.push({ text: "Follow up", cls: "warn" });
    const evidence = item.evidence || (item.source?.type === "board_signal" ? item.source.evidence : "");
    const dueLabel = item.deadline ? `Due ${formatDay(item.deadline)}` : "";
    const caresQuote = item.source?.type === "cares_match"
      ? (item.source.quote || "")
      : (Array.isArray(item.cares_matches) ? (item.cares_matches[0] || "") : "");
    const sourceCompact = caresQuote ? `Cares · “${caresQuote}”` : (evidence || dueLabel || "Board signal");
    return {
      ...entry,
      checked: checkedSet.has(entry.key),
      off: !checkedSet.has(entry.key),
      priorityLabel: priority.label,
      priorityTone: priority.tone,
      priorityClass: `p${priority.id}`,
      statusLabel: stageName(item.status),
      dueLabel,
      isSubtask: Boolean(item.parent_id),
      chips: chips.slice(0, 2),
      sourceText: sourceLabel(item),
      sourceCompact,
      sourceClass: caresQuote ? "cares-match" : "board-signal",
      allocLabel: formatSuggestedHours(entry.hours),
    };
  };
  const decorated = entries.map(decorate);
  const urgent = decorated.filter((entry) => entry.kind === "urgent");
  const candidates = decorated.filter((entry) => entry.kind === "candidate");
  const tabs = groupPlanEntries(decorated);
  const cares = caresState({ text: plan?.cares?.text || "", updated_at: plan?.cares?.updated_at || null });
  const selectionBlocked = Boolean(plan?.inbox_stale) || summary.count === 0 || summary.over || (needsReplace && !replaceRelated);
  return {
    subtitle: planSubtitle(plan),
    cares: {
      present: Boolean(plan?.cares?.present),
      text: plan?.cares?.text || "",
      metaLabel: cares.hasCares ? cares.metaLabel : "Not written yet",
      stale: Boolean(plan?.cares?.stale),
      staleDays: plan?.cares?.stale_days ?? null,
    },
    reads: readsSummary(plan?.reads),
    memoryNote: planMemoryNote(plan),
    staleText: plan?.inbox_stale ? "This prepared Inbox plan is stale. Generate a fresh plan before adding tasks; cached suggestions remain available for review." : staleBannerText(plan),
    warnings: Array.isArray(plan?.warnings) ? plan.warnings : [],
    urgent,
    urgentReminder: urgentReminder(plan, checkedSet),
    candidates,
    tabs,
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
export function applyPlanSelection(store, items, { replaceRelated = false, force = false, inboxItemId = null } = {}) {
  if (!store || typeof store.mutate !== "function") throw new Error("The board store is unavailable; reload before adding tasks.");
  const body = {
    items: (items || []).map((item) => ({ task_id: item.task_id, project_id: item.project_id, bandwidth: item.bandwidth })),
    replace_related: Boolean(replaceRelated),
    force: Boolean(force),
  };
  if (inboxItemId) body.inbox_item_id = inboxItemId;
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
  onEditCares = () => {},
  onApplied = () => {},
  onOpenTask = () => {},
  notify = () => {},
} = {}) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("today-plan-dialog"), openButton = $("open-today-plan"), badge = $("plan-badge");
  const closeButton = $("today-plan-close"), cancelButton = $("today-plan-cancel"), addButton = $("today-plan-add");
  const retryButton = $("today-plan-retry"), retryRow = $("today-plan-retry-row");
  const subtitleNode = $("today-plan-subtitle"), statusNode = $("today-plan-status");
  const errorNode = $("today-plan-error"), content = $("today-plan-content");
  const caresStrip = $("today-plan-cares-strip"), staleNode = $("today-plan-stale"), memoryNode = $("today-plan-memory");
  const warningsNode = $("today-plan-warnings"), urgentNote = $("today-plan-urgent-note");
  const tabsNode = $("today-plan-tabs"), planPanel = $("today-plan-tab-panel");
  const listNode = $("today-plan-list"), morePanel = $("today-plan-more"), emptyNode = $("today-plan-empty");
  const readsNode = $("today-plan-reads"), footerSummary = $("today-plan-footer-summary");
  const beyondSection = $("today-plan-beyond"), beyondList = $("today-plan-beyond-list"), beyondCount = $("today-plan-beyond-count");
  const decisionsSection = $("today-plan-decisions"), decisionsList = $("today-plan-decisions-list"), decisionsCount = $("today-plan-decisions-count");
  const conflictNode = $("today-plan-conflict"), promptDetails = $("today-plan-prompt-details"), promptPre = $("today-plan-prompt");

  let scan = null, scanSequence = 0;
  let planSequence = 0, promptSequence = 0;
  let currentPlan = null, checked = new Set(), lastPayload = null;
  let requestController = null, promptController = null;
  let loading = false, busy = false, applying = false;
  let errorMessage = "", errorCode = "", conflict = null, needsReplace = false, replaceRelated = false;
  let promptText = "", promptError = "";
  let activeTab = "", urgedOff = new Set();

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
      if (entry.kind === "urgent") {
        if (checkbox.checked) urgedOff.delete(entry.key); else urgedOff.add(entry.key);
      }
      replaceRelated = false;
      needsReplace = false;
      conflict = null;
      errorMessage = "";
      render();
      focusSelectedCheckbox(entry.key);
    });
    const meta = [
      el("span", { class: "plan-project" }, [entry.item.project_name || entry.item.project_id || "Project"]),
      el("span", { class: `plan-pri ${entry.priorityTone}` }, [entry.priorityLabel]),
      ...entry.chips.map((chip) => el("span", { class: `plan-chip ${chip.cls}` }, [chip.text])),
      el("span", { class: `plan-source ${entry.sourceClass}` }, [entry.sourceCompact]),
    ];
    const details = el("button", {
      type: "button", class: "plan-details", "data-plan-details": entry.item.task_id,
      "aria-label": `Open task details for ${entry.item.title}`, title: "Open task details",
    }, [icon("info", 14)]);
    details.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpenTask(entry.item.task_id, entry.item);
    });
    return el("div", { class: `plan-card ${entry.priorityClass}${entry.off ? " is-off" : ""}`, "data-task-id": entry.item.task_id, title: entry.item.reason || entry.item.title || "" }, [
      el("label", { class: "plan-select" }, [
        checkbox,
        el("div", { class: "main" }, [
          el("div", { class: "plan-row" }, [
            el("span", { class: "plan-title" }, [entry.item.title]),
            el("span", { class: "alloc", title: "Suggested hours" }, [entry.allocLabel]),
          ]),
          el("div", { class: "plan-meta" }, meta),
        ]),
      ]),
      details,
    ]);
  }

  function renderTabs(view) {
    if (!tabsNode) return;
    const categories = view?.tabs || [];
    const categoryIds = categories.map((category) => category.id);
    if (activeTab !== "more" && !categoryIds.includes(activeTab)) activeTab = categoryIds[0] || "more";
    const buttons = categories.map((category) => {
      const active = activeTab === category.id;
      const button = el("button", {
        type: "button", class: `plan-tab${active ? " is-active" : ""}`, role: "tab",
        "aria-selected": String(active), "data-plan-tab": category.id,
      }, [category.label, el("span", { class: "plan-tab-count" }, [String(category.entries.length)])]);
      button.addEventListener("click", () => { activeTab = category.id; render(); });
      return button;
    });
    const moreButton = el("button", {
      type: "button", class: `plan-tab plan-tab-more${activeTab === "more" ? " is-active" : ""}`, role: "tab",
      "aria-selected": String(activeTab === "more"), "data-plan-tab": "more",
    }, ["More"]);
    moreButton.addEventListener("click", () => { activeTab = "more"; render(); });
    buttons.push(moreButton);
    tabsNode.replaceChildren(...buttons);
  }

  function renderCaresStrip(view) {
    caresStrip.replaceChildren();
    caresStrip.className = view.cares.present ? "cares-strip" : "cares-strip is-empty";
    const editButton = el("button", { class: "fs-edit", type: "button" }, [view.cares.present ? "Edit" : "Add cares"]);
    editButton.addEventListener("click", () => {
      close();
      onEditCares();
    });
    const copy = el("div", { class: "copy" }, [
      el("span", { class: "eyebrow" }, ["Your cares · all projects"]),
      view.cares.present
        ? el("span", { class: "fs-raw", title: view.cares.text }, [view.cares.text])
        : el("span", { class: "fs-empty" }, ["No cares yet. Planning from board signals, history and dependencies only."]),
    ]);
    caresStrip.append(copy);
    if (view.cares.present) {
      caresStrip.append(el("span", { class: `fs-meta${view.cares.stale ? " warn" : ""}` }, [view.cares.metaLabel]));
    }
    caresStrip.append(editButton);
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
      : loading ? "Reading all projects, Today allocations and your cares…"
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
    renderCaresStrip(view);
    renderTabs(view);
    const activeCategory = (view.tabs || []).find((category) => category.id === activeTab) || null;
    const showingMore = activeTab === "more" || !activeCategory;
    if (planPanel) planPanel.hidden = showingMore;
    if (morePanel) morePanel.hidden = !showingMore;
    staleNode.textContent = view.staleText;
    staleNode.hidden = !view.staleText;
    memoryNode.textContent = view.memoryNote;
    if (readsNode) readsNode.textContent = view.reads || "No short reads returned.";
    warningsNode.textContent = view.warnings.join(" ");
    warningsNode.hidden = !view.warnings.length;
    const leftOutUrgent = (view.urgent || []).filter((entry) => !entry.checked && urgedOff.has(entry.key));
    if (leftOutUrgent.length) {
      const names = leftOutUrgent.map((entry) => `“${entry.item.title}”`);
      const preview = names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
      urgentNote.textContent = `${leftOutUrgent.length} urgent board signal${leftOutUrgent.length === 1 ? "" : "s"} left out of today's plan: ${preview}`;
      urgentNote.title = names.join(", ");
    } else {
      urgentNote.textContent = "";
      urgentNote.title = "";
    }
    urgentNote.hidden = leftOutUrgent.length === 0;
    if (footerSummary) {
      footerSummary.textContent = view.summaryText;
      footerSummary.classList.toggle("is-over", view.over);
    }
    if (listNode) {
      listNode.className = showingMore ? "plan-grid" : `plan-grid${activeCategory.single ? " single" : ""}`;
      listNode.replaceChildren(...(showingMore ? [] : activeCategory.entries.map(planCard)));
    }
    emptyNode.hidden = !view.empty || showingMore;
    if (beyondSection) beyondSection.hidden = view.beyond.length === 0;
    if (beyondCount) beyondCount.textContent = String(view.beyond.length);
    if (beyondList) beyondList.replaceChildren(...view.beyond.map((item) => el("div", { class: "notice-card" }, [
      el("div", { class: "notice-title-row" }, [
        item.kind === "milestone" ? el("span", { class: "plan-chip warn" }, ["Milestone"]) : null,
        el("span", { class: "notice-title", title: item.title || "" }, [item.title || ""]),
      ]),
      el("div", { class: "notice-meta" }, [`${item.project_name || item.project_id || "Project"} · ${item.evidence || "board signal"}`]),
    ])));
    if (decisionsSection) decisionsSection.hidden = view.decisions.length === 0;
    if (decisionsCount) decisionsCount.textContent = String(view.decisions.length);
    if (decisionsList) decisionsList.replaceChildren(...view.decisions.map((text) => el("div", { class: "notice-card decision" }, [
      el("p", {}, [text]),
    ])));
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
    activeTab = "";
    urgedOff = new Set();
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
      if (!result || result.schema_version !== 2 || result.request_id !== payload.request_id) {
        throw new Error("The AI returned an unexpected Today plan response.");
      }
      currentPlan = result;
      checked = new Set(defaultCheckedKeys(result));
      urgedOff = new Set();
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

  function openWithPlan(plan) {
    if (dialog?.open) return;
    reset();
    render();
    openDialog("today-plan-dialog");
    if (!plan || plan.schema_version !== 2) {
      generate();
      return;
    }
    currentPlan = plan;
    checked = new Set(defaultCheckedKeys(plan));
    urgedOff = new Set();
    loading = false; busy = false; applying = false;
    errorMessage = ""; errorCode = ""; conflict = null; needsReplace = false; replaceRelated = false;
    lastPayload = plan.request_id ? { schema_version: 1, request_id: plan.request_id } : null;
    render();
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
      await applyPlanSelection(store, items, { replaceRelated: Boolean(replaceRelated && needsReplace), force: false, inboxItemId: currentPlan.inbox_item_id });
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

  return { open, openWithPlan, close, refreshScan, renderBadge, get state() { return { plan: currentPlan, checked: new Set(checked), loading, errorMessage, conflict }; } };
}
