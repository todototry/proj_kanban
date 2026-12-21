import { el, openDialog, showError } from "./ui.mjs";

/** A project-level management page with a persistent list and inline editing. */
export function createCatalogManager({ store, onChange = () => {} }) {
  const dialog = document.getElementById("catalog-dialog"), form = document.getElementById("catalog-form");
  const list = document.getElementById("catalog-list"), fields = document.getElementById("catalog-fields");
  const confirmation = document.getElementById("catalog-confirmation"), remove = document.getElementById("catalog-delete");
  let projectId = null, kind = "stakeholders", selectedId = null, deleting = false, busy = false;
  const project = () => store.state.projects.find((item) => item.id === projectId);
  const items = () => project()?.[kind] || [];
  const selected = () => items().find((item) => item.id === selectedId);
  function renderList() {
    list.replaceChildren(...items().map((item) => {
      const button = el("button", { class: "button quiet", type: "button", "aria-pressed": item.id === selectedId, "data-catalog-id": item.id }, [item.name]);
      button.addEventListener("click", () => edit(item.id)); return button;
    }));
    if (!items().length) list.append(el("p", { class: "field-hint" }, [kind === "stakeholders" ? "No stakeholders yet." : "No meeting types yet."]));
  }
  function edit(id = null) {
    if (busy) return;
    selectedId = id; deleting = false; showError("catalog-error");
    document.getElementById("catalog-status").textContent = "";
    const item = selected();
    form.elements.name.value = item?.name || ""; form.elements.description.value = item?.description || "";
    document.getElementById("catalog-editor-title").textContent = item ? `Edit ${item.name}` : kind === "stakeholders" ? "New stakeholder" : "New meeting type";
    fields.hidden = false; confirmation.hidden = true; form.elements.name.required = true;
    document.getElementById("catalog-submit").textContent = "Save"; remove.hidden = !item;
    renderList(); form.elements.name.focus();
  }
  function open(id, collection) {
    if (busy || !store.state.projects.some((item) => item.id === id)) return;
    projectId = id; kind = collection;
    document.getElementById("catalog-title").textContent = kind === "stakeholders" ? "Manage stakeholders" : "Manage meetings";
    document.getElementById("catalog-project").textContent = project().name;
    document.getElementById("catalog-description-label").textContent = kind === "stakeholders" ? "Team or role (optional)" : "Description (optional)";
    document.getElementById("catalog-new").textContent = kind === "stakeholders" ? "＋ New stakeholder" : "＋ New meeting type";
    openDialog("catalog-dialog"); edit(items()[0]?.id || null);
  }
  document.getElementById("catalog-new").addEventListener("click", () => edit());
  document.getElementById("catalog-cancel-delete").addEventListener("click", () => edit(selectedId));
  remove.addEventListener("click", () => {
    if (!selected() || busy) return;
    deleting = true;
    const count = (project().tasks || []).filter((task) => kind === "stakeholders" ? task.stakeholders?.some((link) => link.stakeholder_id === selectedId) : task.scene_ids?.includes(selectedId)).length;
    document.getElementById("catalog-delete-note").textContent = `Delete “${selected().name}” and remove its associations from ${count} task${count === 1 ? "" : "s"}? Tasks themselves will not be deleted.`;
    fields.hidden = true; confirmation.hidden = false; form.elements.name.required = false;
    remove.hidden = true; document.getElementById("catalog-submit").textContent = "Confirm delete";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    busy = true; form.dataset.busy = "true"; showError("catalog-error");
    const controls = [...dialog.querySelectorAll("button, input, textarea")]; controls.forEach((node) => { node.disabled = true; });
    const id = selectedId, isDelete = deleting;
    try {
      const state = await store.mutate(`/api/projects/${encodeURIComponent(projectId)}/collaboration/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`, {
        method: isDelete ? "DELETE" : id ? "PATCH" : "POST",
        ...(isDelete ? {} : { body: { name: form.elements.name.value.trim(), description: form.elements.description.value.trim() } }),
      });
      const collection = state.projects.find((item) => item.id === projectId)[kind];
      onChange(projectId);
      selectedId = isDelete ? collection[0]?.id || null : id || collection.at(-1).id;
      busy = false; edit(selectedId);
      document.getElementById("catalog-status").textContent = isDelete ? "Deleted. Tasks kept." : "Saved locally";
    } catch (error) { showError("catalog-error", error.message); }
    finally { busy = false; form.dataset.busy = "false"; controls.forEach((node) => { node.disabled = false; }); }
  });
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  return { open };
}
