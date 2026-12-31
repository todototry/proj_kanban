/** Global AI Inbox view model, API helpers and launcher panel wiring. */
import { aiRequest, AI_GENERATION_TIMEOUT_MS, AI_METADATA_TIMEOUT_MS } from "./ai-api.mjs";
import { el, icon } from "./ui.mjs";
import { stageName } from "./workflow.mjs";
import { createAutomationSettings } from "./automation-settings.mjs";

export const INBOX_TABS = [
  { id: "open", label: "Open", state: "open" },
  { id: "later", label: "Later", state: "snoozed" },
  { id: "ignored", label: "Ignored", state: "ignored" },
  { id: "done", label: "Done", state: "done" },
  { id: "activity", label: "Activity" },
];
export const SNOOZE_OPTIONS = [
  { hours: 4, label: "4h" },
  { hours: 24, label: "1d" },
  { hours: 72, label: "3d" },
];
export const SHORT_ACTION_LABELS = {
  open_task: "Open",
  prepare_plan: "Launch agent",
  draft: "AI improve",
  split_plan: "Plan subtasks",
  open_today_planner: "Today",
  prepare_today_plan: "Today plan",
  open_run_review: "Review result",
  create_task: "Create task",
  open_cares: "Cares",
  open_milestone: "Milestone",
  open_today_plan: "Review plan",
  view_task: "View task", view_subtasks: "View subtasks", view_today: "View Today",
  view_run: "View run", view_execution: "View details",
};
export const SEVERITY_LABELS = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
export const TIER_LABELS = {
  read_only: "Read only",
  draft: "Review draft",
  prepare_plan: "Prepared plan",
  board_write: "Board write",
};
export const FIELD_LABELS = {
  title: "Title", description: "Description", attention_note: "Attention note",
  "checks.pain": "Pain", "checks.value": "Value", "checks.scope": "Scope",
  "checks.deliverable": "Deliverable", "checks.criteria": "Criteria", "checks.who": "Who",
  "checks.ship": "Ship", "checks.approach": "Approach", "checks.find": "Find",
  "checks.risk": "Risk", "checks.stuck": "Stuck", "checks.wait": "Dependency",
  "checks.verify": "Verify", "checks.fit": "Fit", "checks.next": "Next",
};

const ACTION_LABELS = {
  ignore: "Ignored", snooze: "Snoozed", restore: "Restored", draft_generated: "Draft ready",
  draft_failed: "Draft failed", draft_applied: "Draft applied", draft_apply_failed: "Draft apply failed",
  draft_discarded: "Draft discarded", plan_prepared: "Plan prepared", plan_prepare_failed: "Plan prepare failed",
  plan_approved: "Plan launched", plan_approve_failed: "Plan launch failed", plan_discarded: "Plan discarded",
  scan_completed: "Scan completed", scan_failed: "Scan failed", ai_scan_enriched: "AI scan enriched",
  ai_scan_failed: "AI scan failed", today_plan_prepared: "Today plan ready", today_plan_failed: "Today plan failed",
  today_plan_applied: "Today plan applied", split_prepared: "Split ready", split_prepare_failed: "Split prepare failed",
  split_created: "Subtasks created", split_create_failed: "Subtask creation failed", split_discarded: "Split discarded",
  idea_task_created: "Insight task created", idea_task_failed: "Insight task failed",
  run_result_handled: "Run result handled", run_cancelled: "Run cancelled", settings_updated: "Settings updated",
  item_ignored: "Ignored", item_snoozed: "Snoozed", item_restored: "Restored",
  interrupted_recovered: "Interrupted run recovered",
};

export function severityLabel(severity) { return SEVERITY_LABELS[severity] || "Normal"; }
export function actionLabel(action) { return action?.label || action?.type || "Open"; }
export function actionShortLabel(action) { return SHORT_ACTION_LABELS[action?.type] || action?.label || "Open"; }
export function stateLabel(item) {
  const state = item?.state || "open";
  if (state === "ignored") return "Ignored";
  if (state === "snoozed") return "Later";
  if (state === "done") return "Done";
  if (item?.run?.status === "running") return "Running";
  if (item?.run?.status === "failed") return "Failed";
  return "Open";
}

export function inboxTabs(projection) {
  const summary = projection?.summary || {};
  const counts = {
    open: Number(summary.open) || 0,
    snoozed: Number(summary.snoozed) || 0,
    ignored: Number(summary.ignored) || 0,
    done: Number(summary.done) || 0,
  };
  const tabs = INBOX_TABS.filter((tab) => {
    if (tab.id === "later") return counts.snoozed > 0;
    if (tab.id === "ignored") return counts.ignored > 0;
    return true;
  });
  return tabs.map((tab) => ({
    ...tab,
    count: tab.id === "activity" ? (projection?.activity?.length || 0) : counts[tab.state] ?? 0,
  }));
}

export function filterInboxItems(projection, tabId) {
  const items = Array.isArray(projection?.items) ? projection.items : [];
  if (tabId === "activity") return [];
  if (tabId === "ready") return items.filter((item) => (item?.state || "open") === "open" && item?.ready);
  const tab = INBOX_TABS.find((entry) => entry.id === tabId);
  const wanted = tab?.state || "open";
  return items.filter((item) => (item?.state || "open") === wanted);
}

