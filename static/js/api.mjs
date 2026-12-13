function detailMessage(detail) {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((item) => item.msg || "Invalid value").join("; ");
  return "That change could not be saved. Please try again.";
}

export async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  let body = options.body;
  if (body != null && typeof body !== "string") {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(path, { ...options, headers, body, signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(detailMessage(payload?.detail));
    if (payload == null) throw new Error("The server returned an unexpected response. Please reload the board.");
    return payload;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Saving took too long. Your draft is still here; please retry.");
    if (error instanceof TypeError) throw new Error("The local server is unavailable. Start it with ./start.sh, then retry.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** All writes share one queue because each response contains a complete state snapshot. */
export function createStore(request = api) {
  let state = { projects: [], settings: {} };
  let workflow = null;
  let chain = Promise.resolve();
  const listeners = new Set();
  const publish = (next) => {
    state = next;
    for (const listener of listeners) listener(next);
    return next;
  };
  return {
    get state() { return state; },
    get workflow() { return workflow; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async load() {
      const [next, rules] = await Promise.all([request("/api/state"), request("/api/workflow")]);
      workflow = rules;
      return publish(next);
    },
    mutate(path, options = {}) {
      // Snapshot now, not when the preceding request finally finishes.
      const frozen = structuredClone(options);
      const job = chain.then(async () => publish(await request(path, frozen)));
      chain = job.catch(() => undefined);
      return job;
    },
    task(id) {
      for (const project of state.projects) {
        const task = (project.tasks || []).find((item) => item.id === id);
        if (task) return task;
      }
      return null;
    },
    project(id) { return state.projects.find((project) => project.id === id) || null; },
  };
}
