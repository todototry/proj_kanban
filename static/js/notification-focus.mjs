/** Brief locator feedback, never a selection or an edit. */
const cleanups = new WeakMap();
export function flashNotificationTargets(nodes) {
  const targets = [...new Set([...nodes].filter(Boolean))];
  targets[0]?.scrollIntoView({ block: "nearest", behavior: "auto" });
  for (const node of targets) {
    cleanups.get(node)?.();
    node.classList.remove("notification-target");
    void node.offsetWidth;
    node.classList.add("notification-target");
    const timer = setTimeout(() => cleanup(), 2400);
    const cleanup = () => {
      clearTimeout(timer);
      node.classList.remove("notification-target");
      cleanups.delete(node);
    };
    cleanups.set(node, cleanup);
  }
  return targets.length;
}

export function taskNotificationTargets(root, { fields = [], subtasks = false, task_ids = [] } = {}) {
  if (!root) return [];
  if (subtasks) {
    const rows = task_ids.flatMap((id) => [...root.querySelectorAll(`[data-child-id="${CSS.escape(id)}"]`)]);
    return [root.querySelector(".detail-subtasks"), ...rows].filter(Boolean);
  }
  const targets = fields.map((field) => {
    if (field.startsWith("checks.")) return root.querySelector(`[data-check="${CSS.escape(field.slice(7))}"]`)?.closest(".current-check")
      || root.querySelector(`[data-check-preview="${CSS.escape(field.slice(7))}"]`);
    return root.querySelector(`[name="${CSS.escape(field)}"]`);
  }).filter(Boolean);
  return targets.length ? targets : [root.querySelector('[name="title"]') || root];
}