export function planApprovalPayload(plan) {
  return {
    plan_id: plan?.plan_id || plan?.detail?.id || "",
    prompt_hash: plan?.prompt_hash || plan?.detail?.prompt_hash || "",
    input_hash: plan?.input_hash || plan?.detail?.input_hash || "",
    confirm: true,
  };
}

export function buildDraftView(draft) {
  if (!draft) return null;
  const changes = (Array.isArray(draft.changes) ? draft.changes : []).map((change) => ({
    field: change.field,
    label: FIELD_LABELS[change.field] || change.field,
    before: String(change.before ?? ""),
    after: String(change.after ?? ""),
    reason: String(change.reason ?? ""),
    kind: change.kind || "wording",
  }));
  const state = draft.state || "pending";
  return {
    id: draft.id,
    state,
    stale: Boolean(draft.stale || state === "stale"),
    summary: String(draft.summary || ""),
    changes,
    questions: Array.isArray(draft.questions) ? draft.questions : [],
    warnings: Array.isArray(draft.warnings) ? draft.warnings : [],
    canApply: state === "pending" && !draft.stale,
    canDiscard: state === "pending" || state === "stale",
    canRegenerate: true,
    appliedFields: Array.isArray(draft.applied_fields) ? draft.applied_fields : [],
  };
}

export function buildPlanView(plan) {
  if (!plan) return null;
  const detail = plan.detail || {};
  const state = plan.state || "prepared";
  const agent = plan.agent || detail.agent || {};
  const agentLabel = agent.id ? `${agent.id}${agent.model ? ` · ${agent.model}` : ""}` : "Agent";
  const stale = Boolean(plan.stale);
  return {
    id: plan.plan_id || detail.id || "",
    state,
    stale,
    agentLabel,
    templateLabel: plan.template_label || detail.template_label || "",
    branch: plan.branch || detail.branch || "",
    worktreePath: plan.worktree_path || detail.worktree_path || "",
    targetName: plan.target?.name || detail.target?.name || "",
    prompt: String(detail.prompt || ""),
    promptHash: plan.prompt_hash || detail.prompt_hash || "",
    inputHash: plan.input_hash || detail.input_hash || "",
    warnings: Array.isArray(plan.warnings) ? plan.warnings : (Array.isArray(detail.warnings) ? detail.warnings : []),
    detailError: plan.detail_error || (state === "prepared" && !detail.prompt ? "Prepared plan details are unavailable; prepare it again." : ""),
    runId: plan.run_id || "",
    runState: plan.run_state || "",
    detail: plan.detail || null,
    canApprove: state === "prepared" && !stale && !plan.detail_error && Boolean(plan.plan_id && plan.prompt_hash && plan.input_hash),
    canDiscard: state === "prepared",
    canPrepare: state !== "prepared",
  };
}

export function buildSplitView(split) {
  if (!split) return null;
  const subtasks = (Array.isArray(split.subtasks) ? split.subtasks : []).map((entry) => ({
    title: String(entry?.title || ""),
    description: String(entry?.description || ""),
    checks: entry?.checks && typeof entry.checks === "object" ? entry.checks : {},
    rationale: String(entry?.rationale || ""),
  }));
  const state = split.state || "pending";
  const stale = Boolean(split.stale || state === "stale");
  const status = split.status || "needs_definition";
  return {
    id: split.id,
    requestId: split.request_id || "",
    taskId: split.task_id || "",
    projectId: split.project_id || "",
    state,
    stale,
    status,
    summary: String(split.summary || ""),
    gaps: Array.isArray(split.gaps) ? split.gaps : [],
    questions: Array.isArray(split.questions) ? split.questions : [],
    warnings: Array.isArray(split.warnings) ? split.warnings : [],
    subtasks,
    createdTaskIds: Array.isArray(split.created_task_ids) ? split.created_task_ids : [],
    canApply: state === "pending" && status === "ready" && !stale && subtasks.length > 0,
    canDiscard: state === "pending" || state === "stale",
    canShowDefinition: state === "pending" && status !== "ready",
  };
}

