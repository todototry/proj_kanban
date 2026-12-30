import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSseBlock, createSseParser, streamAskQuick, AskRequestError } from "../static/js/ask-api.mjs";
import { formatAskTime, askStatusNote } from "../static/js/ask-ai.mjs";

test("Ask AI UI copy is English-only", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const start = html.indexOf('<button id="open-ask-ai"');
  const end = html.indexOf("<noscript>", start);
  assert.ok(start > 0 && end > start);
  const panel = html.slice(start, end);
  assert.doesNotMatch(panel, /\p{Script=Han}/u);
  for (const label of ["Ask AI", "Quick", "History", "New chat", "No conversations yet", "Ask anything", "Enter to send", "Stop", "Send", "Pin panel"]) {
    assert.ok(panel.includes(label), `Missing English Ask AI copy: ${label}`);
  }
  for (const status of ["streaming", "cancelled", "failed", "done"]) {
    assert.doesNotMatch(askStatusNote(status), /\p{Script=Han}/u);
  }
  const script = readFileSync(new URL("../static/js/ask-ai.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(script, /\p{Script=Han}/u);
  const apiScript = readFileSync(new URL("../static/js/ask-api.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(apiScript, /\p{Script=Han}/u);
});

test("history timestamps use concise English labels", () => {
  const now = new Date(2026, 4, 20, 15, 30);
  assert.equal(formatAskTime(new Date(2026, 4, 20, 15, 29, 30).toISOString(), now), "Just now");
  assert.equal(formatAskTime(new Date(2026, 4, 20, 15, 5).toISOString(), now), "25m ago");
  assert.equal(formatAskTime(new Date(2026, 4, 20, 9, 5).toISOString(), now), "Today 09:05");
  assert.equal(formatAskTime(new Date(2026, 4, 19, 22, 0).toISOString(), now), "Yesterday 22:00");
  assert.equal(formatAskTime(new Date(2026, 2, 8, 10, 0).toISOString(), now), "Mar 8");
  assert.equal(formatAskTime(new Date(2025, 11, 31, 10, 0).toISOString(), now), "2025-12-31");
  assert.equal(formatAskTime("not-a-date", now), "");
  assert.equal(askStatusNote("streaming"), "Generating...");
  assert.equal(askStatusNote("cancelled"), "Stopped");
  assert.equal(askStatusNote("failed"), "Failed");
  assert.equal(askStatusNote("done"), "");
});

test("SSE parser handles blocks, comments, multiline data and incremental chunk boundaries", () => {
  assert.deepEqual(parseSseBlock(": keepalive\nevent: delta\ndata: {\"text\":\"a\"}\ndata: second"), {
    event: "delta", data: "{\"text\":\"a\"}\nsecond",
  });
  assert.equal(parseSseBlock(": only comment"), null);
  const events = [];
  const parser = createSseParser((event) => events.push(event));
  parser.push("event: met");
  parser.push("a\ndata: {\"thread_id\":\"ask_000000000000\"}\r\n\r");
  parser.push("\nevent: delta\ndata: {\"text\":\"Hel\"}\n\n");
  parser.push("event: delta\ndata: {\"text\":\"lo\"}\n\n");
  parser.finish();
  assert.deepEqual(events, [
    { event: "meta", data: "{\"thread_id\":\"ask_000000000000\"}" },
    { event: "delta", data: "{\"text\":\"Hel\"}" },
    { event: "delta", data: "{\"text\":\"lo\"}" },
  ]);
  const trailing = [];
  const parser2 = createSseParser((event) => trailing.push(event));
  parser2.push("event: done\ndata: {\"status\":\"done\"}");
  parser2.finish();
  assert.deepEqual(trailing, [{ event: "done", data: "{\"status\":\"done\"}" }]);
});

test("streamAskQuick reads one SSE response across chunks with abort support", async () => {
  const encoder = new TextEncoder();
  const chunks = [
    "event: meta\ndata: {\"thread_id\":\"ask_000000000000\",\"message_id\":\"msg_000000000000\",\"model\":\"m\"}\n\n",
    "event: delta\ndata: {\"text\":\"Hel\"}\n\nevent: delta\ndata: {\"text\":\"lo\"}\n\n",
    "event: done\ndata: {\"thread_id\":\"ask_000000000000\",\"message_id\":\"msg_000000000000\",\"status\":\"done\"}\n\n",
  ];
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    let index = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
        else controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  const events = [];
  await streamAskQuick({
    question: "  Hi there  ",
    threadId: "ask_000000000000",
    onEvent: (event) => events.push(event),
  }, { fetchImpl });
  assert.equal(calls[0].url, "/api/ask/quick/stream");
  assert.deepEqual(calls[0].body, { question: "Hi there", thread_id: "ask_000000000000" });
  assert.equal(calls[0].options.headers.get("Accept"), "text/event-stream");
  assert.deepEqual(events.map(({ event }) => event), ["meta", "delta", "delta", "done"]);
  assert.equal(events.filter(({ event }) => event === "delta").map(({ payload }) => payload.text).join(""), "Hello");

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    streamAskQuick({ question: "Hi", signal: aborted.signal }, { fetchImpl }),
    (error) => error instanceof AskRequestError && error.code === "cancelled",
  );
});

test("a stale server without Ask AI routes explains how to restart", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ detail: "Not Found" }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
  await assert.rejects(
    streamAskQuick({ question: "Hi" }, { fetchImpl }),
    (error) => error instanceof AskRequestError && error.code === "server_outdated" && error.message.includes("./start.sh"),
  );
});

test("streamAskQuick surfaces server errors without treating them as an answer", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ detail: { code: "unconfigured", message: "AI is not configured. Add a loopback endpoint in Settings → AI." } }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
  await assert.rejects(
    streamAskQuick({ question: "Hi" }, { fetchImpl }),
    (error) => error instanceof AskRequestError && error.code === "unconfigured" && error.status === 400 && error.message.includes("Settings"),
  );
  await assert.rejects(
    streamAskQuick({ question: "  " }, { fetchImpl }),
    (error) => error instanceof AskRequestError && error.code === "invalid_request",
  );
});

test("the floating Ask AI panel markup and module are wired into the app", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="open-ask-ai"'));
  assert.ok(html.includes('id="ask-ai-panel"'));
  assert.ok(html.includes('id="ask-ai-history-list"'));
  assert.ok(html.includes('id="ask-ai-form"'));
  const app = readFileSync(new URL("../static/js/app.mjs", import.meta.url), "utf8");
  assert.ok(app.includes('from "./ask-ai.mjs"'));
  assert.ok(app.includes('createAskAi({ onOpenAiSettings: () => aiSettings.open() })'));
  const css = readFileSync(new URL("../static/board.css", import.meta.url), "utf8");
  assert.ok(css.includes(".ask-ai-panel"));
  assert.ok(css.includes(".ask-ai-launcher"));
  const gitignore = readFileSync(new URL("../.gitignore", import.meta.url), "utf8").split(/\r?\n/);
  assert.ok(gitignore.includes("/.ask_ai/"));
});
