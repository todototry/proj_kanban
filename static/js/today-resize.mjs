/** A temporary tray size, bounded to leave some workspace visible. */
export function focusHeight(height, minimum, maximum) {
  return Math.round(Math.max(minimum, Math.min(maximum, height)));
}

export function createTodayResize({ panel, handle, workspace, expand }) {
  const win = panel.ownerDocument.defaultView, body = panel.ownerDocument.body;
  let height = null, drag = null;
  function limits() {
    const minimum = panel.querySelector(".focus-header").getBoundingClientRect().height + 64;
    const maximum = Math.max(minimum, panel.getBoundingClientRect().bottom - workspace().getBoundingClientRect().top - 100);
    return { minimum, maximum };
  }
  function apply(next) {
    const { minimum, maximum } = limits();
    height = focusHeight(next, minimum, maximum);
    panel.style.setProperty("--focus-height", `${height}px`);
    panel.classList.add("is-resized");
    handle.setAttribute("aria-valuemin", Math.round(minimum));
    handle.setAttribute("aria-valuemax", Math.round(maximum));
    handle.setAttribute("aria-valuenow", height);
  }
  function reset() {
    height = null;
    panel.style.removeProperty("--focus-height");
    panel.classList.remove("is-resized");
    handle.removeAttribute("aria-valuenow");
  }
  function finish(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    panel.classList.remove("is-resizing");
    body.classList.remove("is-focus-resizing");
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  }
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    expand();
    handle.focus({ preventScroll: true });
    drag = { id: event.pointerId, y: event.clientY, height: panel.getBoundingClientRect().height };
    handle.setPointerCapture(event.pointerId);
    panel.classList.add("is-resizing");
    body.classList.add("is-focus-resizing");
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag && event.pointerId === drag.id) apply(drag.height + drag.y - event.clientY);
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(name, finish);
  handle.addEventListener("dblclick", reset);
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowUp", "ArrowDown", "Home"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Home") { reset(); return; }
    expand();
    apply((height ?? panel.getBoundingClientRect().height) + (event.key === "ArrowUp" ? 40 : -40));
  });
  win.addEventListener("resize", () => { if (height !== null && !panel.hidden && !panel.classList.contains("is-folded")) apply(height); });
}
