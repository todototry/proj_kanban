function detailMessage(detail) {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail) && typeof detail.message === "string") return detail.message;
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
    if (!response.ok) {
      const error = new Error(detailMessage(payload?.detail));
      error.status = response.status;
      error.code = payload?.detail && typeof payload.detail === "object" && !Array.isArray(payload.detail) ? payload.detail.code : "";
      error.detail = payload?.detail;
      throw error;
    }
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
      const identity = frozen.mutationId || globalThis.crypto.randomUUID();
      delete frozen.mutationId;
      frozen.headers = { ...frozen.headers, "X-Mutation-ID": identity };
      const job = chain.then(async () => publish(await request(path, frozen)));
      chain = job.catch(() => undefined);
      return job;
    },
    command(path, options = {}) {
      // Migration/import return operation metadata, not complete state snapshots.
      const frozen = structuredClone(options);
      const job = chain.then(async () => {
        const result = await request(path, frozen);
        publish(await request("/api/state"));
        return result;
      });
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
    async artifacts(taskId) {
      await chain;
      const result = await request(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`);
      return Array.isArray(result?.artifacts) ? result.artifacts : [];
    },
    async history(filters = {}) {
      // History reads never publish a state snapshot or bypass the mutation queue.
      await chain;
      const events = [];
      let before = null, storeId = null;
      do {
        const params = new URLSearchParams({ ...filters, limit: "500", ...(before == null ? {} : { before: String(before) }) });
        const page = await request(`/api/history?${params}`);
        if (storeId && page.store_id !== storeId) throw new Error("The history store changed while reading. Reopen history.");
        storeId = page.store_id;
        events.push(...page.events);
        if (page.next_before != null && before != null && page.next_before >= before) throw new Error("History pagination did not advance.");
        before = page.next_before;
      } while (before != null);
      return events;
    },
  };
}