export function itemView(item) {
  const action = item?.action || {};
  const actions = (Array.isArray(item?.actions) ? item.actions : []).map((entry) => ({
    type: entry.type,
    label: actionLabel(entry),
    shortLabel: actionShortLabel(entry),
    tier: entry.tier,
    eligible: entry.eligible !== false,
    hint: entry.hint || "",
    requiresApproval: Boolean(entry.requires_approval),
  }));
  const primary = {
    type: action.type || "open_task",
    label: actionLabel(action),
    shortLabel: actionShortLabel(action),
    tier: action.tier || "read_only",
    eligible: action.eligible !== false,
    hint: action.hint || "",
    requiresApproval: Boolean(action.requires_approval),
  };
  const secondary = actions.filter((entry) => entry.type !== primary.type);
  const run = item?.run || null;
  const failed = run?.status === "failed";
  const running = run?.status === "running";
  const draft = buildDraftView(item?.result?.draft);
  const plan = buildPlanView(item?.result?.plan);
  const split = buildSplitView(item?.result?.split);
  const createdTask = item?.result?.created_task || null;
  if (failed && run?.kind === "prepare_split" && secondary.some((entry) => entry.type === "split_plan")) {
    const match = secondary.find((entry) => entry.type === "split_plan");
    primary.type = "split_plan"; primary.label = match.label; primary.shortLabel = match.shortLabel; primary.tier = "draft"; primary.eligible = true;
  } else if (failed && run?.kind === "draft" && secondary.some((entry) => entry.type === "draft")) {
    const match = secondary.find((entry) => entry.type === "draft");
    primary.type = "draft"; primary.label = match.label; primary.shortLabel = match.shortLabel; primary.tier = "draft"; primary.eligible = true;
  } else if (failed && run?.kind === "prepare_plan" && secondary.some((entry) => entry.type === "prepare_plan")) {
    const match = secondary.find((entry) => entry.type === "prepare_plan");
    primary.type = "prepare_plan"; primary.label = match.label; primary.shortLabel = match.shortLabel; primary.tier = "prepare_plan"; primary.eligible = match.eligible;
  }
  const topEvidence = Array.isArray(item?.evidence) ? item.evidence.filter((value) => typeof value === "string") : [];
  return {
    id: item?.id,
    key: item?.key,
    kind: item?.kind,
    focus: item?.focus || {},
    execution: item?.execution || null,
    todayPlan: item?.today_plan || null,
    todayStale: Boolean(item?.today_stale),
    destinationProjectId: item?.destination_project_id || null,
    checks: item?.checks || {},
    sourceTaskId: item?.source_task_id || null,
    sourceRunId: item?.source_run_id || null,
    inboxRunId: item?.inbox_run_id || null,
    sourceKind: item?.source_kind || "",
    taskId: item?.task_id || null,
    projectId: item?.project_id || null,
    milestoneId: item?.milestone_id || null,
    runId: item?.run_id || null,
    runView: item?.source?.signals?.some((signal) => ["run_failed", "run_needs_reconciliation"].includes(signal.code)) ? "run" : "review",
    title: item?.title || "Untitled item",
    description: item?.description || item?.next_step || "",
    projectName: item?.project_name || "All projects",
    severity: item?.severity || "normal",
    severityLabel: severityLabel(item?.severity),
    state: item?.state || "open",
    stateLabel: stateLabel(item),
    statusLabel: item?.status === "milestone" ? "Milestone" : item?.status === "board" ? "Board" : item?.status === "idea" ? (item?.source_kind === "run_insight" ? "Insight" : "Idea") : item?.status === "run" ? "Run" : (stageName(item?.status) || ""),
    inToday: Boolean(item?.in_today),
    isSubtask: Boolean(item?.parent_id),
    whyNow: item?.why_now || (topEvidence[0] || "Board signal"),
    whyNowSource: item?.why_now_source || "deterministic",
    nextStep: item?.next_step || action.next_step || "",
    evidence: topEvidence,
    impactScope: item?.impact?.scope || "",
    primary,
    secondary,
    actionHint: primary.hint || "",
    draft,
    plan,
    split,
    createdTask,
    run: run ? {
      id: run.id,
      status: run.status,
      kind: run.kind,
      trigger: run.trigger,
      errorMessage: run.error?.message || run.message || "",
      errorCode: run.error?.code || "",
      startedAt: run.started_at,
      finishedAt: run.finished_at,
    } : null,
    failed,
    running,
    runError: failed ? (run?.error?.message || run?.message || "The last Inbox action failed.") : "",
    snoozedUntil: item?.snoozed_until || null,
    completionNote: item?.completion_note || "",
    aiEnriched: Boolean(item?.ai?.enriched),
    ready: Boolean(item?.ready || plan?.canApprove || item?.maturity?.level === "ready_to_start"),
    maturityLevel: item?.maturity?.level || "",
    maturityLabel: item?.maturity?.label || "",
    maturityReason: item?.maturity?.reason || "",
    maturityScore: item?.maturity?.score ?? null,
    maturityMissing: Array.isArray(item?.maturity?.missing) ? item.maturity.missing : [],
    maturityChecklist: Array.isArray(item?.maturity?.checklist) ? item.maturity.checklist : [],
    splitReasons: Array.isArray(item?.maturity?.split_reasons) ? item.maturity.split_reasons : [],
  };
}

export function inboxStatusView(projection) {
  const scan = projection?.scan || {};
  const ai = scan.ai || {};
  const status = scan.status || (projection?.generated_at ? "succeeded" : "never");
  const warnings = Array.isArray(projection?.warnings) ? projection.warnings : [];
  return {
    status,
    running: status === "running",
    failed: status === "failed",
    errorMessage: scan.error?.message || "",
    errorCode: scan.error?.code || "",
    generatedAt: projection?.generated_at || null,
    trigger: projection?.trigger || scan.trigger || "",
    aiRequested: Boolean(ai.requested),
    aiStatus: ai.status || "skipped",
    aiEnriched: Number(ai.enriched) || 0,
    aiError: ai.error?.message || "",
    warnings,
    label: status === "running" ? "Scanning…" : status === "failed" ? "Scan failed" : projection?.generated_at ? "Updated" : "Not scanned",
  };
}

