/** Floating Ask AI quick panel: streaming chat, Markdown replies and local history. */
import { el, icon } from "./ui.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { loadAskHistory, loadAskThread, deleteAskThread, streamAskQuick, AskRequestError } from "./ask-api.mjs";

const STORAGE = {
  open: "proj_kanban_ask_open",
  pinned: "proj_kanban_ask_pinned",
  rect: "proj_kanban_ask_rect",
};

const $ = (id) => document.getElementById(id);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function stored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Local preferences are optional. */ }
}

function pad(value) {
  return String(value).padStart(2, "0");
}

/** English-only relative/local timestamp for the history list. */
export function formatAskTime(value, now = new Date()) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const difference = now.getTime() - date.getTime();
  if (difference >= 0 && difference < 60 * 1000) return "Just now";
  if (difference >= 0 && difference < 60 * 60 * 1000) return `${Math.max(1, Math.floor(difference / 60000))}m ago`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = (left, right) => left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
  if (sameDay(date, now)) return `Today ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `Yesterday ${time}`;
  if (date.getFullYear() === now.getFullYear()) return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function askStatusNote(status) {
  if (status === "cancelled") return "Stopped";
  if (status === "failed") return "Failed";
  if (status === "streaming") return "Generating...";
  return "";
}

function localId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createAskAi({
  request = { history: loadAskHistory, thread: loadAskThread, delete: deleteAskThread, stream: streamAskQuick },
  onOpenAiSettings = null,
} = {}) {
  const panel = $("ask-ai-panel");
  const launcher = $("open-ask-ai");
  if (!panel || !launcher) return null;
  const historyList = $("ask-ai-history-list");
  const historyEmpty = $("ask-ai-history-empty");
  const messagesNode = $("ask-ai-messages");
  const emptyNode = $("ask-ai-empty");
  const errorNode = $("ask-ai-error");
  const settingsButton = $("ask-ai-settings");
  const form = $("ask-ai-form");
  const input = $("ask-ai-input");
  const sendButton = $("ask-ai-send");
  const stopButton = $("ask-ai-stop");
  const closeButton = $("ask-ai-close");
  const pinButton = $("ask-ai-pin");
  const newButton = $("ask-ai-new");
  const header = panel.querySelector(".ask-ai-header");
  const launcherIcon = panel.ownerDocument.querySelector(".ask-ai-launcher-icon");

  let threads = [];
  let activeThreadId = null;
  let activeThread = null;
  let activeRun = null;
  let deleteConfirmId = null;
  let deleteTimer = null;
  let historyLoaded = false;
  let loadingHistory = false;
  let pinned = stored(STORAGE.pinned) !== "0";
  let drag = null;
  let renderFrame = null;
  let pendingMessage = null;
  const assistantNodes = new Map();

  function setPinned(value) {
    pinned = Boolean(value);
    pinButton.setAttribute("aria-pressed", String(pinned));
    const label = pinned ? "Unpin panel" : "Pin panel";
    pinButton.setAttribute("aria-label", label);
    pinButton.title = label;
    pinButton.textContent = pinned ? "Pinned" : "Pin";
    remember(STORAGE.pinned, pinned ? "1" : "0");
  }

  function clampRect(rect) {
    const width = Math.min(Math.max(320, Number(rect.width) || 720), window.innerWidth - 16);
    const height = Math.min(Math.max(320, Number(rect.height) || 600), window.innerHeight - 16);
    const left = Math.max(8, Math.min(Number(rect.left) || (window.innerWidth - width - 16), window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(Number(rect.top) || (window.innerHeight - height - 72), window.innerHeight - height - 8));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
  }

  function applyRect() {
    const raw = stored(STORAGE.rect);
    if (!raw) return;
    try {
      const rect = JSON.parse(raw);
      if (!rect || typeof rect !== "object") return;
      const next = clampRect(rect);
      panel.style.left = `${next.left}px`;
      panel.style.top = `${next.top}px`;
      panel.style.width = `${next.width}px`;
      panel.style.height = `${next.height}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    } catch { /* ignore invalid geometry */ }
  }

  function saveRect() {
    if (panel.hidden) return;
    const rect = panel.getBoundingClientRect();
    remember(STORAGE.rect, JSON.stringify({
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }));
  }

  function openPanel() {
    panel.hidden = false;
    launcher.setAttribute("aria-expanded", "true");
    remember(STORAGE.open, "1");
    applyRect();
    if (!historyLoaded) loadHistory();
    setTimeout(() => input?.focus(), 0);
  }

  function closePanel() {
    saveRect();
    panel.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
    remember(STORAGE.open, "0");
  }

  function togglePanel() {
    if (panel.hidden) openPanel(); else closePanel();
  }

  function hideError() {
    errorNode.hidden = true;
    errorNode.textContent = "";
    settingsButton.hidden = true;
  }

  function showError(message, code = "") {
    errorNode.textContent = message || "";
    errorNode.hidden = !message;
    const needsSettings = code === "unconfigured" || code === "invalid_configuration";
    settingsButton.hidden = !(needsSettings && onOpenAiSettings);
  }

  function updateComposer() {
    const busy = Boolean(activeRun);
    sendButton.disabled = busy || !input.value.trim();
    stopButton.hidden = !busy;
    stopButton.disabled = !busy;
    panel.classList.toggle("is-streaming", busy);
  }

  function scrollToBottom() {
    messagesNode.scrollTop = messagesNode.scrollHeight;
  }

  function assistantContentNode(message) {
    if (message.content) return el("div", { class: "ask-ai-bubble-content" }, [renderMarkdown(message.content)]);
    if (message.status === "streaming") return el("div", { class: "ask-ai-bubble-content" }, [el("span", { class: "ask-ai-thinking" }, ["Thinking..."])]);
    return el("div", { class: "ask-ai-bubble-content" });
  }

  function renderAssistantBubble(message) {
    const bubble = assistantNodes.get(message.id);
    if (!bubble || !bubble.isConnected) return;
    bubble.classList.toggle("is-streaming", message.status === "streaming");
    const children = [assistantContentNode(message)];
    const note = askStatusNote(message.status);
    if (note && message.status !== "streaming") {
      children.push(el("span", { class: `ask-ai-message-note${message.status === "failed" ? " is-error" : ""}` }, [message.error && message.status === "failed" ? message.error : note]));
    }
    bubble.replaceChildren(...children);
  }

  function flushPendingRender() {
    renderFrame = null;
    if (!pendingMessage) return;
    renderAssistantBubble(pendingMessage);
    pendingMessage = null;
    scrollToBottom();
  }

  function scheduleAssistantRender(message) {
    pendingMessage = message;
    if (renderFrame != null) return;
    const raf = window.requestAnimationFrame || ((callback) => setTimeout(callback, 50));
    renderFrame = raf(flushPendingRender);
  }

  function renderMessages() {
    messagesNode.replaceChildren();
    assistantNodes.clear();
    const messages = activeThread?.messages || [];
    emptyNode.hidden = messages.length > 0;
    messagesNode.hidden = messages.length === 0;
    for (const message of messages) {
      const assistant = message.role === "assistant";
      const wrapper = el("div", {
        class: `ask-ai-message ${assistant ? "ask-ai-assistant" : "ask-ai-user"}${assistant ? ` is-${message.status || "done"}` : ""}`,
        "data-message-id": message.id,
        "data-role": message.role,
      });
      if (assistant) {
        const bubble = el("div", { class: "ask-ai-bubble" });
        assistantNodes.set(message.id, bubble);
        wrapper.append(bubble);
        bubble.classList.toggle("is-streaming", message.status === "streaming");
        bubble.append(assistantContentNode(message));
        const note = askStatusNote(message.status);
        if (note && message.status !== "streaming") {
          bubble.append(el("span", { class: `ask-ai-message-note${message.status === "failed" ? " is-error" : ""}` }, [message.error && message.status === "failed" ? message.error : note]));
        }
      } else {
        wrapper.append(el("div", { class: "ask-ai-bubble" }, [el("div", { class: "ask-ai-user-text" }, [message.content])]));
      }
      messagesNode.append(wrapper);
    }
    scrollToBottom();
  }

  function renderHistory() {
    historyList.replaceChildren();
    historyEmpty.hidden = threads.length > 0;
    for (const thread of threads) {
      const active = thread.id === activeThreadId;
      const row = el("div", { class: `ask-ai-history-row${active ? " is-active" : ""}`, "data-thread-id": thread.id });
      const open = el("button", {
        type: "button",
        class: "ask-ai-history-open",
        "aria-current": active ? "true" : null,
        title: thread.title || "Untitled",
      }, [
        el("span", { class: "ask-ai-history-title" }, [thread.title || "Untitled"]),
        el("span", { class: "ask-ai-history-time" }, [formatAskTime(thread.updated_at || thread.created_at)]),
      ]);
      open.addEventListener("click", () => selectThread(thread.id));
      const confirming = deleteConfirmId === thread.id;
      const remove = el("button", {
        type: "button",
        class: `ask-ai-history-delete${confirming ? " is-confirming" : ""}`,
        "aria-label": confirming ? "Confirm delete conversation" : `Delete ${thread.title || "conversation"}`,
        title: confirming ? "Click again to delete" : "Delete conversation",
      }, [confirming ? "Delete?" : "×"]);
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        if (deleteConfirmId !== thread.id) {
          deleteConfirmId = thread.id;
          clearTimeout(deleteTimer);
          deleteTimer = setTimeout(() => { deleteConfirmId = null; renderHistory(); }, 3000);
          renderHistory();
          return;
        }
        clearTimeout(deleteTimer);
        deleteConfirmId = null;
        removeThread(thread.id);
      });
      row.append(open, remove);
      historyList.append(row);
    }
  }

  async function loadHistory() {
    if (loadingHistory) return;
    loadingHistory = true;
    try {
      const data = await request.history();
      threads = Array.isArray(data?.threads) ? data.threads : [];
      historyLoaded = true;
      renderHistory();
    } catch (error) {
      if (panel.hidden) return;
      showError(error?.message || "History could not be loaded.", error?.code);
    } finally {
      loadingHistory = false;
    }
  }

  function cancelActiveRun() {
    if (!activeRun) return;
    const run = activeRun;
    activeRun = null;
    try { run.controller.abort(); } catch { /* ignore */ }
    updateComposer();
    setTimeout(() => { if (!activeRun) loadHistory(); }, 350);
  }

  function resetConversation() {
    cancelActiveRun();
    activeThreadId = null;
    activeThread = null;
    deleteConfirmId = null;
    hideError();
    renderMessages();
    renderHistory();
    input.value = "";
    updateComposer();
  }

  async function selectThread(threadId) {
    if (activeThreadId === threadId && activeThread && !activeRun) return;
    cancelActiveRun();
    hideError();
    deleteConfirmId = null;
    try {
      const data = await request.thread(threadId);
      activeThread = data?.thread || null;
      if (!activeThread) throw new AskRequestError("Conversation not found.", "not_found", 404);
      for (const message of activeThread.messages || []) {
        if (message.role === "assistant" && message.status === "streaming") {
          message.status = "cancelled";
          message.error = "Interrupted";
        }
      }
      activeThreadId = activeThread.id;
      renderMessages();
      renderHistory();
      updateComposer();
      input.focus();
    } catch (error) {
      showError(error?.message || "Conversation could not be loaded.", error?.code);
      if (error?.status === 404) {
        historyLoaded = false;
        loadHistory();
      }
    }
  }

  async function removeThread(threadId) {
    if (activeRun && activeRun.threadId === threadId) cancelActiveRun();
    try {
      await request.delete(threadId);
      if (activeThreadId === threadId) {
        activeThreadId = null;
        activeThread = null;
        renderMessages();
        input.value = "";
      }
      threads = threads.filter((item) => item.id !== threadId);
      renderHistory();
      updateComposer();
      loadHistory();
    } catch (error) {
      showError(error?.message || "Conversation could not be deleted.", error?.code);
      renderHistory();
    }
  }

  async function submitQuestion() {
    if (activeRun) return;
    const question = input.value.trim();
    if (!question) { input.focus(); return; }
    hideError();
    const threadId = activeThreadId;
    const now = new Date().toISOString();
    const userMessage = { id: localId("local_u"), role: "user", content: question, at: now };
    const assistant = { id: localId("local_a"), role: "assistant", content: "", at: now, status: "streaming" };
    const baseMessages = activeThread?.messages ? [...activeThread.messages] : [];
    activeThread = {
      id: threadId,
      title: activeThread?.title || question,
      messages: [...baseMessages, userMessage, assistant],
    };
    input.value = "";
    renderMessages();
    updateComposer();
    const controller = new AbortController();
    const currentRun = { controller, threadId, assistant, serverThreadId: threadId || null };
    activeRun = currentRun;
    updateComposer();
    let receivedError = false;
    try {
      await request.stream({
        question,
        threadId,
        signal: controller.signal,
        onEvent: ({ event, payload }) => {
          if (activeRun !== currentRun) return;
          if (event === "meta") {
            if (payload?.thread_id) {
              currentRun.serverThreadId = payload.thread_id;
              activeThreadId = payload.thread_id;
              activeThread.id = payload.thread_id;
            }
            if (payload?.message_id) {
              const previousId = assistant.id;
              assistant.id = payload.message_id;
              const node = assistantNodes.get(previousId);
              if (node) {
                assistantNodes.delete(previousId);
                assistantNodes.set(assistant.id, node);
              }
              const wrapper = messagesNode.querySelector(`[data-message-id="${previousId}"]`);
              if (wrapper) wrapper.dataset.messageId = assistant.id;
            }
            loadHistory();
          } else if (event === "delta") {
            if (typeof payload?.text === "string") {
              assistant.content += payload.text;
              assistant.status = "streaming";
              scheduleAssistantRender(assistant);
            }
          } else if (event === "done") {
            assistant.status = "done";
            delete assistant.error;
            pendingMessage = null;
            renderAssistantBubble(assistant);
            scrollToBottom();
          } else if (event === "error") {
            receivedError = true;
            assistant.status = "failed";
            assistant.error = payload?.message || "The AI request could not be completed.";
            showError(assistant.error, payload?.code);
            pendingMessage = null;
            renderAssistantBubble(assistant);
            scrollToBottom();
          }
        },
      });
      if (activeRun === currentRun && assistant.status === "streaming" && !receivedError) {
        assistant.status = "done";
        pendingMessage = null;
        renderAssistantBubble(assistant);
        scrollToBottom();
      }
    } catch (error) {
      if (activeRun !== currentRun) return;
      if (error?.name === "AskRequestError" || error instanceof AskRequestError || error?.code === "cancelled" || controller.signal.aborted) {
        const code = error?.code || (controller.signal.aborted ? "cancelled" : "ask_error");
        if (code === "cancelled" || controller.signal.aborted) {
          assistant.status = "cancelled";
          assistant.error = "Stopped";
        } else {
          assistant.status = "failed";
          assistant.error = error?.message || "The AI request could not be completed.";
          showError(assistant.error, code);
        }
      } else {
        assistant.status = "failed";
        assistant.error = error?.message || "The AI request could not be completed.";
        showError(assistant.error, error?.code);
      }
      pendingMessage = null;
      renderAssistantBubble(assistant);
      scrollToBottom();
      if (!currentRun.serverThreadId) {
        input.value = question;
        activeThread = null;
        activeThreadId = null;
        renderMessages();
      }
    } finally {
      if (activeRun === currentRun) {
        activeRun = null;
        pendingMessage = null;
        renderAssistantBubble(assistant);
        scrollToBottom();
        updateComposer();
        loadHistory();
        if (!currentRun.serverThreadId && !input.value.trim()) input.value = question;
      }
    }
  }

  function stopGeneration() {
    if (!activeRun) return;
    try { activeRun.controller.abort(); } catch { /* ignore */ }
  }

  launcher.addEventListener("click", togglePanel);
  closeButton.addEventListener("click", closePanel);
  pinButton.addEventListener("click", () => setPinned(!pinned));
  newButton.addEventListener("click", () => { resetConversation(); input.focus(); });
  settingsButton.addEventListener("click", () => { if (onOpenAiSettings) onOpenAiSettings(); });
  form.addEventListener("submit", (event) => { event.preventDefault(); submitQuestion(); });
  stopButton.addEventListener("click", stopGeneration);
  input.addEventListener("input", () => updateComposer());
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      submitQuestion();
    }
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault();
      closePanel();
      launcher.focus();
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (panel.hidden || pinned) return;
    if (panel.contains(event.target) || launcher.contains(event.target)) return;
    if (document.querySelector("dialog[open]")) return;
    closePanel();
  });

  if (header) {
    header.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest("button, input, textarea, a")) return;
      const rect = panel.getBoundingClientRect();
      drag = { startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top };
      header.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    header.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const left = Math.max(8, Math.min(drag.left + event.clientX - drag.startX, window.innerWidth - panel.offsetWidth - 8));
      const top = Math.max(8, Math.min(drag.top + event.clientY - drag.startY, window.innerHeight - panel.offsetHeight - 8));
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    });
    const endDrag = (event) => {
      if (!drag) return;
      drag = null;
      header.releasePointerCapture?.(event.pointerId);
      saveRect();
    };
    header.addEventListener("pointerup", endDrag);
    header.addEventListener("pointercancel", endDrag);
  }
  window.addEventListener("pointerup", saveRect);
  window.addEventListener("resize", () => {
    if (!panel.hidden && stored(STORAGE.rect)) applyRect();
  });

  if (typeof ResizeObserver !== "undefined") {
    let resizeTimer = null;
    const observer = new ResizeObserver(() => {
      if (panel.hidden) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(saveRect, 200);
    });
    observer.observe(panel);
  }

  setPinned(pinned);
  launcherIcon?.append(icon("spark", 16));
  if (stored(STORAGE.open) === "1") openPanel(); else {
    panel.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
  }
  renderMessages();
  renderHistory();
  updateComposer();
  return { open: openPanel, close: closePanel, reloadHistory: loadHistory };
}
