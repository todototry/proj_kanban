import { createGantt } from "../static/js/gantt.mjs";
import { el } from "../static/js/ui.mjs";
import { localDay } from "../static/js/workflow.mjs";
import { shiftDay } from "../static/js/schedule.mjs";

export function registerGanttTests(test, assert, equal) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const click = (root, text) => { const node = [...root.querySelectorAll("button")].find((b) => b.textContent === text || b.title === text || b.getAttribute("aria-label")?.startsWith(`${text}: `)); assert(node, `Missing button ${text}`); node.click(); };
  const opened = () => document.querySelector("dialog.planning-dialog[open]");
  const settings = (s, id) => s.group(id);
  const inline = opened;
  function drop(source, target, clientX = 0) {
    const transfer = new DataTransfer();
    const before = target.getBoundingClientRect();
    const start = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer });
    source.dispatchEvent(start); assert(!start.defaultPrevented, "Reference drag must not be cancelled by the board");
    equal(target.getBoundingClientRect().top, before.top);
    const over = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer });
    target.dispatchEvent(over); assert(over.defaultPrevented, "Explicit target accepts this task");
    equal(target.getBoundingClientRect().top, before.top);
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX }));
    source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
  }
  function pointer(node, delta, cancel = false) {
    // DOM tests stub capture for synthetic pointers; actual-device coverage is separate.
    node.setPointerCapture = () => {}; node.hasPointerCapture = () => false;
    node.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 7, button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    node.dispatchEvent(new PointerEvent("pointermove", { pointerId: 7, clientX: 100 + delta, clientY: 100, bubbles: true }));
    if (cancel) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    else node.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7, bubbles: true }));
  }
  function setup() {
    const previousScale = localStorage.getItem("proj_kanban_gantt_scale"); localStorage.setItem("proj_kanban_gantt_scale", "week");
    const previousCompact = localStorage.getItem("proj_kanban_gantt_compact"); localStorage.setItem("proj_kanban_gantt_compact", "true");
    const today = localDay();
    const project = { id: "gantt-dom", name: "Planning", tasks: [
      { id: "g-a", title: "Shared parent", status: "in_progress", parent_id: null, progress: 40, started_at: today, deadline: shiftDay(today, 3) },
      { id: "g-b", title: "Undated child", status: "in_progress", parent_id: "g-a", progress: 0 },
      { id: "g-c", title: "Independent task", status: "delivering", progress: 100, started_at: today, deadline: today },
    ], milestones: [
      { id: "g-m1", title: "Release ready", status: "open", hidden: false, target_date: shiftDay(today, 2), criteria: "Verified", task_ids: ["g-a", "g-b"], action_log: [] },
      { id: "g-m2", title: "Demo ready", status: "open", hidden: false, target_date: shiftDay(today, 5), criteria: "Demo verified", task_ids: ["g-a"], action_log: [] },
    ], plate: { entries: [{ task_id: "g-b", active: true, bandwidth: 1 }], reviews: [] } };
    const writes = [], opens = [], host = el("section", { class: "gantt-workspace", style: "height:650px" }); document.body.append(host);
    let fail = false;
    const store = {
      project: () => project, task: (id) => project.tasks.find((t) => t.id === id),
      async mutate(path, { method, body }) {
        if (fail) throw new Error("Simulated save failure");
        writes.push({ path, method, body: structuredClone(body) });
        if (path.endsWith("/dependencies")) this.task(decodeURIComponent(path.split("/").at(-2))).predecessor_ids = [...body.predecessor_ids];
        else if (path.startsWith("/api/tasks/")) Object.assign(this.task(decodeURIComponent(path.split("/").at(-1))), Object.fromEntries(Object.entries(body).filter(([key]) => !["record_log", "expected_dates"].includes(key))));
        else if (path.endsWith("/display")) for (const item of project.milestones) item.hidden = !body.milestone_ids.includes(item.id);
        else {
          const item = project.milestones.find((m) => m.id === path.split("/").at(-1));
          if (method === "POST") project.milestones.push({ id: "g-new", status: "open", hidden: false, task_ids: [], action_log: [], ...body });
          else if (method === "DELETE") project.milestones = project.milestones.filter((m) => m !== item);
          else { Object.assign(item, body); if (body.status) item.hidden = body.status === "achieved"; }
        }
        ui.render({ project, filters: {} }); return { projects: [project] };
      },
    };
    const ui = createGantt({ host, store, onOpen: (id) => opens.push(id), onError: (e) => { throw e; } });
    ui.render({ project, filters: {} });
    const group = (id) => host.querySelector(`[data-milestone-id="${id}"]`);
    const cleanup = () => {
      for (const dialog of document.querySelectorAll("dialog.planning-dialog")) dialog.close(); host.remove();
      if (previousScale == null) localStorage.removeItem("proj_kanban_gantt_scale"); else localStorage.setItem("proj_kanban_gantt_scale", previousScale);
      if (previousCompact == null) localStorage.removeItem("proj_kanban_gantt_compact"); else localStorage.setItem("proj_kanban_gantt_compact", previousCompact);
    };
    return { project, writes, opens, host, ui, group, cleanup, fail: (value) => { fail = value; } };
  }

  test("Gantt: mixed-stage task pool keeps family context and a delivery-column reference", () => {
    const s = setup();
    try {
      s.project.tasks[1].status = "delivering";
      s.project.tasks[1].progress = 100;
      s.ui.render({ project: s.project, filters: {} });
      click(s.host, "Task pool");
      const parent = s.host.querySelector('.gantt-task-pool [data-status="in_progress"] > .cards > .task-group > .card[data-task-id="g-a"]');
      equal(parent.querySelector("[data-subtask-progress]").textContent, "1/1 completed");
      assert(parent.querySelector(".subtask-ready"), "Parent is ready for review, not auto-completed");
      parent.querySelector(".subtask-toggle").click();
      const refreshed = s.host.querySelector('.gantt-task-pool [data-status="in_progress"] > .cards > .task-group');
      assert(refreshed.querySelector('.children [data-task-id="g-b"].is-delivered'), "Delivered child remains under the parent");
      const reference = s.host.querySelector('.gantt-task-pool [data-status="delivering"] [data-task-id="g-b"]');
      assert(reference.querySelector(".card-parent").textContent.includes("Shared parent"), "Delivery reference names its parent");
      assert(!reference.querySelector(".card-complete"), "Planning pool keeps association-only actions");
      equal(s.project.tasks[0].status, "in_progress");
    } finally { s.cleanup(); }
  });

  test("Gantt: task dates render shared bars and honest today placeholders without another date schema", () => {
    const s = setup();
    try {
      equal(s.host.querySelectorAll('[data-task-id="g-a"] .gantt-bar').length, 2);
      const placeholder = s.group("g-m1").querySelector('[data-task-id="g-b"] .date-placeholder');
      assert(placeholder.getAttribute("aria-label").includes(localDay()), "Undated task anchors at today"); equal(placeholder.style.left, "112px");
      assert(!s.project.tasks[1].started_at && !s.project.tasks[1].deadline, "Placeholder is not saved task data");
      assert(s.host.querySelector('[data-task-id="g-c"] .gantt-bar'), "Independent Delivering task remains visible");
      assert(s.group("g-m1").textContent.includes("After milestone target"), "Late task dates are advisory");
      assert(![...s.host.querySelectorAll("button")].some((b) => ["Dates", "Reopen", "Cancel"].includes(b.textContent)), "No extra Dates editor or primary lifecycle noise");
      click(settings(s, "g-m1"), "History"); assert(opened().querySelector("table"), "History opens in a dialog"); click(opened(), "Close");
      assert(!s.host.querySelector(".gantt-legend, .gantt-common-drop, .gantt-settings-row"), "No permanent instructions or inline settings");
      s.host.querySelector('.gantt-task-title').click(); equal(s.opens, ["g-a"]); equal(s.writes, []);
      s.ui.render({ project: s.project, filters: { query: "Undated child" } }); equal(s.project.milestones[0].task_ids, ["g-a", "g-b"]);
    } finally { s.cleanup(); }
  });

  test("Gantt: task-detail milestone links can open hidden completed milestones without changing display", () => {
    const s = setup();
    try {
      s.project.milestones[1].hidden = true; s.project.milestones[1].status = "achieved";
      s.ui.render({ project: s.project, filters: {} });
      assert(!s.group("g-m2"), "The completed milestone stays hidden on the timeline");
      s.ui.openMilestone("g-m2");
      assert(opened()?.textContent.includes("Demo ready") && opened()?.textContent.includes("Completed"), "Its actions open directly from the association link");
      equal(s.writes, []);
      assert(s.project.milestones[1].hidden, "Opening a link does not unhide or reopen the milestone");
    } finally { s.cleanup(); }
  });
  test("Gantt: compact mode, calendar context, risk filter and fit navigation preserve task data", () => {
    const s = setup();
    try {
      const before = structuredClone(s.project);
      assert(s.host.querySelector(".gantt-axis-month") && s.host.querySelector(".gantt-today-label"), "Calendar shows month and today");
      click(s.host, "Compact"); assert(s.host.querySelector('[aria-pressed]'), "Density is configurable");
      s.host.querySelector('[aria-label="Show timing risks only"]').click();
      assert(s.group("g-m1").querySelector('[data-task-id="g-a"]'), "Late task remains");
      assert(!s.host.querySelector('[data-task-id="g-c"]'), "On-time independent task is filtered out");
      s.host.querySelector('[aria-label="Show timing risks only"]').click();
      click(s.host, "Fit all"); assert(s.host.querySelector('[aria-label="Fit all displayed tasks and milestones"]').getAttribute("aria-pressed") === "true", "Fit is active");
      assert(s.host.querySelector(".gantt-scroll").scrollWidth <= s.host.querySelector(".gantt-scroll").clientWidth + 2, "Plans fit without horizontal scrolling");
      click(s.host, "Today"); equal(s.host.querySelector(".gantt-scroll").scrollLeft, 0);
      equal(s.project, before); equal(s.writes, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: toolbar puts view actions first and arrows on either side of Today", () => {
    const s = setup();
    try {
      const toolbar = s.host.querySelector(".gantt-toolbar");
      equal([...toolbar.children].slice(0, 5).map((node) => node.textContent.split(" ")[0]), ["Task", "Fit", "Compact", "Risks", "Links"]);
      equal(toolbar.children[5].getAttribute("aria-label"), "Timeline dates");
      const time = toolbar.querySelector(".gantt-time-controls");
      equal(time.firstElementChild.getAttribute("aria-label"), "Timeline scale");
      const current = time.querySelector(".gantt-current-range");
      equal([...current.children].slice(0, 3).map((node) => node.textContent), ["←", "Today", "→"]);
      equal(current.children[0].getAttribute("aria-label"), "Earlier dates");
      equal(current.children[2].getAttribute("aria-label"), "Later dates");
      assert(current.children[3].classList.contains("gantt-date-range"), "Date interval follows navigation");
      equal(getComputedStyle(current).whiteSpace, "nowrap");
      click(time, "Today");
      assert(s.host.querySelector(".gantt-date-range").textContent.includes(localDay().slice(0, 7)), "Today still updates the displayed interval");
      equal(s.writes, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: milestone lines stay inside their own group, align with diamonds and follow previews", () => {
    const s = setup();
    try {
      equal(s.host.querySelectorAll(".gantt-milestone-line").length, 2);
      for (const id of ["g-m1", "g-m2"]) {
        const group = s.group(id), line = group.querySelector(".gantt-milestone-line"), diamond = group.querySelector(".gantt-diamond");
        const r = line.getBoundingClientRect(), d = diamond.getBoundingClientRect(), g = group.getBoundingClientRect();
        assert(Math.abs(r.top - g.top) < 1 && Math.abs(r.bottom - g.bottom) < 1, "Line spans only its milestone group");
        assert(Math.abs(r.x + r.width / 2 - d.x - d.width / 2) < 1, "Line aligns with diamond center");
        equal(getComputedStyle(line).pointerEvents, "none");
      }
      const diamond = s.group("g-m1").querySelector(".gantt-diamond"), line = s.group("g-m1").querySelector(".gantt-milestone-line");
      diamond.setPointerCapture = () => {}; diamond.hasPointerCapture = () => false;
      diamond.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 7, button: 0, clientX: 100, bubbles: true, cancelable: true }));
      diamond.dispatchEvent(new PointerEvent("pointermove", { pointerId: 7, clientX: 132, bubbles: true }));
      equal(line.style.translate, "32px");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      equal(line.style.translate, "");
      s.group("g-m1").querySelector('[aria-label="Toggle Release ready"]').click();
      const folded = s.group("g-m1");
      equal(folded.querySelector(".gantt-milestone-line").getBoundingClientRect().height, folded.getBoundingClientRect().height);
      equal(s.writes, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: dependency dots do not intercept bar edges and the start dot never opens a manager", async () => {
    const s = setup();
    try {
      assert(!s.host.querySelector(".gantt-dependency-button"), "No duplicate sidebar dependency manager");
      for (const compact of [true, false]) {
        if (s.host.classList.contains("gantt-compact") !== compact) click(s.host, "Compact");
        for (const scale of ["day", "week", "month"]) {
          const select = s.host.querySelector('[aria-label="Timeline scale"]'); select.value = scale; select.dispatchEvent(new Event("change"));
          s.host.scrollIntoView({ block: "start" });
          const bar = s.group("g-m1").querySelector(".gantt-bar"), r = bar.getBoundingClientRect();
          for (const side of ["start", "end"]) {
            const port = bar.querySelector(`.gantt-dependency-${side === "start" ? "head" : "tail"}`), p = port.getBoundingClientRect();
            assert(p.bottom <= r.top, "Connection dot is above the date bar");
            const edge = bar.querySelector(`.gantt-resize-${side}`), e = edge.getBoundingClientRect();
            equal(document.elementFromPoint(e.x + e.width / 2, e.y + e.height / 2), edge);
          }
          bar.querySelector(".gantt-dependency-head").click(); assert(!opened(), "Start dot is only a connection target");
        }
      }
      const bar = () => s.group("g-m1").querySelector(".gantt-bar");
      pointer(bar().querySelector(".gantt-resize-end"), 6); await tick();
      equal(s.project.tasks[0].deadline, shiftDay(localDay(), 4));
      pointer(bar().querySelector(".gantt-resize-start"), 6); await tick();
      equal(s.project.tasks[0].started_at, shiftDay(localDay(), 1));
      equal(s.opens, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: dragging immediately identifies task and operation in a bounded floating preview", () => {
    const s = setup();
    try {
      const bar = s.group("g-m1").querySelector('[data-task-id="g-a"] .gantt-bar');
      const hoverTitle = bar.title;
      bar.setPointerCapture = () => {}; bar.hasPointerCapture = () => false;
      bar.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 7, button: 0, clientX: innerWidth - 10, clientY: 300, bubbles: true, cancelable: true }));
      let preview = s.host.querySelector(".gantt-gesture-preview");
      assert(preview.textContent.includes("Shared parent") && preview.textContent.includes("Move dates"), "Title is visible before the first movement");
      assert(!bar.hasAttribute("title"), "Native hover text cannot show stale dates during dragging");
      bar.dispatchEvent(new PointerEvent("pointermove", { pointerId: 7, clientX: innerWidth + 100, clientY: 300, bubbles: true }));
      preview = s.host.querySelector(".gantt-gesture-preview");
      assert(preview.getBoundingClientRect().right <= innerWidth, "Preview stays inside viewport on far-right drags");
      equal(s.host.querySelectorAll('[data-task-id="g-a"].gantt-active-row').length, 2);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      assert(!s.host.querySelector(".gantt-gesture-preview, .gantt-active-row"), "Cancel clears preview and shared highlights"); equal(s.writes, []);
      equal(bar.title, hoverTitle);
    } finally { s.cleanup(); }
  });
  test("Gantt: date drag undo restores both shared dates and refuses a stale undo", async () => {
    const s = setup();
    try {
      const before = structuredClone(s.project.tasks[0]);
      pointer(s.group("g-m1").querySelector(".gantt-bar"), 32); await tick();
      click(s.host, "Undo dates"); await tick();
      equal(s.project.tasks[0].started_at, before.started_at); equal(s.project.tasks[0].deadline, before.deadline);
      pointer(s.group("g-m1").querySelector(".gantt-bar"), 16); await tick();
      s.project.tasks[0].deadline = shiftDay(before.deadline, 5);
      const count = s.writes.length; click(s.host, "Undo dates"); await tick(); equal(s.writes.length, count);
      assert(s.host.textContent.includes("Cannot undo"), "Do not overwrite newer task edits");
    } finally { s.cleanup(); }
  });
  test("Gantt: finish-to-start connection persists links, draws one shared edge, and hides filtered endpoints", async () => {
    const s = setup();
    try {
      s.project.tasks[2].started_at = shiftDay(localDay(), 6); s.project.tasks[2].deadline = shiftDay(localDay(), 15);
      s.ui.render({ project: s.project, filters: {} });
      s.host.querySelector('[aria-label="Dependency finish: Shared parent"]').click();
      assert(s.host.classList.contains("is-dependency-linking"), "Finish dot starts forward connection mode without a picker");
      assert(!opened(), "No dependency configuration dialog");
      s.host.querySelector('[aria-label="Dependency start: Independent task"]').click(); await tick();
      equal(s.project.tasks[2].predecessor_ids, ["g-a"]);
      equal(s.host.querySelectorAll(".gantt-dependency-line").length, 1);
      assert(s.host.querySelector('[data-task-id="g-c"] .gantt-bar-text').textContent.includes("Independent task"), "Wide bars display task names");
      s.host.querySelector('[aria-label="Show dependency lines"]').click(); equal(s.host.querySelectorAll(".gantt-dependency-line").length, 0);
      s.host.querySelector('[aria-label="Show dependency lines"]').click(); equal(s.host.querySelectorAll(".gantt-dependency-line").length, 1);
      s.ui.render({ project: s.project, filters: { query: "Independent task" } }); equal(s.host.querySelectorAll(".gantt-dependency-line").length, 0);
      equal(s.project.tasks[2].predecessor_ids, ["g-a"]);
      s.ui.render({ project: s.project, filters: {} });
      s.host.querySelector('.gantt-dependency-hit').dispatchEvent(new MouseEvent("click"));
      assert(opened().textContent.includes("Shared parent"), "Saved links remain editable through their arrow");
      opened().querySelector('[aria-label="Remove dependency: Shared parent"]').click(); await tick();
      equal(s.project.tasks[2].predecessor_ids, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: short bars retain a truncated title and a fixed progress label; linking cancels safely", async () => {
    const s = setup();
    try {
      s.project.tasks[2].title = "A very long title that must never hide completion";
      s.ui.render({ project: s.project, filters: {} });
      const bar = s.host.querySelector('[data-task-id="g-c"] .gantt-bar');
      assert(bar.querySelector(".gantt-bar-title").textContent.includes("A very long"), "Short bars do not discard title");
      equal(bar.querySelector(".gantt-bar-progress").textContent, "· 100%");
      const percent = bar.querySelector(".gantt-bar-progress"), text = bar.querySelector(".gantt-bar-title");
      assert(percent.getBoundingClientRect().width > 25 && text.clientWidth > 0, "Percentage and part of title both have space");
      equal(getComputedStyle(bar.querySelector(".gantt-resize-end")).backgroundColor, "rgba(0, 0, 0, 0)");
      bar.querySelector(".gantt-dependency-tail").click();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      assert(!s.host.classList.contains("is-dependency-linking"), "Escape cancels without dates or links");
      equal(s.writes, []); equal(s.opens, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: failed connection leaves no phantom link, retry works and self-links do not save", async () => {
    const s = setup();
    try {
      const before = structuredClone(s.project.tasks); s.fail(true);
      s.host.querySelector('[aria-label="Dependency finish: Shared parent"]').click();
      s.host.querySelector('[aria-label="Dependency start: Independent task"]').click(); await tick();
      equal(s.project.tasks, before);
      assert(s.host.textContent.includes("Dependency not saved") && !s.host.querySelector(".gantt-link-preview"), "Failure is explicit and no line is persisted");
      s.fail(false);
      s.host.querySelector('[aria-label="Dependency finish: Shared parent"]').click();
      s.host.querySelector('[aria-label="Dependency start: Shared parent"]').click(); await tick();
      equal(s.writes, []);
      s.host.querySelector('[aria-label="Dependency start: Independent task"]').click(); await tick();
      equal(s.project.tasks[2].predecessor_ids, ["g-a"]);
      s.host.querySelector('[aria-label="Dependency finish: Shared parent"]').click();
      s.host.querySelector('[aria-label="Dependency start: Independent task"]').click(); await tick();
      equal(s.writes.length, 1);
      assert(s.host.textContent.includes('Dependency already saved: “Independent task” depends on “Shared parent”'), "Repeated connections name the saved relationship, not a failure");
    } finally { s.cleanup(); }
  });
  test("Gantt: task selection preserves other associations and independent parent/child membership", async () => {
    const s = setup();
    try {
      click(settings(s, "g-m2"), "Select tasks"); inline().querySelector('[data-task-id="g-b"]').click();
      inline().querySelector("form").requestSubmit(); await tick();
      equal(s.project.milestones[1].task_ids, ["g-a", "g-b"]); equal(s.project.milestones[0].task_ids, ["g-a", "g-b"]);
      click(settings(s, "g-m2"), "Select tasks"); inline().querySelector('[data-task-id="g-a"]').click();
      inline().querySelector("form").requestSubmit(); await tick();
      equal(s.project.milestones[1].task_ids, ["g-b"]); equal(s.project.tasks[1].parent_id, "g-a");
    } finally { s.cleanup(); }
  });
  test("Gantt: forward dot drag saves only a dependency and Esc/cancel/invalid drops save nothing", async () => {
    const s = setup();
    try {
      s.host.scrollIntoView({ block: "start" });
      const before = structuredClone(s.project.tasks);
      const source = () => s.host.querySelector('[aria-label="Dependency finish: Shared parent"]');
      const target = () => s.host.querySelector('[aria-label="Dependency start: Independent task"]');
      const down = () => {
        const port = source(), r = port.getBoundingClientRect(); port.setPointerCapture = () => {};
        port.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 9, button: 0, clientX: r.x + 7, clientY: r.y + 7, bubbles: true, cancelable: true }));
        return port;
      };
      let port = down(); assert(target().classList.contains("is-link-target"), "Valid successors glow");
      assert(s.host.querySelector('[aria-label="Dependency start: Shared parent"]').classList.contains("is-link-invalid"), "Self target is invalid");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); equal(s.writes, []);
      port = down(); document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 9 })); equal(s.writes, []);
      port = down();
      port.dispatchEvent(new PointerEvent("pointermove", { pointerId: 9, clientX: 1, clientY: 1, bubbles: true }));
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 9, clientX: 1, clientY: 1 })); await tick();
      equal(s.writes, []); assert(!s.host.classList.contains("is-dependency-linking"), "Background drop cancels");
      port = down();
      const r = target().getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      port.dispatchEvent(new PointerEvent("pointermove", { pointerId: 9, clientX: x, clientY: y, bubbles: true }));
      assert(s.host.querySelector(".gantt-link-preview"), "Arrow preview follows the drag");
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 9, clientX: x, clientY: y, bubbles: true })); await tick();
      equal(s.project.tasks[2].predecessor_ids, ["g-a"]); equal(s.writes.length, 1);
      equal(s.project.tasks.map((task) => [task.started_at, task.deadline, task.parent_id, task.progress]), before.map((task) => [task.started_at, task.deadline, task.parent_id, task.progress]));
      assert(!s.host.classList.contains("is-dependency-linking"), "Capture release ends linking without opening task details"); equal(s.opens, []);
    } finally { s.cleanup(); }
  });
  test("Gantt: searchable multi-predecessor picker preserves hidden choices and retries atomically", async () => {
    const s = setup();
    try {
      s.project.tasks[2].predecessor_ids = ["g-a"];
      s.ui.render({ project: s.project, filters: {} });
      s.host.querySelector('.gantt-dependency-hit').dispatchEvent(new MouseEvent("click"));
      const dialog = opened(), search = dialog.querySelector('[aria-label="Search predecessor tasks"]');
      search.value = "Undated child"; search.dispatchEvent(new Event("input", { bubbles: true }));
      assert(!dialog.querySelector('[aria-label="Select predecessor: Shared parent"]'), "Search hides, not discards, selected predecessors");
      dialog.querySelector('[aria-label="Select predecessor: Undated child"]').click();
      s.fail(true); dialog.querySelector("form").requestSubmit(); await tick();
      assert(opened() === dialog && dialog.textContent.includes("Simulated save failure"), "Failure preserves the selection draft"); equal(s.writes, []);
      s.fail(false); dialog.querySelector("form").requestSubmit(); await tick();
      equal(s.project.tasks[2].predecessor_ids, ["g-a", "g-b"]); equal(s.writes.length, 1);
      equal(s.writes[0].body.expected_predecessor_ids, ["g-a"]);
    } finally { s.cleanup(); }
  });
  test("Gantt: fan-in arrows are separated, edge-specific conflicts remain dashed and hover highlights both tasks", () => {
    const s = setup();
    try {
      s.project.tasks[1].started_at = localDay(); s.project.tasks[1].deadline = shiftDay(localDay(), 3);
      s.project.tasks.push({ id: "g-d", title: "Earlier predecessor", status: "defining", started_at: localDay(), deadline: localDay() });
      Object.assign(s.project.tasks[2], { started_at: shiftDay(localDay(), 2), deadline: shiftDay(localDay(), 5), predecessor_ids: ["g-a", "g-d"] });
      s.ui.render({ project: s.project, filters: {} });
      const lines = [...s.host.querySelectorAll(".gantt-dependency-line")]; equal(lines.length, 2);
      assert(lines.every((line) => line.getAttribute("d").includes(" Q ")), "Rounded orthogonal paths");
      assert(lines[0].getAttribute("d") !== lines[1].getAttribute("d"), "Multiple predecessors do not fully overlap");
      equal(lines.filter((line) => line.classList.contains("is-risk")).length, 1);
      equal(s.host.querySelectorAll(".gantt-dependency-arrow").length, 2);
      equal(getComputedStyle(s.host.querySelector(".gantt-dependency-arrow.is-risk")).strokeDasharray, "none");
      const hit = s.host.querySelector('[aria-label="Independent task depends on Shared parent · Date conflict"]');
      hit.dispatchEvent(new PointerEvent("pointerenter", { clientX: 500, clientY: 200 }));
      equal(s.host.querySelectorAll(".gantt-dependency-line.is-highlighted").length, 1);
      assert(s.host.querySelector('[data-task-id="g-c"]').classList.contains("gantt-linked-task"), "Waiting task is highlighted");
      assert(s.host.querySelector(".gantt-link-tooltip").textContent.includes("depends on Shared parent"));
      hit.dispatchEvent(new PointerEvent("pointerleave")); equal(s.host.querySelectorAll(".gantt-dependency-line.is-highlighted").length, 0);
      hit.dispatchEvent(new FocusEvent("focus")); assert(s.host.querySelector(".gantt-link-tooltip"), "Keyboard focus also explains flow");
    } finally { s.cleanup(); }
  });
  test("Gantt: failed shared date drag retains retry proposal and updates the existing task dates", async () => {
    const s = setup();
    try {
      const before = structuredClone(s.project.tasks[0]); s.fail(true);
      pointer(s.group("g-m1").querySelector(".gantt-bar"), 32); await tick();
      assert(opened().textContent.includes("Simulated save failure") && opened().textContent.includes("Start date"), "Failed edit retains proposed dates");
      equal(s.project.tasks[0], before); s.fail(false); opened().querySelector("form").requestSubmit(); await tick();
      equal(s.project.tasks[0].started_at, shiftDay(before.started_at, 2)); equal(s.project.tasks[0].deadline, shiftDay(before.deadline, 2));
      for (const bar of s.host.querySelectorAll('[data-task-id="g-a"] .gantt-bar')) assert(bar.getAttribute("aria-label").includes(s.project.tasks[0].deadline), "All references update");
      assert(!("planned_start" in s.project.tasks[0]) && !("planned_end" in s.project.tasks[0]), "No second task dates");
      equal(s.project.plate.entries[0].bandwidth, 1); equal(s.project.tasks[0].status, before.status);
    } finally { s.cleanup(); }
  });
  test("Gantt: whole-card pool has familiar columns and drop placement associates without editing dates", async () => {
    const s = setup();
    try {
      click(s.host, "Task pool"); equal(s.host.querySelectorAll(".task-pool-board .column").length, 5);
      const child = s.host.querySelector('.task-pool-board .card[data-task-id="g-b"]'); assert(child.draggable, "Whole card is draggable");
      const before = structuredClone(s.project.tasks);
      drop(child, s.group("g-m2").querySelector(".gantt-lane"), 1700); await tick();
      equal(s.project.milestones[1].task_ids, ["g-a", "g-b"]); equal(s.project.milestones[0].task_ids, ["g-a", "g-b"]); equal(s.project.tasks, before);
      equal(s.group("g-m2").querySelector('[data-task-id="g-b"] .gantt-bar').style.left, "112px");
      const count = s.writes.length;
      drop(s.host.querySelector('.task-pool-board .card[data-task-id="g-b"]'), s.group("g-m2")); await tick(); equal(s.writes.length, count);
      assert(s.host.textContent.includes("Already associated"), "Duplicate association is a visible no-op");
    } finally { s.cleanup(); }
  });
  test("Gantt: ambiguous drop chooses a milestone and failed association retains its proposal", async () => {
    const s = setup();
    try {
      drop(s.group("g-m1").querySelector('[data-task-id="g-b"] .gantt-label'), s.host.querySelector(".gantt-scroll"));
      assert(opened().textContent.includes("Choose the milestone"), "No guessing on a common-area drop"); equal(s.writes, []);
      opened().querySelector('[name="milestone_id"][value="g-m2"]').click(); s.fail(true); opened().querySelector("form").requestSubmit(); await tick();
      assert(opened().textContent.includes("Simulated save failure"), "Selection survives failed save");
      s.fail(false); opened().querySelector("form").requestSubmit(); await tick(); equal(s.project.milestones[1].task_ids, ["g-a", "g-b"]);
      s.project.milestones[1].task_ids = ["g-a"]; s.ui.render({ project: s.project, filters: {} }); s.fail(true);
      drop(s.group("g-m1").querySelector('[data-task-id="g-b"] .gantt-label'), s.group("g-m2")); await tick();
      assert(opened().textContent.includes("proposed associations have not been saved"), "Direct drop also keeps a retry proposal");
      s.fail(false); opened().querySelector("form").requestSubmit(); await tick(); equal(s.project.milestones[1].task_ids, ["g-a", "g-b"]);
      assert(!s.host.querySelector(".planning-drop"), "Drop highlight clears");
    } finally { s.cleanup(); }
  });
  test("Gantt: pointer cancel, resize and target change respect task versus milestone dates", async () => {
    const s = setup();
    try {
      const before = structuredClone(s.project.tasks[0]);
      pointer(s.group("g-m1").querySelector(".gantt-bar"), 32, true); equal(s.writes, []); assert(!opened(), "Escape writes nothing");
      pointer(s.group("g-m1").querySelector(".gantt-resize-end"), 32); await tick();
      equal(s.project.tasks[0].deadline, shiftDay(before.deadline, 2)); equal(s.project.tasks[0].started_at, before.started_at);
      const target = s.project.milestones[0].target_date;
      pointer(s.group("g-m1").querySelector(".gantt-diamond"), 16); equal(opened().querySelector('[name="target_date"]').value, shiftDay(target, 1));
      opened().querySelector("form").requestSubmit(); await tick(); equal(s.project.milestones[0].target_date, shiftDay(target, 1));
      equal(s.project.tasks[0].started_at, before.started_at); equal(s.project.tasks[0].status, before.status);
      assert(!s.group("g-m1").querySelector('[aria-label="Move Undated child up in milestone"]'), "Automatic family order replaces manual arrows");
    } finally { s.cleanup(); }
  });
  test("Gantt: completion hides by default; manager shows it without reopening and preserves history", async () => {
    const s = setup();
    try {
      click(settings(s, "g-m1"), "Complete"); const f = inline().querySelector("form"); f.elements.achievement_note.value = "Verified report"; f.requestSubmit(); await tick();
      assert(!s.group("g-m1"), "Completed milestone is hidden"); equal(s.project.tasks[0].progress, 40);
      s.host.querySelector('[aria-label="Manage milestones"]').click(); const manager = opened();
      const filter = manager.querySelector('[aria-label="Milestone status"]'); filter.value = "achieved"; filter.dispatchEvent(new Event("change"));
      equal(manager.querySelectorAll(".milestone-manager-row").length, 1);
      manager.querySelector('input[data-milestone-id="g-m1"]').click(); await tick(); equal(s.project.milestones[0].status, "achieved"); assert(s.group("g-m1"), "Manual display does not change completion");
      click(manager, "Close"); await tick(); click(settings(s, "g-m1"), "Mark incomplete"); inline().querySelector("form").requestSubmit(); await tick();
      equal(s.project.milestones[0].status, "open"); equal(s.project.milestones[0].achievement_note, "Verified report");
    } finally { s.cleanup(); }
  });
  test("Gantt: milestone manager search, visibility and only-show do not remove associations", async () => {
    const s = setup();
    try {
      s.host.querySelector('[aria-label="Manage milestones"]').click(); const manager = opened();
      const search = manager.querySelector('[aria-label="Find milestones"]'); search.value = "Demo"; search.dispatchEvent(new Event("input"));
      equal(manager.querySelectorAll(".milestone-manager-row").length, 1);
      click(manager, "Only show"); await tick(); assert(!s.group("g-m1") && s.group("g-m2"), "Only chosen milestone is shown");
      equal(s.project.milestones[0].task_ids, ["g-a", "g-b"]);
      click(manager, "Restore default display"); await tick(); assert(s.group("g-m1") && s.group("g-m2"), "Open milestones return");
    } finally { s.cleanup(); }
  });

  test("Gantt: whole milestone block toggles tasks while retaining information and settings", () => {
    const s = setup();
    try {
      s.group("g-m1").querySelector(".gantt-group-toggle strong").click();
      assert(!s.group("g-m1").querySelector(".gantt-task-row"), "Block click collapses tasks");
      assert(s.group("g-m1").textContent.includes("Target:") && s.group("g-m1").textContent.includes("Criteria:"), "Basic information stays visible");
      equal(s.group("g-m1").querySelector(".gantt-group-toggle").getAttribute("aria-expanded"), "false");
      settings(s, "g-m1"); assert(!s.group("g-m1").querySelector(".gantt-task-row"), "Settings do not toggle expansion");
      s.group("g-m1").querySelector(".gantt-group-toggle").click();
      assert(s.group("g-m1").querySelector('[data-task-id="g-b"]').classList.contains("gantt-child-row"), "Subtasks are nested under their parent");
      assert(!s.group("g-m1").querySelector('[aria-label="Remove Shared parent from milestone"]'), "No abrupt remove button");
      assert(s.host.querySelector('.gantt-axis [aria-label="Add milestone"]') && s.host.querySelector('.gantt-axis [aria-label="Manage milestones"]'), "Heading has two independent actions");
    } finally { s.cleanup(); }
  });

  test("Gantt: dropping a reference into independent schedule removes only its source membership", async () => {
    const s = setup();
    try {
      const before = structuredClone(s.project.tasks);
      drop(s.group("g-m1").querySelector('[data-task-id="g-a"] .gantt-label'), s.host.querySelector('[aria-label="Independent schedule"]')); await tick();
      equal(s.project.milestones[0].task_ids, ["g-b"]); equal(s.project.milestones[1].task_ids, ["g-a"]);
      equal(s.project.tasks, before); assert(!opened(), "Drop needs no confirmation modal");
      s.project.milestones[1].task_ids = []; s.ui.render({ project: s.project, filters: {} });
      assert(s.host.querySelector('[aria-label="Independent schedule"] [data-task-id="g-a"]'), "Task becomes independent after its last reference is removed");
    } finally { s.cleanup(); }
  });

  test("Gantt: more actions, history and delete reuse one modal without inline panels", async () => {
    const s = setup();
    try {
      click(s.group("g-m1"), "More actions"); const dialog = opened();
      click(dialog, "History"); assert(opened() === dialog && dialog.querySelector("table"), "History reuses the modal");
      click(dialog, "Close"); await tick(); click(dialog, "Delete milestone");
      assert(dialog.textContent.includes("other associations are kept"), "Delete explains consequences");
      click(dialog, "Back"); assert(dialog.textContent.includes("Milestone actions"), "Back returns without another dialog");
      click(dialog, "Delete milestone");
      equal(document.querySelectorAll("dialog.planning-dialog[open]").length, 1);
      assert(!s.host.querySelector(".planning-inline-form, .gantt-settings-row"), "No attached panels");
      inline().querySelector("form").requestSubmit(); await tick();
      assert(!s.project.milestones.some((m) => m.id === "g-m1"), "Confirmed deletion saves");
      equal(s.project.tasks.length, 3);
    } finally { s.cleanup(); }
  });
  test("Gantt: manager creates and edits milestones inside its single layer", async () => {
    const s = setup();
    try {
      s.host.querySelector('[aria-label="Manage milestones"]').click(); const manager = opened();
      click(manager, "＋ Milestone"); let f = inline().querySelector("form"); f.elements.title.value = "Manager-created outcome"; f.requestSubmit(); await tick();
      equal(document.querySelectorAll("dialog.planning-dialog[open]").length, 1);
      assert(manager.textContent.includes("Manager-created outcome"), "Manager refreshes after creation");
      const row = manager.querySelector('[data-milestone-id="g-m1"]').closest(".milestone-manager-row"); click(row, "Settings"); click(manager, "Edit");
      f = inline().querySelector("form"); f.elements.title.value = "Edited outcome"; f.requestSubmit(); await tick();
      assert(manager.textContent.includes("Edited outcome"), "Actions refresh after editing");
      click(manager, "Close"); await tick(); assert(manager.textContent.includes("Manage milestones"), "Return to the manager in the same dialog");
      equal(document.querySelectorAll("dialog.planning-dialog[open]").length, 1);
    } finally { s.cleanup(); }
  });

  test("Gantt: modal failures preserve drafts and Escape returns to actions without stacking", async () => {
    const s = setup();
    try {
      click(s.group("g-m1"), "More actions"); const dialog = opened();
      click(dialog, "Edit"); const form = dialog.querySelector("form");
      form.elements.title.value = "Draft outcome";
      form.elements.title.dispatchEvent(new Event("input", { bubbles: true }));
      s.fail(true); form.requestSubmit(); await tick();
      assert(dialog.textContent.includes("Simulated save failure"), "Failure is shown in the same modal");
      equal(dialog.querySelector('[name="title"]').value, "Draft outcome");
      equal(s.project.milestones[0].title, "Release ready");
      s.fail(false); form.requestSubmit(); await tick();
      assert(opened() === dialog && dialog.textContent.includes("Draft outcome"), "Save returns to refreshed actions");
      click(dialog, "History");
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      assert(dialog.textContent.includes("Milestone actions"), "Escape returns to actions");
      equal(document.querySelectorAll("dialog.planning-dialog[open]").length, 1);
      click(dialog, "Hide from timeline"); await tick();
      assert(!s.group("g-m1") && !opened(), "Hide closes the modal and preserves the milestone");
      equal(s.project.milestones[0].task_ids, ["g-a", "g-b"]);
    } finally { s.cleanup(); }
  });

  test("Real UI: connections persist dependencies, dates and history together across reload", async () => {
    const keys = ["proj_kanban_project", "proj_kanban_view"], previous = keys.map((key) => localStorage.getItem(key));
    let projectId, frame;
    const request = async (path, method = "GET", body = null) => {
      const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      assert(response.ok, `${method} ${path}: ${response.status}`); return response.json();
    };
    const wait = async (predicate) => { const until = Date.now() + 8000; while (!predicate()) { if (Date.now() > until) throw new Error("Dependency UI condition timed out"); await new Promise((resolve) => setTimeout(resolve, 30)); } };
    try {
      let state = await request("/api/projects", "POST", { name: "Dependency persistence checks" }); projectId = state.projects.at(-1).id;
      for (const [title, deadline] of [["Predecessor", shiftDay(localDay(), 4)], ["Dependent long title with fixed completion", shiftDay(localDay(), 1)]]) {
        state = await request("/api/tasks", "POST", { project_id: projectId, title, status: "defining", started_at: localDay(), deadline, progress: 37 });
      }
      const [predecessor, dependent] = state.projects.find((p) => p.id === projectId).tasks;
      localStorage.setItem(keys[0], projectId); localStorage.setItem(keys[1], "gantt");
      frame = el("iframe", { src: "/", style: "width:1100px;height:850px" }); document.body.append(frame);
      await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      let doc = frame.contentDocument;
      await wait(() => doc.querySelector('[aria-label="Dependency finish: Predecessor"]'));
      doc.querySelector('[aria-label="Dependency finish: Predecessor"]').click();
      doc.querySelector('[aria-label="Dependency start: Dependent long title with fixed completion"]').click();
      await wait(() => doc.querySelector(".gantt-save-feedback").textContent.includes("Dependency saved"));
      state = await request("/api/state"); const saved = state.projects.find((p) => p.id === projectId).tasks.find((t) => t.id === dependent.id);
      equal(saved.predecessor_ids, [predecessor.id]);
      equal(saved.started_at, shiftDay(localDay(), 5)); equal(saved.deadline, shiftDay(localDay(), 6));
      equal(saved.progress, 37); equal(saved.status, "defining");
      assert(!saved.action_log.some((row) => ["predecessor_ids", "Dependency scheduling"].includes(row.field_name)), "Dependencies persist without operation log noise");
      assert(saved.action_log.some((row) => row.field_name === "deadline"), "Ordinary date history is retained");
      frame.contentWindow.location.reload(); await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true })); doc = frame.contentDocument;
      await wait(() => doc.querySelector('.gantt-dependency-hit'));
      doc.querySelector('.gantt-dependency-hit').dispatchEvent(new MouseEvent("click"));
      const dialog = doc.querySelector("dialog.planning-dialog[open]");
      assert(!dialog.textContent.includes("Dependency / scheduling history"), "Dependency configuration has no operation history panel");
      assert(dialog.textContent.includes("Predecessor") && dialog.querySelector('[aria-label="Remove dependency: Predecessor"]'), "Reloaded records show the current link");
      dialog.querySelector('[aria-label="Remove dependency: Predecessor"]').click();
      await wait(() => dialog.textContent.includes("No saved dependencies"));
      state = await request("/api/state"); const removed = state.projects.find((p) => p.id === projectId).tasks.find((t) => t.id === dependent.id);
      equal(removed.predecessor_ids, []); equal(removed.started_at, saved.started_at); equal(removed.deadline, saved.deadline);
    } finally {
      frame?.remove(); if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
      keys.forEach((key, index) => { if (previous[index] == null) localStorage.removeItem(key); else localStorage.setItem(key, previous[index]); });
    }
  });

  test("Real UI: whole-card drags reach the correct milestone, share task dates and coexist with Board/Today", async () => {
    const keys = ["proj_kanban_project", "proj_kanban_view", "proj_kanban_gantt_scale"], previous = keys.map((key) => localStorage.getItem(key));
    let projectId, frame;
    const request = async (path, method = "GET", body = null) => {
      const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      assert(response.ok, `${method} ${path}: ${response.status}`); return response.json();
    };
    const wait = async (predicate) => { const until = Date.now() + 8000; while (!predicate()) { if (Date.now() > until) throw new Error("Gantt UI condition timed out"); await new Promise((resolve) => setTimeout(resolve, 30)); } };
    try {
      let state = await request("/api/projects", "POST", { name: "Gantt revision-2 checks" }); projectId = state.projects.at(-1).id;
      const originalDates = { started_at: shiftDay(localDay(), -2), deadline: shiftDay(localDay(), 3) };
      state = await request("/api/tasks", "POST", { project_id: projectId, title: "One shared task", status: "in_progress", ...originalDates });
      const taskId = state.projects.find((p) => p.id === projectId).tasks.at(-1).id;
      state = await request("/api/tasks", "POST", { project_id: projectId, title: "Undated idea", status: "backlog" });
      const undatedId = state.projects.find((p) => p.id === projectId).tasks.at(-1).id;
      localStorage.setItem(keys[0], projectId); localStorage.setItem(keys[1], "board"); localStorage.setItem(keys[2], "week");
      frame = el("iframe", { src: "/", style: "width:1100px;height:850px" }); document.body.append(frame);
      await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true })); const doc = frame.contentDocument;
      await wait(() => doc.querySelector(`.card[data-task-id="${taskId}"]`)); doc.getElementById("view-gantt").click(); const gantt = doc.getElementById("gantt-workspace");
      assert(doc.getElementById("board-workspace").hidden && !doc.getElementById("today-panel").hidden, "Task board and Today keep their own roles");
      for (const title of ["Release ready", "Demo ready"]) {
        gantt.querySelector('[aria-label="Add milestone"]').click(); const f = doc.querySelector("dialog.planning-dialog[open] form"); f.elements.title.value = title; f.elements.target_date.value = shiftDay(localDay(), 7); f.elements.criteria.value = "Verified"; f.requestSubmit();
        await wait(() => !doc.querySelector("dialog.planning-dialog[open]"));
      }
      const groups = () => [...gantt.querySelectorAll(".gantt-group[data-milestone-id]")];
      click(gantt, "Task pool"); equal(gantt.querySelectorAll(".task-pool-board .column").length, 5);
      for (let index = 0; index < 2; index++) {
        const source = gantt.querySelector(`.task-pool-board .card[data-task-id="${taskId}"]`); assert(source?.draggable, "Whole existing card is a drag source");
        drop(source, groups()[index].querySelector(".gantt-lane"), index ? 1600 : 50);
        await wait(() => groups()[index].querySelector(`[data-task-id="${taskId}"] .gantt-bar`));
      }
      drop(gantt.querySelector(`.task-pool-board .card[data-task-id="${undatedId}"]`), groups()[1]);
      await wait(() => groups()[1].querySelector(`[data-task-id="${undatedId}"] .date-placeholder`));
      state = await request("/api/state"); let saved = state.projects.find((p) => p.id === projectId);
      equal(saved.tasks[0].started_at, originalDates.started_at); equal(saved.tasks[0].deadline, originalDates.deadline);
      equal(saved.tasks[1].started_at, null); equal(saved.tasks[1].deadline, null);
      equal(saved.milestones.map((m) => m.task_ids), [[taskId], [taskId, undatedId]]);
      assert(!saved.tasks.some((t) => "planned_start" in t || "planned_end" in t), "No second task date fields");
      groups()[0].querySelector(`[data-task-id="${taskId}"] .gantt-task-title`).click(); await wait(() => doc.getElementById("task-detail").open);
      const form = doc.getElementById("detail-form"); equal(form.elements.started_at.value, originalDates.started_at); equal(form.elements.deadline.value, originalDates.deadline);
      const nextDue = shiftDay(localDay(), 5); form.elements.deadline.value = nextDue; form.elements.deadline.dispatchEvent(new Event("change", { bubbles: true })); doc.getElementById("detail-done").click();
      await wait(() => !doc.getElementById("task-detail").open);
      for (const bar of gantt.querySelectorAll(`[data-task-id="${taskId}"] .gantt-bar`)) assert(bar.getAttribute("aria-label").includes(nextDue), "Both milestones use the task's updated Due date");
      doc.getElementById("view-board").click(); assert(!doc.getElementById("board-workspace").hidden, "Primary board remains available");
      doc.getElementById("view-gantt").click(); frame.style.width = "390px"; await new Promise((resolve) => setTimeout(resolve, 80));
      assert(doc.documentElement.scrollWidth <= frame.contentWindow.innerWidth + 1, "Mobile scrolling stays local");
      assert(gantt.querySelector(".gantt-scroll").scrollWidth > gantt.querySelector(".gantt-scroll").clientWidth, "Timeline retains scrollable dates");
    } finally {
      frame?.remove(); if (projectId) await request(`/api/projects/${projectId}`, "DELETE");
      keys.forEach((key, index) => { if (previous[index] == null) localStorage.removeItem(key); else localStorage.setItem(key, previous[index]); });
    }
  });
}
