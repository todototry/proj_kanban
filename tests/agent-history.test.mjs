import test from "node:test";
import assert from "node:assert/strict";
import {
  runReviewStatus, decisionCounts, decisionCountsText, artifactKinds,
  timelineItems, timelineItemText, latestPendingRun, runIsActive,
  filterRunsByRecentRange, groupRunsByTask, localDateKey, runCreatedTime,
} from "../static/js/agent-history.mjs";
import { canOpenArtifactLocation } from "../static/js/artifact-detail.mjs";

test("run review status distinguishes running, pending, adopted, partial, dismissed and not adoptable", () => {
  assert.equal(runReviewStatus({ state: "launched", active: true }).label, "Running");
  assert.equal(runReviewStatus({ state: "launched", live_state: "done", decision_status: "pending", result_parsed: true }).label, "Awaiting review");
  assert.equal(runReviewStatus({ decision_status: "adopted" }).label, "Adopted");
  assert.equal(runReviewStatus({ decision_status: "partially_adopted" }).label, "Partially adopted");
  assert.equal(runReviewStatus({ decision_status: "dismissed" }).label, "Dismissed");
  assert.equal(runReviewStatus({ decision_status: "pending", result_parsed: false }).label, "Not adoptable");
  assert.equal(runIsActive({ state: "launched", live_state: "working" }), true);
  assert.equal(runIsActive({ state: "launched", live_state: "done" }), false);
});

test("decision counts derive adopted/conflict/artifact totals from decision or snapshots", () => {
  const run = {
    decision_status: "partially_adopted",
    decision: {
      fields: {
        scope: { status: "adopted" },
        criteria: { status: "conflict", reason: "changed_since_launch" },
        risk: { status: "dismissed" },
      },
      artifacts: { "0": { status: "adopted" }, "1": { status: "dismissed" }, "2": { status: "dismissed" } },
    },
    artifact_kinds: ["commit", "benchmark"],
  };
  assert.deepEqual(decisionCounts(run), { fieldsAdopted: 1, fieldsTotal: 3, artifactsAdopted: 1, artifactsTotal: 3, conflicts: 1 });
  assert.equal(decisionCountsText(run), "1/3 fields · 1 conflict · 1/3 artifacts");
  const pending = { decision_status: "pending", fields_total: 5, artifacts_total: 4, fieldsAdopted: 0, artifactsAdopted: 0 };
  assert.deepEqual(decisionCounts(pending), { fieldsAdopted: 0, fieldsTotal: 5, artifactsAdopted: 0, artifactsTotal: 4, conflicts: 0 });
  assert.deepEqual(artifactKinds(run), ["commit", "benchmark"]);
});

test("timeline merges ledger run projections and history events newest first", () => {
  const runs = [
    {
      id: "run-2", state: "launched", live_state: "done", created_at: "2026-12-29T13:58:00Z",
      result_collected_at: "2026-12-29T14:02:00Z", template_id: "start-development",
      template_label: "Start development", template_stage: "in_progress",
      decision: { status: "dismissed", at: "2026-12-29T14:03:00Z" },
    },
    {
      id: "run-1", state: "launched", live_state: "done", created_at: "2026-12-28T10:12:00Z",
      template_label: "Define task", template_stage: "defining", result_collected_at: "2026-12-28T10:13:00Z",
      decision: { status: "adopted", at: "2026-12-28T10:15:00Z" },
    },
  ];
  const events = [
    {
      event_type: "artifact_adopted", occurred_at: "2026-12-28T10:15:05Z", time_text: "2026-12-28T10:15:05Z",
      payload: { id: "artifact_run-1_0", label: "Work agreement", kind: "note", run_id: "run-1" },
      metadata: { agent_run_id: "run-1", human_action: "adopt_artifact" },
    },
    {
      event_type: "field_changed", occurred_at: "2026-12-28T10:15:00Z", time_text: "2026-12-28T10:15:00Z",
      payload: { field: "scope", before: "", after: "Scope" },
      metadata: { agent_run_id: "run-1", human_action: "adopt_result", evidence: ["a.py:1", " ", 3] },
    },
  ];
  const items = timelineItems(runs, events);
  assert.equal(items[0].runId, "run-2");
  assert.ok(items.some((item) => item.type === "run_launched" && item.runId === "run-1"));
  assert.ok(items.some((item) => item.type === "run_dismissed" && item.runId === "run-2"));
  const artifact = items.find((item) => item.type === "artifact_adopted");
  assert.equal(artifact.runId, "run-1");
  assert.equal(artifact.label, "Work agreement");
  assert.equal(timelineItemText(artifact), "Adopted Work agreement (note)");
  const field = items.find((item) => item.type === "field_changed");
  assert.equal(field.runId, "run-1");
  assert.deepEqual(field.evidence, ["a.py:1"]);
  assert.equal(timelineItemText(field), "Updated Scope · before/after recorded");
  assert.equal(latestPendingRun([{ id: "run-x", decision_status: "pending", result_parsed: true }]).id, "run-x");
});

