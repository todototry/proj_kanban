import test from "node:test";
import assert from "node:assert/strict";
import {
  AiRequestError, aiRequest, improveTaskField, improveWholeTask, planSubtasks, generateTaskAlias, loadAiSettings,
  saveAiSettings, changeAiSettings, testAiConnection, loadAiPrompts, saveAiPrompts, previewAiPrompt,
  AI_GENERATION_TIMEOUT_MS, AI_ALIAS_TIMEOUT_MS,
} from "../static/js/ai-api.mjs";

const realFetch = globalThis.fetch;

test.afterEach(() => { globalThis.fetch = realFetch; });

test("AI requests map structured server errors without exposing provider text", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: { code: "upstream_auth", message: "Proxy rejected authentication." } }), { status: 502 });
  await assert.rejects(aiRequest("/api/ai/test", { method: "POST", body: {} }), (error) => {
    assert.equal(error.name, "AiRequestError");
    assert.equal(error.code, "upstream_auth");
    assert.equal(error.status, 502);
    assert.equal(error.message, "Proxy rejected authentication.");
    return true;
  });
});

test("AI requests time out without the ordinary 15-second save message", async () => {
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      const error = new Error("aborted"); error.name = "AbortError"; reject(error);
    }, { once: true });
  });
  await assert.rejects(aiRequest("/api/ai/field-improve", { method: "POST", body: {}, timeout: 5 }), (error) => {
    assert.equal(error.code, "timeout");
    assert.match(error.message, /took too long/);
    assert.doesNotMatch(error.message, /Saving took too long/);
    return true;
  });
});

test("generation cancellation is distinguishable and preserves the draft message", async () => {
  let capturedSignal;
  globalThis.fetch = (_url, { signal }) => {
    capturedSignal = signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        const error = new Error("aborted"); error.name = "AbortError"; reject(error);
      }, { once: true });
    });
  };
  const controller = new AbortController();
  const pending = improveTaskField({ schema_version: 1 }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => {
    assert.ok(capturedSignal.aborted, "The fetch signal is aborted");
    assert.equal(error.code, "cancelled");
    assert.match(error.message, /draft is still here/);
    return true;
  });
});

test("local server network failures stay distinguishable from proxy errors", async () => {
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(loadAiSettings(), (error) => {
    assert.equal(error.code, "server_unavailable");
    assert.match(error.message, /local server is unavailable/);
    return true;
  });
});

test("AI helper calls use dedicated methods, bodies and generation budget", async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  await loadAiSettings();
  await saveAiSettings({ default_endpoint_id: "ep_1", endpoints: [{ id: "ep_1", name: "Local", protocol: "anthropic", base_url: "http://127.0.0.1:15721", model: "fictional" }], model_aliases: {} });
  await testAiConnection();
  await improveTaskField({ schema_version: 1, request_id: "r1" });
  await improveWholeTask({ schema_version: 1, request_id: "r2" });
  await planSubtasks({ schema_version: 1, request_id: "r3-plan" });
  await generateTaskAlias({ schema_version: 1, request_id: "r3" });
  await loadAiPrompts();
  await saveAiPrompts({ schema_version: 1, global_instructions: "", field_instructions: {}, field_templates: {} });
  await previewAiPrompt("field", { schema_version: 1, request_id: "r4" });
  assert.equal(calls[0].url, "/api/ai/settings");
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[1].options.method, "PUT");
  assert.deepEqual(JSON.parse(calls[1].options.body).endpoints[0].model, "fictional");
  assert.equal(calls[2].options.method, "POST");
  assert.equal(calls[2].options.body, undefined);
  assert.equal(calls[3].url, "/api/ai/field-improve");
  assert.equal(calls[3].options.method, "POST");
  assert.equal(JSON.parse(calls[3].options.body).request_id, "r1");
  assert.equal(calls[4].url, "/api/ai/task-improve");
  assert.equal(JSON.parse(calls[4].options.body).request_id, "r2");
  assert.equal(calls[5].url, "/api/ai/subtask-plan");
  assert.equal(calls[5].options.method, "POST");
  assert.equal(JSON.parse(calls[5].options.body).request_id, "r3-plan");
  assert.equal(calls[6].url, "/api/ai/task-alias");
  assert.equal(calls[6].options.method, "POST");
  assert.equal(JSON.parse(calls[6].options.body).request_id, "r3");
  assert.equal(calls[7].url, "/api/ai/prompts");
  assert.equal(calls[7].options.method, undefined);
  assert.equal(calls[8].url, "/api/ai/prompts");
  assert.equal(calls[8].options.method, "PUT");
  assert.equal(JSON.parse(calls[8].options.body).schema_version, 1);
  assert.equal(calls[9].url, "/api/ai/prompt-preview");
  assert.equal(calls[9].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[9].options.body).kind, "field");
  assert.equal(JSON.parse(calls[9].options.body).request.request_id, "r4");
  assert.equal(AI_GENERATION_TIMEOUT_MS, 70000);
  assert.equal(AI_ALIAS_TIMEOUT_MS, 30000);
});

test("settings actions and test-and-save use explicit scoped payloads", async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const candidate = { endpoint: { name: "Local", protocol: "openai_chat", base_url: "http://127.0.0.1:6555", model: "custom-model" }, model_aliases: {} };
  const action = { action: "set_default", endpoint_id: "ep_local" };
  await changeAiSettings(action);
  await testAiConnection({ ...candidate, save_endpoint: true });
  assert.deepEqual(calls, [
    { url: "/api/ai/settings/action", method: "POST", body: action },
    { url: "/api/ai/test", method: "POST", body: { ...candidate, save_endpoint: true } },
  ]);
});

test("metadata errors use the safe generic message for non-structured failures", async () => {
  globalThis.fetch = async () => new Response("not json", { status: 500 });
  await assert.rejects(aiRequest("/api/ai/settings"), (error) => {
    assert.ok(error instanceof AiRequestError);
    assert.equal(error.code, "ai_error");
    return true;
  });
});
