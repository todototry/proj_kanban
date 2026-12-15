import { el } from "./ui.mjs";

const controllers = new WeakMap();

/** One delegated, top-layer preview shared by board cards and task details. */
export function createCheckTooltips(doc = document) {
  if (controllers.has(doc)) return controllers.get(doc);
  const tooltip = el("div", { id: "check-tooltip", class: "check-tooltip", role: "tooltip", popover: "manual", hidden: true });
  doc.body.append(tooltip);
  let anchor = null, timer = null, observer = null, contentKey = null, pointer = null;
  let pending = null, showTimer = null, pendingPoint = null;
  const win = doc.defaultView;
  // Native title bubbles cannot be positioned; route them through our shared preview.
  function migrateTitles(root) {
    const nodes = [...(root.matches?.("[title]") ? [root] : []), ...(root.querySelectorAll?.("[title]") || [])];
    for (const node of nodes) {
      if (node.getAttribute("title")) node.dataset.tooltip = node.getAttribute("title");
      node.removeAttribute("title");
    }
  }
  migrateTitles(doc.body);
  const titles = new win.MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") migrateTitles(record.target);
      else for (const node of record.addedNodes) migrateTitles(node);
    }
  });
  titles.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });
  function position() {
    const rect = anchor.getBoundingClientRect();
    const x = pointer?.x ?? rect.left, y = pointer?.y ?? rect.top;
    // Stage headers sit at the top edge: their distribution needs room below.
    if (anchor.matches(".column-stress")) {
      tooltip.style.maxHeight = `${Math.min(win.innerHeight * .45, 280)}px`;
      tooltip.style.left = `${Math.max(8, Math.min(x, win.innerWidth - tooltip.offsetWidth - 8))}px`;
      const top = y - tooltip.offsetHeight - 6;
      tooltip.style.top = `${top >= 8 ? top : Math.max(8, Math.min(rect.bottom + 6, win.innerHeight - tooltip.offsetHeight - 8))}px`;
      tooltip.style.visibility = "visible";
      return;
    }
    // Always above, never flip below into the next field. Long previews scroll.
    tooltip.style.maxHeight = `${Math.max(0, Math.min(win.innerHeight * .45, 280, y - 14))}px`;
    tooltip.style.left = `${Math.max(8, Math.min(x, win.innerWidth - tooltip.offsetWidth - 8))}px`;
    tooltip.style.top = `${Math.max(0, y - tooltip.offsetHeight - 6)}px`;
    // At the very top edge there may be no room even for padding; don't cover below.
    tooltip.style.visibility = tooltip.offsetHeight <= y - 6 ? "visible" : "hidden";
  }
  function hide() {
    win.clearTimeout(timer);
    win.clearTimeout(showTimer);
    pending = null; pendingPoint = null;
    if (anchor) {
      const ids = (anchor.getAttribute("aria-describedby") || "").split(" ").filter((id) => id && id !== tooltip.id);
      if (ids.length) anchor.setAttribute("aria-describedby", ids.join(" ")); else anchor.removeAttribute("aria-describedby");
    }
    anchor = null; contentKey = null; pointer = null;
    observer?.disconnect();
    if (tooltip.hidePopover && tooltip.matches(":popover-open")) tooltip.hidePopover();
    tooltip.hidden = true;
  }
  function show(node, point = null) {
    win.clearTimeout(timer);
    if (!node.hasAttribute("data-preview-label") && !node.hasAttribute("data-tooltip")) { hide(); return; }
    const isCheck = node.matches(".check-tag");
    const summary = node.dataset.previewSummary;
    const text = node.dataset.tooltip;
    const stress = node.dataset.previewStress;
    const key = JSON.stringify([isCheck, node.dataset.previewLabel, node.dataset.previewHint, node.dataset.previewValue, summary, text, stress]);
    if (node === anchor && key === contentKey) { pointer = point; position(); return; }
    hide(); anchor = node; pointer = point;
    contentKey = key;
    tooltip.classList.toggle("progress-tooltip", summary != null);
    tooltip.classList.toggle("stress-tooltip", stress != null);
    if (stress != null) {
      const distribution = JSON.parse(stress);
      tooltip.replaceChildren(
        el("div", { class: "tooltip-question" }, [node.dataset.previewLabel]),
        el("div", { class: "tooltip-value" }, [
          el("div", { class: "stress-tooltip-heading" }, [el("strong", {}, [`Total: ${distribution.total}`])]),
          ...distribution.rows.map((row) => el("div", { class: `stress-tooltip-row stress-${row.id}` }, [
            el("span", {}, [row.label]),
            el("span", { class: "stress-tooltip-track", "aria-hidden": "true" }, [el("span", { class: "stress-segment", style: `width:${row.percent}%` })]),
            el("span", { class: "stress-tooltip-count" }, [String(row.count)]),
            el("span", { class: "stress-tooltip-percent" }, [`${row.percent}%`]),
          ])),
        ]),
      );
    } else {
      const question = summary != null ? node.dataset.previewLabel : node.dataset.previewHint || node.dataset.previewLabel || node.getAttribute("aria-label") || node.textContent.trim() || "Details";
      const answer = summary ?? (node.hasAttribute("data-preview-label") ? node.dataset.previewValue || "Not answered" : text);
      tooltip.replaceChildren(
        el("div", { class: "tooltip-question" }, [question]),
        el("p", { class: "tooltip-value" }, [el("strong", {}, [answer])]),
      );
    }
    node.setAttribute("aria-describedby", [node.getAttribute("aria-describedby"), tooltip.id].filter(Boolean).join(" "));
    tooltip.hidden = false;
    // Popovers escape both scrolling columns and a modal dialog's clipping.
    if (tooltip.showPopover) tooltip.showPopover(); else (node.closest("dialog") || doc.body).append(tooltip);
    position();
    observer = new win.MutationObserver(() => { if (!anchor?.isConnected || anchor.closest("dialog") && !anchor.closest("dialog").open) hide(); else show(anchor, pointer); });
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "data-preview-value", "data-preview-summary", "data-preview-stress", "data-tooltip"] });
  }
  const previewAt = (target) => {
    if (!(target instanceof win.Element)) return null;
    migrateTitles(target.closest("[title]") || target);
    return target.closest("[data-preview-label], [data-tooltip]");
  };
  const inside = (target) => target instanceof win.Node && (anchor?.contains(target) || tooltip.contains(target));
  const pointAt = (event) => event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null;
  function schedule(node, point) {
    win.clearTimeout(showTimer);
    pending = node; pendingPoint = point;
    showTimer = win.setTimeout(() => {
      if (pending === node && node.isConnected && (!node.closest("dialog") || node.closest("dialog").open)) show(node, pendingPoint);
      else { pending = null; pendingPoint = null; }
    }, 300);
  }
  doc.addEventListener("pointerover", (event) => {
    const node = previewAt(event.target);
    if (node === anchor || tooltip.contains(event.target)) { win.clearTimeout(timer); return; }
    if (node && node !== pending) { hide(); schedule(node, pointAt(event)); }
  });
  doc.addEventListener("pointermove", (event) => {
    if (pending?.contains(event.target)) {
      const point = pointAt(event);
      if (point?.x !== pendingPoint?.x || point?.y !== pendingPoint?.y) schedule(pending, point);
    } else if (anchor?.contains(event.target)) { pointer = pointAt(event); position(); }
  });
  doc.addEventListener("pointerout", (event) => {
    if (pending?.contains(event.target) && !pending.contains(event.relatedTarget)) hide();
    else if (inside(event.target) && !inside(event.relatedTarget)) timer = win.setTimeout(hide, 120);
  });
  doc.addEventListener("focusin", (event) => { const node = previewAt(event.target); if (node) show(node); });
  doc.addEventListener("focusout", (event) => { if (previewAt(event.target) && !inside(event.relatedTarget)) hide(); });
  doc.addEventListener("click", (event) => { if (!tooltip.contains(event.target)) hide(); });
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && (anchor || pending)) { event.preventDefault(); event.stopPropagation(); hide(); } }, true);
  doc.addEventListener("scroll", (event) => { if (!tooltip.contains(event.target)) hide(); }, true);
  doc.addEventListener("dragstart", hide);
  win.addEventListener("resize", hide);
  const controller = { hide };
  controllers.set(doc, controller);
  return controller;
}
