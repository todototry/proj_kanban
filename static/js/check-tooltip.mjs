import { el } from "./ui.mjs";

const controllers = new WeakMap();

/** One delegated, top-layer preview shared by board cards and task details. */
export function createCheckTooltips(doc = document) {
  if (controllers.has(doc)) return controllers.get(doc);
  const tooltip = el("div", { id: "check-tooltip", class: "check-tooltip", role: "tooltip", popover: "manual", hidden: true });
  doc.body.append(tooltip);
  let anchor = null, timer = null, observer = null, contentKey = null;
  const win = doc.defaultView;
  function hide() {
    win.clearTimeout(timer);
    if (anchor) {
      const ids = (anchor.getAttribute("aria-describedby") || "").split(" ").filter((id) => id && id !== tooltip.id);
      if (ids.length) anchor.setAttribute("aria-describedby", ids.join(" ")); else anchor.removeAttribute("aria-describedby");
    }
    anchor = null; contentKey = null;
    observer?.disconnect();
    if (tooltip.hidePopover && tooltip.matches(":popover-open")) tooltip.hidePopover();
    tooltip.hidden = true;
  }
  function show(node) {
    win.clearTimeout(timer);
    const isCheck = node.matches(".check-tag");
    const summary = node.dataset.previewSummary;
    const key = JSON.stringify([isCheck, node.dataset.previewLabel, node.dataset.previewHint, node.dataset.previewValue, summary]);
    if (node === anchor && key === contentKey) return;
    hide(); anchor = node;
    contentKey = key;
    tooltip.classList.toggle("progress-tooltip", summary != null);
    if (summary != null) tooltip.replaceChildren(summary);
    else tooltip.replaceChildren(
      ...(isCheck ? [el("strong", { class: "tooltip-question" }, [node.dataset.previewHint])] : [el("strong", {}, [node.dataset.previewLabel]), el("p", { class: "tooltip-hint" }, [node.dataset.previewHint])]),
      el("p", { class: "tooltip-value" }, [node.dataset.previewValue || "Not answered"]),
    );
    node.setAttribute("aria-describedby", [node.getAttribute("aria-describedby"), tooltip.id].filter(Boolean).join(" "));
    tooltip.hidden = false;
    // Popovers escape both scrolling columns and a modal dialog's clipping.
    if (tooltip.showPopover) tooltip.showPopover(); else (node.closest("dialog") || doc.body).append(tooltip);
    const rect = node.getBoundingClientRect(), width = tooltip.offsetWidth, height = tooltip.offsetHeight;
    tooltip.style.left = `${Math.max(8, Math.min(rect.left, win.innerWidth - width - 8))}px`;
    tooltip.style.top = `${Math.max(8, rect.bottom + height + 6 <= win.innerHeight ? rect.bottom + 6 : rect.top - height - 6)}px`;
    observer = new win.MutationObserver(() => { if (!anchor?.isConnected || anchor.closest("dialog") && !anchor.closest("dialog").open) hide(); else show(anchor); });
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "data-preview-value", "data-preview-summary"] });
  }
  const previewAt = (target) => target instanceof win.Element ? target.closest("[data-preview-label]") : null;
  const inside = (target) => target instanceof win.Node && (anchor?.contains(target) || tooltip.contains(target));
  doc.addEventListener("pointerover", (event) => { const node = previewAt(event.target); if (node) show(node); else if (tooltip.contains(event.target)) win.clearTimeout(timer); });
  doc.addEventListener("pointerout", (event) => { if (inside(event.target) && !inside(event.relatedTarget)) timer = win.setTimeout(hide, 120); });
  doc.addEventListener("focusin", (event) => { const node = previewAt(event.target); if (node) show(node); });
  doc.addEventListener("focusout", (event) => { if (previewAt(event.target) && !inside(event.relatedTarget)) hide(); });
  doc.addEventListener("click", (event) => { if (!tooltip.contains(event.target)) hide(); });
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && anchor) { event.preventDefault(); event.stopPropagation(); hide(); } }, true);
  doc.addEventListener("scroll", (event) => { if (!tooltip.contains(event.target)) hide(); }, true);
  doc.addEventListener("dragstart", hide);
  win.addEventListener("resize", hide);
  const controller = { hide };
  controllers.set(doc, controller);
  return controller;
}
