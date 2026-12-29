/** Global "Recent Agent Runs" dialog: time filter, task grouping, jump to Run detail. */
import { api } from "./api.mjs";
import { el, icon, openDialog, showError } from "./ui.mjs";
import {
  runTemplateName, runReviewStatus, decisionCountsText, artifactKinds,
  formatRunTime, runActivityValue, filterRunsByRecentRange, groupRunsByTask, localDateKey,
} from "./agent-history.mjs";

function badge(text, tone = "") {
  return el("span", { class: `badge${tone ? ` ${tone}` : ""}` }, [text]);
}

export function createRecentRuns({ store, request = api, onOpenRun = () => {} } = {}) {
  const dialog = document.getElementById("agent-runs-dialog");
  const rangeSelect = document.getElementById("agent-runs-range");
  const dateInput = document.getElementById("agent-runs-date");
  const listNode = document.getElementById("agent-runs-list");
  const summaryNode = document.getElementById("agent-runs-summary");
  const refreshButton = document.getElementById("agent-runs-refresh");
  let runs = [];
  let loaded = false;
  let loading = false;
  let sequence = 0;

  function projectNames() {
    const names = {};
    for (const project of store?.state?.projects || []) names[project.id] = project.name || project.id;
    return names;
  }

  function filterLabel() {
    const preset = rangeSelect?.value || "7d";
    if (preset === "today") return "Today";
    if (preset === "date") return dateInput?.value || localDateKey(new Date());
    return { "1d": "Within 1 day", "3d": "Within 3 days", "5d": "Within 5 days", "7d": "Within 7 days" }[preset] || "Within 7 days";
  }

  function renderRunRow(run) {
    const review = runReviewStatus(run);
    const kinds = artifactKinds(run);
    const row = el("button", {
      type: "button",
      class: "recent-run-row",
      "data-run-id": run.id,
      "data-open-run-detail": run.id,
      title: `Open Run detail ${run.id}`,
      "aria-label": `Open Run detail for ${runTemplateName(run)} run ${run.id}`,
    }, [
      el("span", { class: "recent-run-row-main" }, [
        el("span", { class: "recent-run-row-title" }, [
          el("strong", {}, [runTemplateName(run)]),
          run.template_stage ? badge(run.template_stage) : null,
          badge(review.label, review.tone),
        ].filter(Boolean)),
        el("span", { class: "recent-run-row-meta" }, [
          el("span", { class: "mono" }, [run.id]),
          " · ",
          el("span", {}, [formatRunTime(runActivityValue(run))]),
          run.branch ? [" · ", el("span", { class: "mono" }, [run.branch])] : null,
        ].flat().filter(Boolean)),
        el("span", { class: "recent-run-row-meta" }, [
          decisionCountsText(run),
          kinds.length ? ` · ${kinds.join(", ")}` : "",
        ]),
      ]),
      el("span", { class: "recent-run-open-hint", "aria-hidden": "true" }, ["Run detail →"]),
    ]);
    row.addEventListener("click", () => {
      if (dialog.open) dialog.close();
      onOpenRun(run.id);
    });
    return row;
  }

  function render() {
    if (!listNode) return;
    if (loading && !loaded) {
      summaryNode.textContent = "Loading recent runs…";
      listNode.replaceChildren(el("p", { class: "field-hint agent-runs-loading" }, ["Loading recent Agent Runs…"]));
      return;
    }
    const filtered = filterRunsByRecentRange(runs, rangeSelect?.value || "7d", dateInput?.value || "", new Date());
    const groups = groupRunsByTask(filtered, { projectNames: projectNames() });
    summaryNode.textContent = `${groups.length} task${groups.length === 1 ? "" : "s"} · ${filtered.length} run${filtered.length === 1 ? "" : "s"} · ${filterLabel()}`;
    if (!groups.length) {
      listNode.replaceChildren(el("div", { class: "agent-runs-empty" }, [
        el("strong", {}, ["No Agent runs in this time range"]),
        el("p", { class: "field-hint" }, ["Choose another date or a wider range (up to 7 days)."]),
      ]));
      return;
    }
    listNode.replaceChildren(...groups.map((group) => el("section", {
      class: "recent-task-group",
      "data-task-id": group.taskId,
      "data-project-id": group.projectId,
      "aria-label": `Task ${group.title}`,
    }, [
      el("header", { class: "recent-task-head" }, [
        el("div", { class: "recent-task-title" }, [
          el("h3", {}, [group.title]),
          el("span", { class: "mono field-hint" }, [group.taskId]),
          group.projectName ? badge(group.projectName) : null,
        ].filter(Boolean)),
        badge(`${group.runs.length} run${group.runs.length === 1 ? "" : "s"}`),
      ]),
      el("div", { class: "recent-run-list" }, group.runs.map(renderRunRow)),
    ])));
  }

  async function load() {
    const mine = ++sequence;
    loading = true;
    showError("agent-runs-error");
    if (!loaded) render();
    try {
      const data = await request("/api/dispatch/runs");
      if (mine !== sequence) return;
      runs = Array.isArray(data?.runs) ? data.runs : [];
      loaded = true;
    } catch (error) {
      if (mine !== sequence) return;
      showError("agent-runs-error", error.message);
      if (!loaded) runs = [];
    } finally {
      if (mine === sequence) {
        loading = false;
        render();
      }
    }
  }

  function open() {
    if (!dialog) return;
    rangeSelect.value = "today";
    dateInput.value = localDateKey(new Date());
    showError("agent-runs-error");
    openDialog("agent-runs-dialog");
    load();
  }

  function bind() {
    if (!dialog) return;
    for (const button of dialog.querySelectorAll('[data-dismiss="agent-runs-dialog"]')) {
      button.addEventListener("click", () => dialog.close());
    }
    rangeSelect?.addEventListener("change", render);
    dateInput?.addEventListener("change", () => {
      if (dateInput.value) rangeSelect.value = "date";
      render();
    });
    refreshButton?.addEventListener("click", () => load());
  }

  bind();

  return { open, refresh: load, close: () => dialog?.close(), get isOpen() { return Boolean(dialog?.open); } };
}
