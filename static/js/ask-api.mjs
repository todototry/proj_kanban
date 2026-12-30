/** Dedicated API and SSE helpers for the Ask AI quick panel. */

export class AskRequestError extends Error {
  constructor(message, code = "ask_error", status = 0, detail = null) {
    super(message);
    this.name = "AskRequestError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function errorFromDetail(detail, status, fallback) {
  if (status === 404 && detail === "Not Found") {
    return new AskRequestError("The local server is running without the Ask AI endpoints. Restart it with ./start.sh, then refresh the page.", "server_outdated", 404);
  }
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    return new AskRequestError(detail.message || fallback, detail.code || "ask_error", status, detail);
  }
  if (typeof detail === "string") return new AskRequestError(detail, "ask_error", status);
  if (Array.isArray(detail)) {
    return new AskRequestError(detail.map((item) => item?.msg || "Invalid value").join("; "), "invalid_request", status);
  }
  return new AskRequestError(fallback, "ask_error", status);
}

async function apiRequest(path, options = {}) {
  const { timeout = 15000, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  let body = fetchOptions.body;
  if (body != null && typeof body !== "string" && !(body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(body);
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const externalSignal = fetchOptions.signal;
  const abortExternal = () => controller.abort();
  externalSignal?.addEventListener("abort", abortExternal, { once: true });
  try {
    const response = await fetch(path, { ...fetchOptions, headers, body, signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw errorFromDetail(payload?.detail, response.status, "The Ask AI request could not be completed.");
    }
    if (payload == null) throw new AskRequestError("The Ask AI endpoint returned an unexpected response.", "invalid_response", response.status);
    return payload;
  } catch (error) {
    if (error instanceof AskRequestError) throw error;
    if (error?.name === "AbortError") {
      if (timedOut) throw new AskRequestError("The request took too long. Try again.", "timeout");
      throw new AskRequestError("The request was cancelled.", "cancelled");
    }
    if (error instanceof TypeError) throw new AskRequestError("The local server is unavailable. Start it with ./start.sh, then retry.", "server_unavailable");
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortExternal);
  }
}

export function loadAskHistory() {
  return apiRequest("/api/ask/history");
}

export function loadAskThread(threadId) {
  return apiRequest(`/api/ask/threads/${encodeURIComponent(threadId)}`);
}

export function deleteAskThread(threadId) {
  return apiRequest(`/api/ask/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" });
}

/** Parse one complete SSE frame. Raw HTML stays ordinary text. */
export function parseSseBlock(raw) {
  let event = "message";
  const data = [];
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const index = line.indexOf(":");
    const field = index === -1 ? line : line.slice(0, index);
    let value = index === -1 ? "" : line.slice(index + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  return { event, data: data.join("\n") };
}

/** Incremental SSE parser: feed decoded text chunks and receive complete events. */
export function createSseParser(onEvent) {
  let buffer = "";
  return {
    push(chunk) {
      buffer += String(chunk ?? "");
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const event = parseSseBlock(raw);
        if (event) onEvent(event);
      }
    },
    finish() {
      if (buffer.trim()) {
        const event = parseSseBlock(buffer);
        if (event) onEvent(event);
      }
      buffer = "";
    },
  };
}

/**
 * Stream one quick question. Calls onEvent({ event, payload }) for each SSE frame.
 * Rejects with AskRequestError; abort maps to code "cancelled".
 */
export async function streamAskQuick({ question, threadId = null, signal, onEvent = () => {} } = {}, { fetchImpl = fetch } = {}) {
  if (!question || !String(question).trim()) throw new AskRequestError("Enter a question before sending.", "invalid_request");
  if (signal?.aborted) throw new AskRequestError("Generation stopped.", "cancelled");
  const headers = new Headers({ "Content-Type": "application/json", Accept: "text/event-stream" });
  const body = { question: String(question).trim() };
  if (threadId) body.thread_id = threadId;
  let response;
  try {
    response = await fetchImpl("/api/ask/quick/stream", { method: "POST", headers, body: JSON.stringify(body), signal });
  } catch (error) {
    if (error?.name === "AbortError" || signal?.aborted) throw new AskRequestError("Generation stopped.", "cancelled");
    if (error instanceof TypeError) throw new AskRequestError("The local server is unavailable. Start it with ./start.sh, then retry.", "server_unavailable");
    throw error;
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw errorFromDetail(payload?.detail, response.status, "The Ask AI request could not be completed.");
  }
  if (!response.body) throw new AskRequestError("The Ask AI stream is unavailable in this browser.", "stream_unavailable", 502);
  const parser = createSseParser((frame) => {
    let payload = {};
    try {
      payload = frame.data ? JSON.parse(frame.data) : {};
    } catch {
      throw new AskRequestError("The Ask AI stream returned an unexpected event.", "invalid_response", 502);
    }
    onEvent({ event: frame.event, payload });
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.finish();
  } catch (error) {
    if (error instanceof AskRequestError) throw error;
    if (error?.name === "AbortError" || signal?.aborted) throw new AskRequestError("Generation stopped.", "cancelled");
    if (error instanceof TypeError) throw new AskRequestError("The connection to the local server was interrupted.", "connection_lost");
    throw error;
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}
