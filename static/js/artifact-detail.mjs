/** Shared artifact detail popover for Task detail and Result review. */
import { el } from "./ui.mjs";

let active = null;

function isHttpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

export function canOpenArtifactLocation(location) {
  return isHttpUrl(location);
}

function metricText(metric) {
  const unit = metric?.unit ? ` ${metric.unit}` : "";
  return `${metric?.name ?? ""} = ${metric?.value ?? ""}${unit}`;
}

export function closeArtifactDetail() {
  if (!active) return false;
  const { node, onKey, onPointer } = active;
  document.removeEventListener("keydown", onKey, true);
  node.removeEventListener("pointerdown", onPointer, true);
  try { if (node.open) node.close(); } catch { /* already closed */ }
  node.remove();
  active = null;
  return true;
}

export function openArtifactDetail(artifact = {}, options = {}) {
  closeArtifactDetail();
  const taskId = options.taskId ?? null;
  const runId = options.runId ?? artifact.run_id ?? null;
  const kind = artifact.kind || "other";
  const subtype = artifact.subtype ? ` / ${artifact.subtype}` : "";
  const node = el("dialog", {
    class: "artifact-popover", "aria-label": `Artifact ${artifact.label || kind}`,
    "data-artifact-detail": "true",
  });
  const status = el("span", { class: "field-hint artifact-copy-status", role: "status" });
  const close = el("button", { type: "button", class: "icon-button", "aria-label": "Close artifact details", title: "Close" }, ["×"]);
  close.addEventListener("click", () => closeArtifactDetail());

  const header = el("header", { class: "artifact-popover-header" }, [
    el("div", { class: "artifact-popover-title" }, [
      el("span", { class: "chip artifact" }, [`${kind}${subtype}`]),
      el("strong", {}, [artifact.label || "(untitled)"]),
    ]),
    close,
  ]);
  const summary = el("section", {}, [
    el("h4", {}, ["Summary"]),
    el("p", { class: "artifact-summary" }, [artifact.summary || "—"]),
  ]);

  const locationBox = el("pre", { class: "artifact-location mono", tabindex: "0" }, [artifact.location || "—"]);
  const copy = el("button", { type: "button", class: "button secondary", "data-artifact-copy": "true" }, ["Copy location"]);
  copy.addEventListener("click", async () => {
    const text = String(artifact.location ?? "");
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); copied = true; }
    } catch { copied = false; }
    if (!copied) {
      const range = document.createRange();
      range.selectNodeContents(locationBox);
      const selection = window.getSelection?.();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    copy.textContent = copied ? "Copied" : "Select & copy";
    status.textContent = copied ? "Copied" : "Press Ctrl/Cmd+C to copy";
    setTimeout(() => { if (copy.isConnected) copy.textContent = "Copy location"; }, 2000);
    setTimeout(() => { if (status.isConnected) status.textContent = ""; }, 2000);
  });
  const locationSection = el("section", {}, [
    el("h4", {}, ["Location"]),
    locationBox,
    el("div", { class: "artifact-popover-actions" }, [
      copy,
      isHttpUrl(artifact.location)
        ? (() => {
          const link = el("a", {
            class: "button secondary", href: String(artifact.location).trim(), target: "_blank", rel: "noopener noreferrer", "data-artifact-open-link": "true",
          }, ["Open link ↗"]);
          return link;
        })()
        : null,
      status,
    ].filter(Boolean)),
  ]);

  const metrics = Array.isArray(artifact.metrics) ? artifact.metrics : [];
  const metricsSection = el("section", {}, [
    el("h4", {}, ["Metrics"]),
    metrics.length
      ? el("div", { class: "metrics" }, metrics.map((metric) => el("span", { class: "metric" }, [metricText(metric)])))
      : el("p", { class: "field-hint" }, ["—"]),
  ]);

  const openRun = () => {
    if (!runId) return;
    closeArtifactDetail();
    if (typeof options.onOpenRun === "function") options.onOpenRun(runId, artifact, taskId);
    else {
      document.dispatchEvent(new CustomEvent("kanban:open-agent-run", {
        bubbles: true,
        detail: { runId, taskId, focusArtifact: artifact.id || null, historyOpen: true, view: "review" },
      }));
    }
  };
  const provenanceRows = [];
  if (runId) {
    const runLink = el("button", { type: "button", class: "text-button mono", "data-artifact-source-run": "true" }, [runId]);
    runLink.addEventListener("click", openRun);
    provenanceRows.push(["Run", runLink]);
  }
  if (artifact.template_id) provenanceRows.push(["Template", artifact.template_id]);
  if (artifact.adopted_at) provenanceRows.push(["Adopted", artifact.adopted_at]);
  if (artifact.source) provenanceRows.push(["Source", artifact.source]);
  if (artifact.raw_kind) provenanceRows.push(["Raw kind", `raw: ${artifact.raw_kind}`]);
  if (artifact.run_id && !runId) provenanceRows.push(["Run", artifact.run_id]);
  if (Array.isArray(artifact.tags) && artifact.tags.length) provenanceRows.push(["Tags", artifact.tags.join(", ")]);
  const attrs = artifact.attrs && typeof artifact.attrs === "object" ? Object.entries(artifact.attrs) : [];
  if (attrs.length) provenanceRows.push(["Attrs", attrs.map(([key, value]) => `${key}: ${value}`).join(" · ")]);
  const provenance = el("section", {}, [
    el("h4", {}, ["Provenance"]),
    el("dl", { class: "artifact-provenance" }, provenanceRows.flatMap(([label, value]) => [
      el("dt", {}, [label]), el("dd", {}, [value]),
    ])),
  ]);

  const footer = el("footer", { class: "artifact-popover-footer" }, [
    runId ? (() => {
      const button = el("button", { type: "button", class: "button primary", "data-artifact-open-run": "true" }, ["Open source run"]);
      button.addEventListener("click", openRun);
      return button;
    })() : null,
    el("button", { type: "button", class: "button secondary", "data-artifact-close": "true" }, ["Close"]),
  ].filter(Boolean));
  footer.querySelector("[data-artifact-close]")?.addEventListener("click", () => closeArtifactDetail());

  node.append(header, summary, locationSection, metricsSection, provenance, footer);
  document.body.append(node);
  node.showModal();
  const anchor = options.anchor?.nodeType ? options.anchor.getBoundingClientRect() : null;
  if (anchor) {
    const rect = node.getBoundingClientRect();
    const left = Math.max(10, Math.min(anchor.left, window.innerWidth - (rect.width || 420) - 10));
    const top = Math.max(10, Math.min(anchor.bottom + 8, window.innerHeight - (rect.height || 420) - 10));
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  }
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeArtifactDetail();
    }
  };
  const onPointer = (event) => {
    if (event.target === node) {
      const rect = node.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!inside) closeArtifactDetail();
    }
  };
  node.addEventListener("cancel", (event) => { event.preventDefault(); closeArtifactDetail(); });
  document.addEventListener("keydown", onKey, true);
  node.addEventListener("pointerdown", onPointer, true);
  active = { node, onKey, onPointer };
  return node;
}
