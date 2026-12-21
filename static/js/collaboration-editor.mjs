import { el, icon } from "./ui.mjs";
import { ROLES, roleName } from "./collaboration.mjs";

/** Select existing project people/types; catalog management belongs to the project. */
export function createCollaborationEditor({ projectId, initial, store, onChange, onManageStakeholders = () => {}, onManageMeetings = () => {} }) {
  const node = el("section", { class: "collaboration-editor", "aria-label": "Communication" });
  const project = () => store.state.projects.find((item) => item.id === projectId);
  let links = structuredClone(initial.stakeholders || []), scenes = [...(initial.scene_ids || [])];
  const drafts = new Map(links.map((link) => [link.stakeholder_id, link]));
  const peopleTags = el("div", { class: "collaboration-tags", role: "group", "aria-label": "Select stakeholders" });
  const sceneTags = el("div", { class: "collaboration-tags", role: "group", "aria-label": "Select meeting types" });
  const rows = el("div", { class: "collaboration-links" });
  const tag = (name, selected, action, attrs = {}) => {
    const button = el("button", { class: "button quiet selection-tag", type: "button", "aria-pressed": selected, ...attrs }, [name]);
    button.addEventListener("click", action);
    return button;
  };
  function renderPeople() {
    peopleTags.replaceChildren(...(project()?.stakeholders || []).map((person) => tag(person.name, links.some((link) => link.stakeholder_id === person.id), () => {
      const existing = links.find((link) => link.stakeholder_id === person.id);
      if (existing) { drafts.set(person.id, existing); links = links.filter((link) => link !== existing); }
      else links.push(drafts.get(person.id) || { stakeholder_id: person.id, role: "", reason: "" });
      renderPeople(); renderRows();
      peopleTags.querySelector(`[data-person-id="${CSS.escape(person.id)}"]`)?.focus({ preventScroll: true });
      onChange();
    }, { "data-person-id": person.id })));
    if (!project()?.stakeholders?.length) peopleTags.append(el("p", { class: "field-hint" }, ["No stakeholders yet. Use ＋ to manage project stakeholders."]));
  }
  function renderRows() {
    rows.replaceChildren(...links.map((link) => {
      const person = project()?.stakeholders?.find((item) => item.id === link.stakeholder_id);
      const name = person?.name || "Unknown stakeholder";
      const reason = el("textarea", { rows: 1, maxlength: 1000, "aria-label": `Communication with ${name}`, placeholder: "What to discuss, request or watch for…" }, [link.reason]);
      reason.addEventListener("input", () => { link.reason = reason.value; });
      const roles = el("div", { class: "collaboration-tags", role: "group", "aria-label": `Role for ${name}` });
      const summary = el("summary", {}, [`Role: ${roleName(link.role)}`]);
      const refreshRoles = () => roles.replaceChildren(...ROLES.map(([id, label]) => tag(label, link.role === id, () => {
        link.role = id; summary.textContent = `Role: ${roleName(id)}`; refreshRoles();
        roles.querySelector(`[data-role="${id}"]`)?.focus({ preventScroll: true }); onChange();
      }, { "data-role": id })));
      refreshRoles();
      return el("div", { class: "collaboration-link", "data-communication-person": link.stakeholder_id }, [
        el("label", { class: "communication-row" }, [el("strong", {}, [name]), reason]),
        el("details", { class: "communication-role" }, [summary, roles]),
      ]);
    }));
  }
  function renderScenes() {
    sceneTags.replaceChildren(...(project()?.scenes || []).map((scene) => tag(scene.name, scenes.includes(scene.id), () => {
      scenes = scenes.includes(scene.id) ? scenes.filter((id) => id !== scene.id) : [...scenes, scene.id];
      renderScenes(); sceneTags.querySelector(`[data-scene-id="${CSS.escape(scene.id)}"]`)?.focus({ preventScroll: true }); onChange();
    }, { "data-scene-id": scene.id })));
    if (!project()?.scenes?.length) sceneTags.append(el("p", { class: "field-hint" }, ["No meeting types yet. Use ＋ to manage project meetings."]));
  }
  const manage = el("button", { class: "icon-button collaboration-manage", type: "button", "aria-label": "Manage project stakeholders", title: "Manage project stakeholders", "data-manage-stakeholders": "" }, [icon("plus", 14)]);
  manage.addEventListener("click", () => onManageStakeholders(projectId));
  const manageMeetings = el("button", { class: "icon-button collaboration-manage", type: "button", "aria-label": "Manage meetings", title: "Manage meetings", "data-manage-meetings": "" }, [icon("plus", 14)]);
  manageMeetings.addEventListener("click", () => onManageMeetings(projectId));
  node.append(el("h3", {}, ["Communication"]), el("div", { class: "collaboration-heading" }, [el("h4", {}, ["Stakeholders"]), manage]), peopleTags, rows, el("div", { class: "collaboration-heading" }, [el("h4", {}, ["Meeting types"]), manageMeetings]), sceneTags);
  renderPeople(); renderRows(); renderScenes();
  return {
    node, projectId,
    refresh() {
      const people = new Set((project()?.stakeholders || []).map((item) => item.id));
      const meetings = new Set((project()?.scenes || []).map((item) => item.id));
      links = links.filter((link) => people.has(link.stakeholder_id));
      for (const id of drafts.keys()) if (!people.has(id)) drafts.delete(id);
      scenes = scenes.filter((id) => meetings.has(id));
      renderPeople(); renderRows(); renderScenes();
    },
    read: () => ({ stakeholders: structuredClone(links).map((link) => ({ ...link, reason: link.reason.trim() })), scene_ids: [...scenes] }),
  };
}
