/** Pure projections for the task-level Agent history dock and timeline. */
import { fieldName } from "./workflow.mjs";

export function formatRunTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function runIsActive(run = {}) {
  return run.active === true || run.state === "reserved" || run.state === "worktree_created"
    || run.state === "unknown" || (run.state === "launched" && (run.live_state === "working" || (!run.live_state && run.final_state !== "done" && run.final_state !== "failed")));
}

export function runTemplateName(run = {}) {
  return run.template_label || run.template_id || (run.legacy || run.phase || run.mode ? "Legacy run" : "Free prompt");
}

export function runDecisionStatus(run = {}) {
  return run.decision_status || run.adoption_status || run.decision?.status || (run.adopted_fields?.length ? "adopted" : "pending");
}

export function runReviewStatus(run = {}) {
  if (runIsActive(run)) return { key: "running", label: "Running", tone: "blue" };
  const status = runDecisionStatus(run);
  if (status === "adopted") return { key: "adopted", label: "Adopted", tone: "green" };
  if (status === "partially_adopted") return { key: "partially_adopted", label: "Partially adopted", tone: "amber" };
  if (status === "dismissed") return { key: "dismissed", label: "Dismissed", tone: "gray" };
  if (run.result_parsed === false || run.result_adoptable === false && !run.structured_result && run.result_parsed === false) {
    return { key: "not_adoptable", label: "Not adoptable", tone: "gray" };
  }
  if (run.result_parsed === false) return { key: "not_adoptable", label: "Not adoptable", tone: "gray" };
  return { key: "pending", label: "Awaiting review", tone: "blue" };
}

export function decisionCounts(run = {}, result = null) {
  const decision = run.decision || null;
  const fieldsMap = decision && typeof decision.fields === "object" && decision.fields ? decision.fields : {};
  const artifactsMap = decision && typeof decision.artifacts === "object" && decision.artifacts ? decision.artifacts : {};
  const proposals = result?.field_proposals || run.structured_result?.field_proposals || [];
  const artifacts = result?.artifacts || run.structured_result?.artifacts || [];
  const fieldsTotal = Object.keys(fieldsMap).length || run.fields_total || run.fieldsTotal || proposals.length || 0;
  const artifactsTotal = Object.keys(artifactsMap).length || run.artifacts_total || run.artifactsTotal || artifacts.length || 0;
  let fieldsAdopted = 0, conflicts = 0, artifactsAdopted = 0;
  if (Object.keys(fieldsMap).length) {
    for (const entry of Object.values(fieldsMap)) {
      if (entry?.status === "adopted") fieldsAdopted += 1;
      if (entry?.status === "conflict") conflicts += 1;
    }
    for (const entry of Object.values(artifactsMap)) if (entry?.status === "adopted") artifactsAdopted += 1;
  } else if (decision) {
    fieldsAdopted = run.fields_adopted ?? run.fieldsAdopted ?? (run.adopted_fields?.length || 0);
    artifactsAdopted = run.artifacts_adopted ?? run.artifactsAdopted ?? 0;
    conflicts = run.fields_conflict ?? 0;
  }
  return { fieldsAdopted, fieldsTotal, artifactsAdopted, artifactsTotal, conflicts };
}

export function decisionCountsText(run = {}, result = null) {
  const counts = decisionCounts(run, result);
  const conflict = counts.conflicts ? ` · ${counts.conflicts} conflict` : "";
  return `${counts.fieldsAdopted}/${counts.fieldsTotal} fields${conflict} · ${counts.artifactsAdopted}/${counts.artifactsTotal} artifacts`;
}

export function artifactKinds(run = {}, result = null) {
  const explicit = Array.isArray(run.artifact_kinds) ? run.artifact_kinds : null;
  const artifacts = result?.artifacts || run.structured_result?.artifacts || [];
  const kinds = explicit?.length ? explicit : artifacts.map((item) => item?.kind).filter(Boolean);
  return [...new Set(kinds)];
}

function eventTime(item) {
  return item.time_text || item.occurred_at || "Unknown date";
}

function sortTime(value) {
  if (!value) return 0;
  const parsed = Date.parse(value);
  if (!Number.isNaN(parsed)) return parsed;
  const alt = Date.parse(String(value).replace(" ", "T"));
  return Number.isNaN(alt) ? 0 : alt;
}

/** Merge ledger run projections with task history events, newest first. */
export function timelineItems(runs = [], events = []) {
  const items = [];
  for (const run of runs || []) {
    if (!run || !run.id) continue;
    items.push({
      type: "run_launched",
      time: run.created_at || run.result_collected_at || "",
      runId: run.id,
      run,
      template: runTemplateName(run),
      stage: run.template_stage || null,
    });
    const finishedAt = run.result_collected_at || (run.live_state === "done" || run.final_state === "done" ? run.updated_at : null);
    if (finishedAt) {
      items.push({
        type: "run_finished",
        time: finishedAt,
        runId: run.id,
        run,
        template: runTemplateName(run),
        stage: run.template_stage || null,
        state: run.final_state || run.live_state || "done",
      });
    }
    if (run.decision?.status === "dismissed" && run.decision.at) {
      items.push({
        type: "run_dismissed",
        time: run.decision.at,
        runId: run.id,
        run,
        template: runTemplateName(run),
        stage: run.template_stage || null,
      });
    }
  }
  for (const event of events || []) {
    if (!event) continue;
    const metadata = event.metadata || {};
    const payload = event.payload || {};
    if (event.event_type === "field_changed") {
      items.push({
        type: "field_changed",
        time: eventTime(event),
        runId: metadata.agent_run_id || null,
        field: payload.field || payload.field_name || "field",
        before: payload.before,
        after: payload.after,
        event,
      });
    } else if (event.event_type === "artifact_adopted") {
      const artifact = payload;
      items.push({
        type: "artifact_adopted",
        time: eventTime(event),
        runId: metadata.agent_run_id || artifact.run_id || null,
        label: artifact.label || "artifact",
        kind: artifact.kind || "other",
        artifact,
        event,
      });
    }
  }
  return items.sort((a, b) => sortTime(b.time) - sortTime(a.time));
}

export function timelineFieldLabel(item) {
  const field = item?.field || "";
  return `Updated ${fieldName(field)} · before/after recorded`;
}

export function timelineItemText(item = {}) {
  if (item.type === "run_launched") return `Launch ${item.template || "Agent"}`;
  if (item.type === "run_finished") return `Finished · ${item.state || "done"}`;
  if (item.type === "run_dismissed") return "Dismissed result";
  if (item.type === "field_changed") return `Updated ${fieldName(item.field)} · before/after recorded`;
  if (item.type === "artifact_adopted") return `Adopted ${item.label} (${item.kind})`;
  return item.type || "";
}

export function latestPendingRun(runs = []) {
  return (runs || []).find((run) => runDecisionStatus(run) === "pending" && !runIsActive(run) && run.result_parsed !== false) || null;
}

export function latestRun(runs = []) {
  return (runs || [])[0] || null;
}