export function buildInboxView(projection, tabId = "open") {
  let activeTab = tabId || "open";
  const tabs = inboxTabs(projection);
  if (activeTab !== "activity" && !tabs.some((tab) => tab.id === activeTab)) activeTab = tabs[0]?.id || "open";
  const filtered = filterInboxItems(projection, activeTab);
  return {
    activeTab,
    tabs,
    items: filtered.map(itemView),
    activity: activeTab === "activity" ? (Array.isArray(projection?.activity) ? projection.activity : []) : [],
    status: inboxStatusView(projection),
    settings: projection?.settings || {},
    ready: Number(projection?.summary?.ready) || 0,
    empty: activeTab === "activity" ? !(projection?.activity || []).length : filtered.length === 0,
  };
}

export function activityLabel(entry) { return ACTION_LABELS[entry?.action] || entry?.action || "Activity"; }

export function pendingSuggestionCount(projection) {
  return (projection?.items || []).filter((item) => (item.state || "open") === "open" && item.kind !== "execution_notification").length;
}

export function inboxRunRows(projection) {
  return (projection?.runs || []).map((run) => {
    if (run.record) {
      const triggers = { manual: "Manual refresh", startup: "App startup", interval: "Time interval", changes: "Task changes", results: "Agent result", auto: "Automatic", background: "Background" };
      return [run.started_at, triggers[run.trigger] || "Not recorded", run.record.project || "Not recorded", run.record.action_type || "Not recorded", run.record.action_scope || "Not recorded", run.record.changes || "Not recorded", run.record.automatic ? "Yes" : "No"];
    }
    return [run.started_at, run.trigger, "Not recorded", "Not recorded", "Not recorded", run.error?.message || run.message || "Not recorded", "Not recorded"];
  });
}

export function applyDraftToStore(store, itemId, fields = null) {
  if (!store || typeof store.mutate !== "function") throw new Error("The board store is unavailable; reload before applying.");
  const body = Array.isArray(fields) && fields.length ? { fields } : {};
  return store.mutate(`/api/inbox/items/${encodeURIComponent(itemId)}/apply-draft`, { method: "POST", body });
}
export function applySplitToStore(store, itemId) {
  if (!store || typeof store.mutate !== "function") throw new Error("The board store is unavailable; reload before creating subtasks.");
  return store.mutate(`/api/inbox/items/${encodeURIComponent(itemId)}/apply-split`, { method: "POST", body: { confirm: true } });
}
export function createTaskFromIdea(store, itemId) {
  if (!store || typeof store.mutate !== "function") throw new Error("The board store is unavailable; reload before creating a task.");
  return store.mutate(`/api/inbox/items/${encodeURIComponent(itemId)}/create-task`, { method: "POST", body: { confirm: true } });
}

export function createInboxApi(request = aiRequest) {
  const json = (path, options = {}) => request(path, { timeout: AI_METADATA_TIMEOUT_MS, ...options });
  const long = (path, options = {}) => request(path, { timeout: AI_GENERATION_TIMEOUT_MS + 60000, ...options });
  return {
    load: () => json("/api/inbox"),
    refresh: (payload = {}) => long("/api/inbox/refresh", { method: "POST", body: payload, timeout: 360000 }),
    saveSettings: (settings) => json("/api/inbox/settings", { method: "PUT", body: settings }),
    ignore: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/ignore`, { method: "POST" }),
    restore: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/restore`, { method: "POST" }),
    snooze: (id, hours) => json(`/api/inbox/items/${encodeURIComponent(id)}/snooze`, { method: "POST", body: { hours } }),
    complete: (id, kind = "draft", detail = "", fields = null) => json(`/api/inbox/items/${encodeURIComponent(id)}/complete`, { method: "POST", body: { kind, detail, ...(Array.isArray(fields) ? { fields } : {}) } }),
    discardDraft: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/discard-draft`, { method: "POST" }),
    discardPlan: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/discard-plan`, { method: "POST" }),
    draft: (id) => long(`/api/inbox/items/${encodeURIComponent(id)}/draft`, { method: "POST" }),
    prepareSplit: (id) => long(`/api/inbox/items/${encodeURIComponent(id)}/prepare-split`, { method: "POST" }),
    discardSplit: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/discard-split`, { method: "POST" }),
    prepareTodayPlan: () => long("/api/inbox/today-plan/prepare", { method: "POST" }),
    preparePlan: (id) => long(`/api/inbox/items/${encodeURIComponent(id)}/prepare-plan`, { method: "POST" }),
    approvePlan: (id, payload) => long(`/api/inbox/items/${encodeURIComponent(id)}/approve-plan`, { method: "POST", body: payload }),
    cancelScan: () => json("/api/inbox/scan/cancel", { method: "POST" }),
    cancelItem: (id) => json(`/api/inbox/items/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  };
}

