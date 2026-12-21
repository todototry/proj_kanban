import { el } from "./ui.mjs";
import { stageName, moveQuestions, questionField, readChecks, transitionAllowed, transitionHint } from "./workflow.mjs";

/** Optional family update: each child keeps its own checks and transition rules. */
export function createSubtaskMove(task, target, tasks, rules, settings) {
  const children = task.parent_id ? [] : tasks.filter((child) => child.parent_id === task.id);
  const affected = children.filter((child) => child.status !== target);
  const node = el("section", { hidden: !children.length });
  const toggle = el("input", { type: "checkbox", name: "update_subtasks", disabled: !affected.length });
  const fields = el("fieldset", { disabled: true, hidden: true, class: "question-fields move-subtask-fields" });
  const groups = new Map();
  node.append(el("label", { class: "checkbox-field" }, [toggle, `Also update subtasks (${affected.length})`]));
  const preview = el("details", { class: "move-reference" }, [el("summary", {}, [affected.length ? "Affected subtasks" : "Subtasks already match"])]);
  node.append(preview);
  for (const child of children) {
    preview.append(el("p", { class: "field-hint", "data-subtask-move-id": child.id }, [
      `${child.title}: ${stageName(child.status)}${child.status === target ? " · unchanged" : ` → ${stageName(target)}`}`,
    ]));
    if (child.status === target) continue;
    const group = el("section", { "data-subtask-checks": child.id });
    group.append(el("h3", {}, [child.title]));
    if (!transitionAllowed(child.status, target, rules)) {
      group.append(el("p", { class: "form-error" }, [transitionHint(child.status, target) || "This subtask cannot move directly to the target status. Move it separately first, or leave the option unchecked."]));
    } else {
      for (const item of moveQuestions(child, target, rules, settings)) {
        const field = questionField(item, child.checks?.[item.id] || "", { required: true, compact: true });
        for (const input of field.querySelectorAll("[name]")) input.name = `subtask-${child.id}-${input.name}`;
        group.append(field);
      }
    }
    groups.set(child.id, group);
    fields.append(group);
  }
  toggle.addEventListener("change", () => { fields.disabled = !toggle.checked; fields.hidden = !toggle.checked; });
  node.append(fields);
  return { node, read() {
    if (!toggle.checked) return { update_subtasks: false, subtask_checks: {} };
    const invalid = affected.find((child) => !transitionAllowed(child.status, target, rules));
    if (invalid) throw new Error(`Subtask “${invalid.title}” cannot move directly to ${stageName(target)}. Move it separately first, or leave the option unchecked.`);
    return { update_subtasks: true, subtask_checks: Object.fromEntries(affected.map((child) => [child.id, readChecks(groups.get(child.id))])) };
  } };
}
