/** Dedicated AI metadata/generation requests: never publishes a board snapshot. */

export const AI_GENERATION_TIMEOUT_MS = 70000;
export const AI_TEST_TIMEOUT_MS = 15000;
export const AI_METADATA_TIMEOUT_MS = 15000;
export const AI_ALIAS_TIMEOUT_MS = 30000;

export class AiRequestError extends Error {
  constructor(message, code = "ai_error", status = 0, detail = null) {
    super(message);
    this.name = "AiRequestError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function errorFromDetail(detail, status) {
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    return new AiRequestError(detail.message || "The AI request could not be completed.", detail.code || "ai_error", status, detail);
  }
  if (typeof detail === "string") return new AiRequestError(detail, "ai_error", status);
  if (Array.isArray(detail)) {
    return new AiRequestError(detail.map((item) => item?.msg || "Invalid value").join("; "), "invalid_request", status);
  }
  return new AiRequestError("The AI request could not be completed. Your draft is still here.", "ai_error", status);
}

export async function aiRequest(path, options = {}) {
  const {
    timeout = AI_METADATA_TIMEOUT_MS,
    signal: externalSignal,
    ...fetchOptions
  } = options;
  if (externalSignal?.aborted) throw new AiRequestError("Generation cancelled. Your draft is still here.", "cancelled");
  const headers = new Headers(fetchOptions.headers || {});
  let body = fetchOptions.body;
  if (body != null && typeof body !== "string") {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(body);
  }
  const controller = new AbortController();
  let timedOut = false, cancelled = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const onAbort = () => { cancelled = true; controller.abort(); };
  externalSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(path, { ...fetchOptions, headers, body, signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw errorFromDetail(payload?.detail, response.status);
    if (payload == null) throw new AiRequestError("The AI endpoint returned an unexpected response. Please retry.", "invalid_response", response.status);
    return payload;
  } catch (error) {
    if (error instanceof AiRequestError) throw error;
    if (error?.name === "AbortError") {
      if (cancelled) throw new AiRequestError("Generation cancelled. Your draft is still here.", "cancelled");
      if (timedOut) throw new AiRequestError("The AI request took too long. Your draft is still here; try again when the proxy is ready.", "timeout");
      throw new AiRequestError("AI request cancelled. Your draft is still here.", "cancelled");
    }
    if (error instanceof TypeError) {
      throw new AiRequestError("The local server is unavailable. Start it with ./start.sh, then retry.", "server_unavailable");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}

export function loadAiSettings() {
  return aiRequest("/api/ai/settings");
}

export function saveAiSettings(settings) {
  return aiRequest("/api/ai/settings", { method: "PUT", body: settings, timeout: AI_METADATA_TIMEOUT_MS });
}

export function testAiConnection(candidate = undefined) {
  const options = { method: "POST", timeout: AI_TEST_TIMEOUT_MS };
  if (candidate !== undefined) options.body = candidate;
  return aiRequest("/api/ai/test", options);
}

export function changeAiSettings(action) {
  return aiRequest("/api/ai/settings/action", { method: "POST", body: action, timeout: AI_METADATA_TIMEOUT_MS });
}

export function loadAiPrompts() {
  return aiRequest("/api/ai/prompts");
}

export function saveAiPrompts(config) {
  return aiRequest("/api/ai/prompts", { method: "PUT", body: config, timeout: AI_METADATA_TIMEOUT_MS });
}

export function previewAiPrompt(kind, request, { signal } = {}) {
  return aiRequest("/api/ai/prompt-preview", {
    method: "POST",
    body: { kind, request },
    signal,
    timeout: AI_METADATA_TIMEOUT_MS,
  });
}

export function improveTaskField(payload, { signal } = {}) {
  return aiRequest("/api/ai/field-improve", {
    method: "POST",
    body: payload,
    signal,
    timeout: AI_GENERATION_TIMEOUT_MS,
  });
}

export function improveWholeTask(payload, { signal } = {}) {
  return aiRequest("/api/ai/task-improve", {
    method: "POST",
    body: payload,
    signal,
    timeout: AI_GENERATION_TIMEOUT_MS,
  });
}


export function planSubtasks(payload, { signal } = {}) {
  return aiRequest("/api/ai/subtask-plan", {
    method: "POST",
    body: payload,
    signal,
    timeout: AI_GENERATION_TIMEOUT_MS,
  });
}

export function planToday(payload, { signal } = {}) {
  return aiRequest("/api/ai/today-plan", {
    method: "POST",
    body: payload,
    signal,
    timeout: AI_GENERATION_TIMEOUT_MS,
  });
}

export function generateTaskAlias(payload, { signal } = {}) {
  return aiRequest("/api/ai/task-alias", {
    method: "POST",
    body: payload,
    signal,
    timeout: AI_ALIAS_TIMEOUT_MS,
  });
}