test("artifact location only offers open link for http(s) URLs", () => {
  assert.equal(canOpenArtifactLocation("https://example.com/report"), true);
  assert.equal(canOpenArtifactLocation("http://localhost:8080/x"), true);
  assert.equal(canOpenArtifactLocation("4a91c2e"), false);
  assert.equal(canOpenArtifactLocation("/tmp/report.md"), false);
});


test("recent time filters use local calendar days for today, specific date and 1/3/5/7 day windows", () => {
  const now = new Date(2026, 11, 29, 12, 0, 0);
  const at = (daysAgo) => new Date(2026, 11, 29 - daysAgo, 10, 0, 0).toISOString();
  const runs = [
    { id: "today", created_at: at(0), result_collected_at: at(4) },
    { id: "yesterday", created_at: at(1), result_collected_at: at(0) },
    { id: "two-days", created_at: at(2), updated_at: at(0) },
    { id: "four-days", created_at: at(4) },
    { id: "six-days", created_at: at(6) },
    { id: "eight-days", created_at: at(8) },
  ];
  assert.deepEqual(filterRunsByRecentRange(runs, "today", "", now).map((run) => run.id), ["today"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "1d", "", now).map((run) => run.id), ["today"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "3d", "", now).map((run) => run.id), ["today", "yesterday", "two-days"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "5d", "", now).map((run) => run.id), ["today", "yesterday", "two-days", "four-days"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "7d", "", now).map((run) => run.id), ["today", "yesterday", "two-days", "four-days", "six-days"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "date", "2026-12-27", now).map((run) => run.id), ["two-days"]);
  assert.deepEqual(filterRunsByRecentRange(runs, "date", "2026-12-20", now), []);
  assert.equal(localDateKey(new Date(2026, 0, 5, 23, 30)), "2026-01-05");
  assert.ok(runCreatedTime({ created_at: at(0), result_collected_at: at(4) }) > runCreatedTime({ created_at: at(2), result_collected_at: at(0) }));
  assert.ok(runCreatedTime({ created_at: at(0), result_collected_at: at(4) }) > runCreatedTime({ updated_at: at(1), result_collected_at: at(0) }));
});

test("recent grouping lists tasks with their runs newest first and includes project names", () => {
  const runs = [
    { id: "run-a1", project_id: "p1", task_id: "t1", task_title: "Task A", created_at: "2026-12-28T10:00:00Z", result_collected_at: "2026-12-29T20:00:00Z" },
    { id: "run-b1", project_id: "p1", task_id: "t2", task_title: "Task B", created_at: "2026-12-29T10:00:00Z" },
    { id: "run-a2", project_id: "p1", task_id: "t1", task_title: "Task A", created_at: "2026-12-29T12:00:00Z", result_collected_at: "2026-12-28T00:00:00Z" },
    { id: "run-c1", project_id: "p2", task_id: "t1", task_title: "Same task id other project", created_at: "2026-12-27T09:00:00Z" },
  ];
  const groups = groupRunsByTask(runs, { projectNames: { p1: "Project One", p2: "Project Two" } });
  assert.equal(groups.length, 3);
  assert.equal(groups[0].key, "p1::t1");
  assert.equal(groups[0].title, "Task A");
  assert.deepEqual(groups[0].runs.map((run) => run.id), ["run-a2", "run-a1"]);
  assert.equal(groups[0].projectName, "Project One");
  assert.equal(groups.find((group) => group.key === "p2::t1").projectName, "Project Two");
});
