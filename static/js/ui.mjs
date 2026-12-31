export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    // Enumerated attributes need "true"/"false", not a boolean attribute's empty value.
    const stringBoolean = ["draggable", "contenteditable", "spellcheck"].includes(name) || name.startsWith("aria-");
    if (value == null || value === false && !stringBoolean) continue;
    if (name === "class") node.className = value;
    else node.setAttribute(name, value === true && !stringBoolean ? "" : String(value));
  }
  for (const child of children) {
    if (child != null && child !== false) node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Native single-choice controls, presented as buttons with keyboard support. */
export function choiceField(label, name, options, value, { inputAttrs = {}, hint = null, groupLabel = null } = {}) {
  return el("fieldset", { class: "choice-field", "aria-label": groupLabel }, [
    el("legend", { class: "choice-label" }, [label]),
    hint ? el("span", { class: "field-hint" }, [hint]) : null,
    el("div", { class: "choice-options" }, options.map((option) => el("label", { class: `choice-option${name === "priority" ? ` p${option.id}` : ""}`, title: option.hint }, [
      el("input", { ...inputAttrs, type: "radio", class: "choice-input", name, value: String(option.id), checked: String(option.id) === String(value) }),
      el("span", { class: "choice-button" }, [option.label]),
    ]))),
  ]);
}

const PATHS = {
  plus: ["M12 5v14M5 12h14"],
  search: ["M21 21l-4.5-4.5", "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z"],
  more: ["M5 12h.01M12 12h.01M19 12h.01"],
  settings: ["M4 7h16M4 17h16M8 4v6M16 14v6"],
  gear: ["M9 3h6l.5 2.5 2 1.2 2.4-.8 2 3.5-1.9 1.7v2.4l1.9 1.7-2 3.5-2.4-.8-2 1.2L15 22H9l-.5-2.5-2-1.2-2.4.8-2-3.5L4 13.9v-2.4L2.1 9.8l2-3.5 2.4.8 2-1.2Z", "M16 12.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"],
  refresh: ["M20 7v5h-5M4 17v-5h5", "M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"],
  sun: ["M12 3V1M12 23v-2M3 12H1M23 12h-2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4", "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z"],
  chevron: ["M6 9l6 6 6-6"],
  arrow: ["M4 12h16M14 6l6 6-6 6"],
  info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "M12 11v6", "M12 7.5h.01"],
  x: ["M6 6l12 12M6 18 18 6"],
  history: ["M3 11a9 9 0 1 1 2.6 7M3 4v7h7M12 7v5l3 2"],
  folder: ["M3 6h6l2 2h10v12H3Z"],
  trash: ["M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"],
  edit: ["M14 5l5 5M4 20l5-1L21 7l-5-5L4 14Z"],
  check: ["M5 12l4 4L19 6"],
  tasks: ["M9 6h12M9 12h12M9 18h12M3 5l1 1 2-2M3 11l1 1 2-2M3 17l1 1 2-2"],
  archive: ["M3 3h18v5H3ZM5 8v13h14V8M9 12h6"],
  spark: ["M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"],
  heart: ["M12 20.5c4.4-2.8 7.5-5.7 7.5-9.4A4.3 4.3 0 0 0 12 8.4 4.3 4.3 0 0 0 4.5 11.1c0 3.7 3.1 6.6 7.5 9.4Z"],
  play: ["M8 5l11 7-11 7Z"],
};

export function icon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, String(value));
  for (const d of PATHS[name] || PATHS.more) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

export function showError(id, message = "") {
  const node = document.getElementById(id);
  node.textContent = message;
  node.hidden = !message;
}

export function openDialog(id) {
  const dialog = document.getElementById(id);
  if (!dialog.open) dialog.showModal();
  return dialog;
}

/** Keep failing forms open, and guard repeated submissions while the request is in flight. */
export async function submitDialog(form, errorId, action, onSuccess = () => {}) {
  if (form.dataset.busy === "true" || !form.reportValidity()) return;
  form.dataset.busy = "true";
  showError(errorId);
  const buttons = [...form.querySelectorAll("button")];
  buttons.forEach((button) => { button.disabled = true; });
  const dialog = form.closest("dialog");
  try {
    const result = await action();
    dialog.close();
    onSuccess(result);
  } catch (error) {
    showError(errorId, error.message);
  } finally {
    form.dataset.busy = "false";
    buttons.forEach((button) => { button.disabled = false; });
  }
}

export function createMenu(host) {
  let anchor = null;
  const close = (restoreFocus = false) => {
    host.hidden = true;
    anchor?.setAttribute("aria-expanded", "false");
    if (restoreFocus && anchor?.isConnected) anchor.focus();
    anchor = null;
  };
  document.addEventListener("pointerdown", (event) => {
    if (!host.hidden && !host.contains(event.target) && !anchor?.contains(event.target)) close();
  });
  host.addEventListener("keydown", (event) => {
    const items = [...host.querySelectorAll("button")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); close(true); }
    if (event.key === "Tab") close(true);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  });
  return {
    close,
    open(trigger, items) {
      if (anchor === trigger && !host.hidden) { close(true); return; }
      close();
      anchor = trigger;
      host.replaceChildren();
      for (const item of items) {
        if (item.separator) { host.append(el("div", { class: "menu-separator", role: "separator" })); continue; }
        if (item.caption) { host.append(el("div", { class: "menu-caption" }, [item.caption])); continue; }
        const button = el("button", { type: "button", class: `menu-item${item.danger ? " danger" : ""}`, role: "menuitem" }, [icon(item.icon || "arrow", 16), item.label]);
        button.addEventListener("click", () => { close(true); Promise.resolve().then(item.run).catch(item.onError || (() => {})); });
        host.append(button);
      }
      trigger.setAttribute("aria-expanded", "true");
      host.hidden = false;
      const rect = trigger.getBoundingClientRect();
      const width = host.offsetWidth;
      const height = host.offsetHeight;
      host.style.left = `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`;
      host.style.top = `${Math.max(12, Math.min(rect.bottom + 5, window.innerHeight - height - 12))}px`;
      host.querySelector("button")?.focus();
    },
  };
}