function formatWhen(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function rowActionLabel(item, projection = null) {
  if (item.kind === "execution_notification") return item.primary.shortLabel;
  const type = inboxActionType(item, projection);
  if (type === "open_today_plan") return "Review plan";
  if (type === "review_plan") return "Review plan";
  if (type === "review_draft") return "Review draft";
  if (type === "review_split") return "Review split";
  if (item.kind === "idea") return "Create task";
  if (item.kind === "run_review") return "Review result";
  if (item.primary.type === "draft") return "Open task";
  if (item.primary.type === "split_plan") return "Open task";
  if (item.primary.type === "prepare_plan") return "Launch agent";
  if (item.primary.type === "open_today_plan") return "Review plan";
  if (item.primary.type === "open_today_planner" || item.primary.type === "prepare_today_plan") return "Today";
  return item.primary.shortLabel || "Open";
}

/** One action choice shared by the row label and navigation, never generation. */
export function inboxActionType(item, projection = null) {
  if (["open_today_planner", "prepare_today_plan"].includes(item.primary.type)
      && projection?.today_plan?.result?.schema_version === 2 && !projection.today_plan.stale) return "open_today_plan";
  if (item.kind === "task" || !item.kind) {
    if (item.plan?.canApprove && item.plan.detail) return "review_plan";
    if (item.draft?.state === "pending" && !item.draft.stale) return "review_draft";
    if (item.split?.state === "pending" && !item.split.stale) return "review_split";
  }
  return item.primary.type;
}

export function openInboxItem(item, projection, handlers) {
  const type = inboxActionType(item, projection);
  if (type === "retry_generation") return handlers.onRetryGeneration?.();
  if (item.kind === "execution_notification") {
    if (type === "view_run" && item.runId) return handlers.onOpenRun(item.runId, { view: "run", notificationFocus: true });
    if (type === "view_today") return handlers.onViewToday(item.projectId, item.focus);
    if (type === "view_execution") {
      if (item.runId) return handlers.onOpenRun(item.runId, { view: "run", notificationFocus: true });
      return handlers.onViewExecution(item);
    }
    if (item.taskId) return handlers.onOpenTask(item.taskId, { notificationFocus: { ...item.focus, subtasks: type === "view_subtasks" } });
    return handlers.onError(new Error("The result's task is no longer available."));
  }
  if (item.kind === "run_review" || type === "open_run_review") {
    if (item.runId) handlers.onOpenRun(item.runId, { view: item.runView || "review" });
  } else if (item.kind === "idea" || type === "create_task") handlers.onOpenIdea(item);
  else if (item.kind === "today_plan" || type === "open_today_plan") {
    const cached = item.todayPlan ? { result: item.todayPlan, stale: item.todayStale } : projection?.today_plan;
    if (type === "open_today_plan" && cached?.result?.schema_version === 2 && (item.todayPlan || !cached.stale)) handlers.onOpenTodayPlan(item.todayPlan ? { ...cached.result, inbox_stale: Boolean(cached.stale) } : cached.result);
    else handlers.onOpenTodayPlanner();
  } else if (type === "open_today_planner" || type === "prepare_today_plan") handlers.onOpenTodayPlanner();
  else if (type === "open_cares") handlers.onEditCares();
  else if (type === "open_milestone") handlers.onOpenMilestone(item.projectId, item.milestoneId);
  else if (!item.taskId) handlers.onError(new Error("This Inbox item no longer has a task to open."));
  else if (type === "review_plan" || type === "prepare_plan") handlers.onOpenLaunch(item.taskId, { preparedPlan: type === "review_plan" ? item.plan.detail : null, inboxItemId: item.id });
  else if (type === "review_draft") handlers.onOpenTask(item.taskId, { ai: "task", inboxDraft: item.draft, inboxItemId: item.id });
  else if (type === "review_split") handlers.onOpenTask(item.taskId, { subtaskPlan: true, inboxSplit: {
    request_id: item.split.requestId, task_id: item.split.taskId, project_id: item.split.projectId,
    status: item.split.status, summary: item.split.summary, gaps: item.split.gaps, questions: item.split.questions,
    subtasks: item.split.subtasks, warnings: item.split.warnings,
  }, inboxItemId: item.id });
  else handlers.onOpenTask(item.taskId);
}

export function doneNote(item) {
  if (item.completionNote) return item.completionNote;
  if (item.plan?.state === "launched") return item.plan.runId ? `Launched · ${item.plan.runId}` : "Launched";
  if (item.draft?.state === "applied") return `Applied ${item.draft.appliedFields.length || item.draft.changes.length} field(s)`;
  if (item.split?.state === "created") return `Created ${item.split.createdTaskIds.length || item.split.subtasks.length} subtask(s)`;
  if (item.createdTask?.task_id) return `Created task ${item.createdTask.task_id}`;
  return "Done";
}

export function createInbox({
  store,
  api = createInboxApi(),
  onOpenTask = () => {},
  onOpenLaunch = () => {},
  onOpenMilestone = () => {},
  onOpenTodayPlanner = () => {},
  onOpenTodayPlan = () => {},
  onEditCares = () => {},
  onOpenRun = () => {},
  onOpenIdea = () => {},
  onViewToday = () => {},
  onViewExecution = () => {},
  onError = () => {},
  onSettingsVisibility = () => {},
} = {}) {
  const $ = (id) => document.getElementById(id);
  const panel = $("inbox-panel");
  if (!panel) return null;
  const toggleButton = $("inbox-toggle");
  const collapseButton = $("inbox-collapse");
  const refreshButton = $("inbox-refresh");
  const cancelButton = $("inbox-cancel");
  const settingsButton = $("inbox-settings-button");
  const tabsNode = $("inbox-tabs");
  const listNode = $("inbox-list");
  const statusNode = $("inbox-status");
  const errorNode = $("inbox-error");
  const warningsNode = $("inbox-warnings");
  const countNode = $("inbox-count");
  const toggleCount = $("inbox-toggle-count");
  refreshButton?.replaceChildren(icon("refresh", 14));
  settingsButton?.replaceChildren(icon("gear", 14));
  $("inbox-run-details-button")?.replaceChildren(icon("history", 14));
  collapseButton?.replaceChildren(icon("x", 14));

  let projection = null;
  let activeTab = "open";
  let loading = false;
  let busy = false;
  let errorMessage = "";
  let collapsed = false;
  let initialized = false;
  let pollTimer = null;
  let lastLoadedAt = 0;
  let openMenuId = null;
  const automationSettings = createAutomationSettings({
    host: $("inbox-settings-workspace"), projects: () => store.state.projects || [],
    settings: () => projection?.settings || {},
    save: async (payload) => setProjection(await api.saveSettings(payload)),
    onVisibility: onSettingsVisibility,
  });
  const recordsHost = $("inbox-records-workspace");
  function closeWorkspace() {
    if (automationSettings.isOpen && !automationSettings.close()) return false;
    if (recordsHost) recordsHost.hidden = true;
    onSettingsVisibility(false);
    return true;
  }

  function setCollapsed(value) {
    collapsed = Boolean(value);
    panel.dataset.collapsed = String(collapsed);
    panel.hidden = collapsed;
    if (toggleButton) toggleButton.setAttribute("aria-expanded", String(!collapsed));
  }

  function setProjection(next) {
    projection = next;
    if (!projection || !tabsNode) return;
    render();
  }

  function openSettings() {
    if (recordsHost) recordsHost.hidden = true;
    if (window.matchMedia("(max-width: 1150px)").matches) setCollapsed(true);
    automationSettings.open();
  }

  function openRunDetails() {
    if (automationSettings.isOpen && !automationSettings.close()) return;
    if (!recordsHost) return;
    const headers = ["Time", "Trigger", "Project", "Action type", "Action scope", "Changes", "Automatic execution"];
    const back = el("button", { type: "button", class: "button quiet" }, ["Back to board"]);
    back.onclick = closeWorkspace;
    recordsHost.replaceChildren(el("header", { class: "automation-settings-heading" }, [el("div", {}, [el("h2", {}, ["Run details"]), el("p", { class: "field-hint" }, ["Generated suggestions and actual changes are recorded separately. Showing retained run records."])]), back]), el("div", { class: "inbox-table-wrap" }, [el("table", { class: "inbox-run-table" }, [
      el("thead", {}, [el("tr", {}, headers.map((text) => el("th", { scope: "col" }, [text])))]),
      el("tbody", {}, inboxRunRows(projection).map((row) => el("tr", {}, row.map((text) => el("td", {}, [String(text || "—")]))))),
    ])]));
    recordsHost.hidden = false;
    onSettingsVisibility(true);
  }

  function renderStatus(view) {
    const status = view.status;
    statusNode.replaceChildren();
    statusNode.className = `inbox-status is-${status.status}`;
    const text = document.createElement("span");
    text.className = "inbox-status-text";
    if (status.running) text.textContent = "Scanning…";
    else if (status.failed) text.textContent = "Scan failed";
    else if (status.generatedAt) text.textContent = `Updated ${formatWhen(status.generatedAt)}${status.aiStatus === "succeeded" ? ` · AI ${status.aiEnriched}` : " · AI not run"}`;
    else text.textContent = "Not scanned";
    statusNode.append(text);
    if (status.running) {
      if (cancelButton) {
        cancelButton.hidden = false;
        cancelButton.disabled = busy || loading;
        statusNode.append(cancelButton);
      }
      return;
    }
    if (status.failed) {
      const retry = el("button", { class: "button quiet small", type: "button" }, ["Retry"]);
      retry.addEventListener("click", () => refresh({ prepare: true }));
      statusNode.append(retry);
    }
    if (view.ready > 0) statusNode.append(el("span", { class: "inbox-ready-note", title: "Ready to start or approve" }, [`${view.ready} ready`]));
    errorNode.textContent = errorMessage || (status.failed ? status.errorMessage : "");
    errorNode.hidden = !errorNode.textContent;
    warningsNode.replaceChildren(...status.warnings.map((warning) => el("p", { class: "field-hint" }, [warning])));
    warningsNode.hidden = status.warnings.length === 0;
  }

  function handleItemAction(item) {
    openInboxItem(item, projection, { onOpenTask, onOpenLaunch, onOpenMilestone, onOpenTodayPlanner, onOpenTodayPlan, onEditCares, onOpenRun, onOpenIdea, onViewToday, onViewExecution, onError, onRetryGeneration: () => refresh() });
  }

  function renderMoreMenu(item) {
    const menu = el("div", { class: "inbox-row-menu", role: "menu" }, [
      ...(item.state === "snoozed" || item.state === "ignored" ? [(() => {
        const button = el("button", { type: "button", role: "menuitem" }, ["Restore to Open"]);
        button.addEventListener("click", (event) => {
          event.preventDefault(); event.stopPropagation();
          runSimple(() => api.restore(item.id), "Restored");
        });
        return button;
      })()] : []),
      ...SNOOZE_OPTIONS.map((option) => {
        const button = el("button", { type: "button", role: "menuitem" }, [`Later ${option.label}`]);
        button.addEventListener("click", async (event) => {
          event.preventDefault(); event.stopPropagation();
          openMenuId = null;
          await runSimple(() => api.snooze(item.id, option.hours), "Snoozed");
        });
        return button;
      }),
      (() => {
        const button = el("button", { type: "button", role: "menuitem" }, ["Ignore"]);
        button.addEventListener("click", async (event) => {
          event.preventDefault(); event.stopPropagation();
          openMenuId = null;
          await runSimple(() => api.ignore(item.id), "Ignored");
        });
        return button;
      })(),
    ]);
    return menu;
  }

  function renderRow(item) {
    const row = el("div", { class: `inbox-row is-${item.severity}`, "data-item-id": item.id });
    const meta = [];
    if (item.projectName && item.projectName !== "All projects") meta.push(item.projectName);
    if (item.whyNow) meta.push(item.whyNow);
    const main = el("button", { type: "button", class: "inbox-row-main", title: `${item.title} · ${item.whyNow}` }, [
      el("span", { class: "inbox-row-title" }, [item.title]),
      el("span", { class: "inbox-row-meta" }, [meta.join(" · ")]),
      el("span", { class: "inbox-row-action" }, [rowActionLabel(item, projection)]),
    ]);
    main.addEventListener("click", () => { openMenuId = null; handleItemAction(item); });
    const more = el("button", { type: "button", class: "inbox-row-more", "aria-label": `More actions for ${item.title}`, "aria-haspopup": "menu", "aria-expanded": String(openMenuId === item.id) }, ["⋯"]);
    more.addEventListener("click", (event) => {
      event.preventDefault(); event.stopPropagation();
      openMenuId = openMenuId === item.id ? null : item.id;
      render();
      if (openMenuId) listNode.querySelector(`[data-item-id="${item.id}"] [role="menuitem"]`)?.focus();
    });
    row.append(main, more);
    if (openMenuId === item.id) row.append(renderMoreMenu(item));
    return row;
  }

  function renderDoneRow(item) {
    if (item.kind === "execution_notification") return renderRow(item);
    return el("div", { class: "inbox-done-row" }, [
      el("span", { class: "inbox-done-title" }, [item.title]),
      el("span", { class: "inbox-done-note" }, [doneNote(item)]),
    ]);
  }

  function renderActivityRow(entry) {
    return el("div", { class: "inbox-activity-row" }, [
      el("time", {}, [formatWhen(entry.at)]),
      el("strong", {}, [activityLabel(entry)]),
      entry.detail ? el("span", {}, [entry.detail]) : null,
    ].filter(Boolean));
  }

  function render() {
    if (!projection) return;
    const view = buildInboxView(projection, activeTab);
    activeTab = view.activeTab;
    renderStatus(view);
    countNode.textContent = String(projection.summary?.open ?? 0);
    countNode.hidden = !(projection.summary?.open);
    if (toggleCount) {
      toggleCount.textContent = String(projection.summary?.open ?? 0);
      toggleCount.hidden = !(projection.summary?.open);
    }
    tabsNode.replaceChildren(...view.tabs.map((tab) => {
      const button = el("button", {
        type: "button", class: `inbox-tab${activeTab === tab.id ? " is-active" : ""}`, role: "tab",
        "aria-selected": String(activeTab === tab.id), "data-inbox-tab": tab.id,
      }, [tab.label, tab.count ? el("span", { class: "inbox-tab-count" }, [String(tab.count)]) : null]);
      button.addEventListener("click", () => { activeTab = tab.id; openMenuId = null; render(); });
      return button;
    }));
    refreshButton.disabled = loading || busy || view.status.running;
    if (cancelButton) cancelButton.hidden = !view.status.running;
    errorNode.textContent = errorMessage || (view.status.failed ? view.status.errorMessage : "");
    errorNode.hidden = !errorNode.textContent;
    if (activeTab === "activity") {
      listNode.replaceChildren(...view.activity.map(renderActivityRow));
      if (!view.activity.length) listNode.replaceChildren(el("p", { class: "inbox-empty" }, ["No activity."]));
      return;
    }
    if (activeTab === "done") {
      listNode.replaceChildren(...view.items.map(renderDoneRow));
      if (!view.items.length) listNode.replaceChildren(el("p", { class: "inbox-empty" }, ["Nothing finished yet."]));
      return;
    }
    listNode.replaceChildren(...view.items.map(renderRow));
    if (!view.items.length) listNode.replaceChildren(el("p", { class: "inbox-empty" }, ["Inbox clear."]));
  }

  async function load() {
    if (loading) return;
    loading = true;
    render();
    try {
      const next = await api.load();
      setProjection(next);
      lastLoadedAt = Date.now();
      const needsInitialScan = false;
      initialized = true;
      loading = false;
      if (needsInitialScan) {
        await refresh({ silent: true });
        return;
      }
    } catch (error) {
      errorMessage = error?.message || "Inbox could not load.";
      errorNode.textContent = errorMessage;
      errorNode.hidden = false;
    } finally {
      loading = false;
      render();
    }
  }

  async function refresh() {
    if (loading || busy) return;
    let mode = "append";
    const pending = (projection?.items || []).filter((item) => item.kind !== "execution_notification" && (item.state || "open") === "open");
    if (pending.length) {
      mode = await new Promise((resolve) => {
        const dialog = el("dialog", { class: "inbox-settings-dialog", "aria-label": "Refresh Inbox" });
        const choose = (value) => { dialog.close(); dialog.remove(); resolve(value); };
        const buttons = [["Cancel", null], ["Append", "append"], ["Replace unhandled", "replace"]].map(([label, value]) => {
          const button = el("button", { type: "button", class: "button secondary" }, [label]);
          button.onclick = () => choose(value); return button;
        });
        dialog.append(el("div", { class: "dialog-shell" }, [el("h2", {}, ["Refresh Inbox"]),
          el("p", {}, [`${pending.length} unhandled suggestion(s). Append new suggestions or replace only unhandled suggestions after successful generation. Notifications and handled records are kept.`]),
          el("footer", { class: "dialog-actions" }, buttons)]));
        dialog.oncancel = (event) => { event.preventDefault(); choose(null); };
        document.body.append(dialog); dialog.showModal(); buttons[0].focus();
      });
      if (!mode) return;
    }
    busy = true;
    errorMessage = "";
    render();
    try {
      setProjection(await api.refresh({ mode }));
      initialized = true;
    } catch (error) {
      if (error?.code === "cancelled") errorMessage = "Scan cancelled.";
      else if (error?.code === "busy") errorMessage = "Scan already running.";
      else errorMessage = error?.message || "Refresh failed.";
      onError(error);
      try { setProjection(await api.load()); } catch { /* keep visible error */ }
    } finally {
      busy = false;
      render();
    }
  }

  async function runSimple(action, successMessage = "") {
    if (busy) return;
    busy = true; errorMessage = ""; openMenuId = null; render();
    try {
      const next = await action();
      if (next?.schema_version) setProjection(next);
      else if (next?.inbox) setProjection(next.inbox);
      else setProjection(await api.load());
      if (successMessage) statusNode.title = successMessage;
    } catch (error) {
      errorMessage = error?.message || "The Inbox action failed.";
      onError(error);
      try { setProjection(await api.load()); } catch { /* keep error */ }
    } finally {
      busy = false; render();
    }
  }

  async function cancelScan() {
    if (!(projection?.scan?.status === "running")) return;
    await runSimple(() => api.cancelScan(), "Scan cancelled.");
  }

  async function complete(itemId, kind = "draft", detail = "", fields = null) {
    try {
      const next = await api.complete(itemId, kind, detail, fields);
      if (next?.schema_version) setProjection(next);
      else setProjection(await api.load());
    } catch (error) {
      onError(error);
      try { setProjection(await api.load()); } catch { /* best effort */ }
    }
  }

  toggleButton?.addEventListener("click", () => setCollapsed(!collapsed));
  collapseButton?.addEventListener("click", () => setCollapsed(true));
  refreshButton?.addEventListener("click", () => refresh());
  cancelButton?.addEventListener("click", () => cancelScan());
  settingsButton?.addEventListener("click", openSettings);
  $("inbox-run-details-button")?.addEventListener("click", openRunDetails);
  document.addEventListener("click", () => { if (openMenuId) { openMenuId = null; render(); } });
  const compactLayout = window.matchMedia("(max-width: 1150px)");
  compactLayout.addEventListener("change", () => { if (compactLayout.matches && automationSettings.isOpen) setCollapsed(true); });
  document.addEventListener("pointerdown", (event) => {
    if (compactLayout.matches && !collapsed && !panel.contains(event.target) && !toggleButton?.contains(event.target)) setCollapsed(true);
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!openMenuId) { if (compactLayout.matches) setCollapsed(true); return; }
    event.preventDefault();
    const id = openMenuId;
    openMenuId = null; render();
    listNode.querySelector(`[data-item-id="${id}"] .inbox-row-more`)?.focus();
  });

  return {
    get settingsOpen() { return automationSettings.isOpen || Boolean(recordsHost && !recordsHost.hidden); },
    closeSettings: closeWorkspace,
    load,
    init: () => { if (panel.dataset.collapsed === "true" || compactLayout.matches) setCollapsed(true); load(); if (!pollTimer) pollTimer = setInterval(() => { if (document.visibilityState === "visible" && !busy && !loading && Date.now() - lastLoadedAt > 20000) load().catch(() => {}); }, 25000); },
    refresh,
    open: () => { setCollapsed(false); return load(); },
    close: () => setCollapsed(true),
    reload: load,
    complete,
    get projection() { return projection; },
  };
}
