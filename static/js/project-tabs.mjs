/** The insertion index is measured without the dragged tab. */
export function projectDropIndex(ids, draggedId, targetId, after = false) {
  if (!ids.includes(draggedId) || draggedId === targetId) return null;
  const index = ids.filter((id) => id !== draggedId).indexOf(targetId);
  return index < 0 ? null : index + Number(after);
}

/** Native tab dragging stays separate from task dragging and project selection. */
export function createProjectTabSorting({ tabs, onMove, onError }) {
  let draggedId = null, destination = null, saving = false, suppressUntil = 0;
  const nodes = () => [...tabs.querySelectorAll("[data-project-id]")];
  const ids = () => nodes().map((tab) => tab.dataset.projectId);
  function clearHints() {
    for (const tab of nodes()) tab.classList.remove("tab-drop-before", "tab-drop-after");
    destination = null;
  }
  function cleanup() {
    clearHints();
    for (const tab of nodes()) tab.classList.remove("tab-dragging");
    draggedId = null;
  }
  async function move(id, index) {
    if (saving || index === null || ids().indexOf(id) === index) return;
    saving = true;
    tabs.setAttribute("aria-busy", "true");
    try {
      await onMove(id, index);
      nodes().find((tab) => tab.dataset.projectId === id)?.focus({ preventScroll: true });
    } catch (error) { onError(error); }
    finally { saving = false; tabs.setAttribute("aria-busy", "false"); }
  }
  tabs.addEventListener("dragstart", (event) => {
    const tab = event.target.closest("[data-project-id]");
    if (!tab || saving || !event.dataTransfer) { event.preventDefault(); return; }
    draggedId = tab.dataset.projectId;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-project-tab", draggedId);
    tab.classList.add("tab-dragging");
  });
  tabs.addEventListener("dragover", (event) => {
    if (!draggedId || saving) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    clearHints();
    const bounds = tabs.getBoundingClientRect();
    if (event.clientX < bounds.left + 32) tabs.scrollLeft -= 16;
    else if (event.clientX > bounds.right - 32) tabs.scrollLeft += 16;
    const tab = event.target.closest("[data-project-id]");
    if (!tab) {
      const last = nodes().filter((node) => node.dataset.projectId !== draggedId).at(-1);
      if (last && event.clientX >= last.getBoundingClientRect().right) {
        destination = ids().length - 1;
        last.classList.add("tab-drop-after");
      }
      return;
    }
    const rect = tab.getBoundingClientRect(), after = event.clientX >= rect.left + rect.width / 2;
    destination = projectDropIndex(ids(), draggedId, tab.dataset.projectId, after);
    if (destination !== null) tab.classList.add(after ? "tab-drop-after" : "tab-drop-before");
  });
  tabs.addEventListener("dragleave", (event) => {
    if (!tabs.contains(event.relatedTarget)) clearHints();
  });
  tabs.addEventListener("drop", (event) => {
    if (!draggedId) return;
    event.preventDefault();
    const id = draggedId, index = destination;
    suppressUntil = Date.now() + 350;
    cleanup();
    void move(id, index);
  });
  tabs.addEventListener("dragend", () => {
    suppressUntil = Date.now() + 350;
    cleanup();
  });
  // Capture before the app's project-selection handler, including a post-drop click.
  tabs.addEventListener("click", (event) => {
    if (draggedId || Date.now() < suppressUntil) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
  tabs.addEventListener("keydown", (event) => {
    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const tab = event.target.closest("[data-project-id]");
    if (!tab) return;
    event.preventDefault();
    const index = ids().indexOf(tab.dataset.projectId) + (event.key === "ArrowLeft" ? -1 : 1);
    if (index >= 0 && index < ids().length) void move(tab.dataset.projectId, index);
  });
}
