import test from "node:test";
import assert from "node:assert/strict";
import { focusHeight, createTodayResize } from "../static/js/today-resize.mjs";

test("temporary Today height grows upward and stays inside workspace bounds", () => {
  assert.equal(focusHeight(240 + 300 - 200, 120, 600), 340);
  assert.equal(focusHeight(40, 120, 600), 120);
  assert.equal(focusHeight(900, 120, 600), 600);
  assert.equal(focusHeight(240.6, 120, 600), 241);
});

test("short viewports retain the minimum usable tray height", () => {
  assert.equal(focusHeight(400, 160, 160), 160);
});

function fixture() {
  const classes = () => {
    const values = new Set();
    return { add: (name) => values.add(name), remove: (name) => values.delete(name), contains: (name) => values.has(name) };
  };
  const win = new EventTarget(), body = { classList: classes() }, styles = new Map(), attributes = new Map();
  const panel = {
    ownerDocument: { defaultView: win, body }, classList: classes(),
    style: { setProperty: (key, value) => styles.set(key, value), removeProperty: (key) => styles.delete(key) },
    querySelector: () => ({ getBoundingClientRect: () => ({ height: 56 }) }),
    getBoundingClientRect: () => ({ height: parseFloat(styles.get("--focus-height")) || 240, bottom: 800 }),
  };
  const handle = new EventTarget();
  let capture = null, expanded = 0;
  Object.assign(handle, {
    setAttribute: (key, value) => attributes.set(key, value), removeAttribute: (key) => attributes.delete(key), focus() {},
    setPointerCapture: (id) => { capture = id; }, hasPointerCapture: (id) => capture === id,
    releasePointerCapture: () => { capture = null; },
  });
  createTodayResize({ panel, handle, workspace: () => ({ getBoundingClientRect: () => ({ top: 100 }) }), expand: () => { expanded++; } });
  const send = (name, fields = {}) => {
    const event = new Event(name, { cancelable: true });
    Object.assign(event, { pointerId: 1, button: 0, ...fields });
    handle.dispatchEvent(event);
    return event;
  };
  return { panel, body, styles, attributes, send, expanded: () => expanded };
}

test("pointer drag expands, resizes, and cleans up on release or cancellation", () => {
  const f = fixture();
  f.send("pointerdown", { clientY: 560 });
  assert.equal(f.expanded(), 1);
  assert.ok(f.body.classList.contains("is-focus-resizing"));
  f.send("pointermove", { clientY: 460, pointerId: 2 });
  assert.equal(f.styles.size, 0);
  f.send("pointermove", { clientY: 460 });
  assert.equal(f.styles.get("--focus-height"), "340px");
  f.send("pointerup");
  assert.ok(!f.body.classList.contains("is-focus-resizing"));
  f.send("pointermove", { clientY: 200 });
  assert.equal(f.styles.get("--focus-height"), "340px");
  f.send("pointerdown", { clientY: 460 });
  f.send("pointercancel");
  assert.ok(!f.panel.classList.contains("is-resizing"));
});

test("keyboard adjustment is bounded and reset restores natural size", () => {
  const f = fixture();
  assert.ok(f.send("keydown", { key: "ArrowUp" }).defaultPrevented);
  assert.equal(f.attributes.get("aria-valuenow"), 280);
  f.send("keydown", { key: "ArrowDown" });
  assert.equal(f.styles.get("--focus-height"), "240px");
  f.send("keydown", { key: "Home" });
  assert.equal(f.styles.size, 0);
  assert.ok(!f.panel.classList.contains("is-resized"));
  f.send("keydown", { key: "ArrowUp" });
  f.send("dblclick");
  assert.equal(f.attributes.has("aria-valuenow"), false);
});
