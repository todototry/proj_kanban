import { el } from "./ui.mjs";
import { stageName, filterValues } from "./workflow.mjs";
import { discussionGroups, roleName } from "./collaboration.mjs";
import { attentionState } from "./attention.mjs";

/** Read-only projections; all catalog editing uses project management. */
export function createDiscussionView({ host, onOpen, onFilter, onManage }) {
  const archivePreferences = new Map();
  function render({ project, kind, filters }) {
    const scroll = host.scrollTop;
    host.replaceChildren();
    if (!project) { host.append(el("p", { class: "field-hint" }, ["Create a project first."])); return; }
    const person = kind === "stakeholders", key = person ? "stakeholder" : "scene", selected = filterValues(filters[key]);
    const showArchived = archivePreferences.get(project.id) || false;
    const groups = discussionGroups(project, kind, filters, showArchived);
    const manage = el("button", { class: "button secondary", type: "button" }, [person ? "Manage stakeholders" : "Manage meetings"]);
    manage.addEventListener("click", () => onManage(project.id, kind));
    const archived = el("input", { type: "checkbox", checked: showArchived });
    archived.addEventListener("change", () => { archivePreferences.set(project.id, archived.checked); render({ project, kind, filters }); });
    host.append(el("div", { class: "discussion-header" }, [el("div", {}, [el("h2", {}, [person ? "Stakeholders" : "Meetings"]), el("p", { class: "field-hint" }, [person ? "Related tasks and what to discuss with each person." : "Find tasks suitable for each meeting type. This is not a scheduled agenda."])]), el("label", { class: "discussion-archive" }, [archived, "Show archived"]), manage]));
    const sidebar = el("nav", { class: "discussion-sidebar", "aria-label": person ? "Project stakeholders" : "Meeting types" });
    const all = el("button", { type: "button", class: "button quiet", "data-filter-value": "", "aria-pressed": !selected.length }, [person ? "All stakeholders" : "All meeting types"]);
    all.addEventListener("click", () => onFilter(key, "")); sidebar.append(all);
    for (const group of discussionGroups(project, kind, { ...filters, [key]: [] }, showArchived)) {
      const button = el("button", { type: "button", class: "button quiet", "data-filter-value": group.id, "aria-pressed": selected.includes(group.id) }, [group.name, el("span", { class: "small-count" }, [group.tasks.length])]);
      button.addEventListener("click", () => onFilter(key, group.id)); sidebar.append(button);
    }
    const content = el("div", { class: "discussion-content" });
    for (const group of groups) {
      const heading = el("div", { class: "discussion-group-heading" }, [el("h3", {}, [group.name]), el("span", { class: "small-count" }, [group.tasks.length])]);
      const section = el("section", { class: "discussion-group" }, [heading, group.description ? el("p", { class: "field-hint" }, [group.description]) : null]);
      for (const task of group.tasks) {
        const open = el("button", { class: "discussion-task-title", type: "button", "data-discussion-task-id": task.id }, [task.title]);
        open.addEventListener("click", () => onOpen(task.id));
        const parent = project.tasks.find((item) => item.id === task.parent_id);
        const item = el("article", { class: "discussion-task" }, [el("div", { class: "collaboration-heading" }, [open, el("span", { class: "detail-status" }, [stageName(task.status)])]), parent ? el("p", { class: "field-hint" }, [`Subtask · ${parent.title}`]) : null]);
        const links = (task.stakeholders || []).filter((link) => !person || group.id === link.stakeholder_id);
        for (const link of links) {
          const name = project.stakeholders.find((p) => p.id === link.stakeholder_id)?.name || "Unknown stakeholder";
          item.append(el("p", {}, [`${person ? "" : `${name} · `}${roleName(link.role)} · ${link.reason || "No communication note"}`]));
        }
        if (!links.length) item.append(el("p", { class: "field-hint" }, ["No stakeholders linked"]));
        const names = (task.scene_ids || []).map((id) => project.scenes.find((scene) => scene.id === id)?.name).filter(Boolean);
        if (names.length) item.append(el("p", { class: "field-hint" }, [`Meetings: ${names.join(" · ")}`]));
        const attentionNote = attentionState(task).attention_note;
        if (attentionNote) item.append(el("p", { class: "discussion-next" }, [`Attention note: ${attentionNote}`]));
        if (task.deadline) item.append(el("p", { class: "field-hint" }, [`Due: ${task.deadline}`]));
        section.append(item);
      }
      if (!group.tasks.length) section.append(el("p", { class: "field-hint" }, ["No matching tasks. Select stakeholders or meeting types in task details."]));
      content.append(section);
    }
    host.append(el("div", { class: "discussion-layout" }, [sidebar, content])); host.scrollTop = scroll;
  }
  return { render };
}
