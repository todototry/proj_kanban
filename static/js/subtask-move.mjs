import { el } from "./ui.mjs";
import { stageName, executionComplete } from "./workflow.mjs";

/** One-time parent-directed synchronization; independent child moves stay separate. */
export function createSubtaskMove(task, target, tasks) {
  const children = task.parent_id ? [] : tasks.filter((child) => child.parent_id === task.id);
  const affected = children.filter((child) => child.status !== target);
  const node = el("section", { hidden: !children.length });
  const toggle = el("input", { type: "checkbox", name: "update_subtasks", disabled: !affected.length });
  node.append(el("label", { class: "checkbox-field" }, [toggle, `Also update subtasks (${affected.length})`]));
  const guidance = el("p", { class: "field-hint", hidden: true }, ["Only the parent's required checks apply. Subtasks can skip stages; their answers and parent relationship stay unchanged. They can still move independently afterward."]);
  const reopening = affected.filter((child) => executionComplete(child) && !["delivering", "archived"].includes(target));
  const warning = el("p", { class: "field-hint", hidden: true }, [`This reopens ${reopening.length} completed subtask(s): ${reopening.map((child) => `“${child.title}”`).join(", ")}.`]);
  node.append(guidance, warning);
  const preview = el("details", { class: "move-reference" }, [el("summary", {}, [affected.length ? "Affected subtasks" : "Subtasks already match"])]);
  node.append(preview);
  for (const child of children) {
    preview.append(el("p", { class: "field-hint", "data-subtask-move-id": child.id }, [
      `${child.title}: ${stageName(child.status)}${child.status === target ? " · unchanged" : ` → ${stageName(target)}`}`,
    ]));
  }
  toggle.addEventListener("change", () => {
    guidance.hidden = !toggle.checked;
    warning.hidden = !toggle.checked || !reopening.length;
  });
  return { node, read() {
    return { update_subtasks: toggle.checked, subtask_checks: {} };
  } };
}
