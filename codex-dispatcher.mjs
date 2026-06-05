import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { randomUUID } from "node:crypto";

const [bridgeBase = "http://127.0.0.1:3999"] = process.argv.slice(2);
const threadId = process.env.OUTTHREAD_CODEX_THREAD_ID || process.env.CODEX_THREAD_ID || "";
const workerId = process.env.OUTTHREAD_WORKER_ID || `codex-dispatcher-${process.pid}`;
const stateFile = process.env.OUTTHREAD_STATE_FILE || path.join(os.tmpdir(), "outthread-codex-dispatcher-state.json");
const lockFile = process.env.OUTTHREAD_LOCK_FILE || path.join(os.tmpdir(), "outthread-codex-dispatcher.lock");
const jobDir = process.env.OUTTHREAD_JOB_DIR || path.join(os.tmpdir(), "outthread-codex-dispatcher-jobs");
const ipcPipe = process.env.OUTTHREAD_CODEX_IPC_PIPE || "\\\\.\\pipe\\codex-ipc";
const dispatchTimeoutMs = Number.parseInt(process.env.OUTTHREAD_DISPATCH_TIMEOUT_MS || "180000", 10);
const turnTimeoutMs = Number.parseInt(process.env.OUTTHREAD_TURN_TIMEOUT_MS || "60000", 10);

fs.mkdirSync(jobDir, { recursive: true });

let activeLockHandle = null;
let shuttingDown = false;
let dispatchRunning = false;
let dispatchScheduled = false;

function now() {
  return new Date().toISOString();
}

function log(message) {
  process.stderr.write(`${now()} ${message}\n`);
}

function emptyState() {
  return {
    workerId,
    threadId: threadId || null,
    bridgeBase,
    activeRequestId: null,
    activeTurnId: null,
    activeNodeId: null,
    claimedAt: null,
    lastCompletedRequestId: null,
    lastError: null,
    updatedAt: now()
  };
}

function readState() {
  try {
    return { ...emptyState(), ...JSON.parse(fs.readFileSync(stateFile, "utf8")) };
  } catch {
    return emptyState();
  }
}

function writeState(nextState) {
  fs.writeFileSync(stateFile, JSON.stringify({ ...nextState, updatedAt: now() }, null, 2));
}

async function httpJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: response.ok, status: response.status, data };
}

function buildPrompt(chat) {
  const history = (chat.messages || [])
    .map(message => `${message.role}: ${message.content}`)
    .join("\n");

  return [
    "You are handling one Outthread node chat inside Codex.",
    "Reply for this chat only.",
    "Return plain text for a text-only reply.",
    "If you need to mutate the mindmap, return JSON with this exact shape:",
    "{\"content\":\"reply text\",\"actions\":[{\"type\":\"addNode\",\"label\":\"...\",\"parentId\":\"...\"},{\"type\":\"addEdge\",\"source\":\"...\",\"target\":\"...\"}]}",
    "Do not wrap the JSON in markdown fences.",
    "",
    `requestId: ${chat.requestId}`,
    `projectId: ${chat.projectId || ""}`,
    `threadId: ${threadId || "(not provided)"}`,
    `nodeId: ${chat.nodeId}`,
    `nodeLabel: ${chat.nodeLabel}`,
    `subtreeSummary: ${chat.subtreeSummary || "(none)"}`,
    "",
    "Conversation:",
    history || "(no messages)"
  ].join("\n");
}

function parseReplyText(output) {
  const trimmed = output.trim();
  if (!trimmed) return { ok: false, error: "empty-output" };

  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed === "string") {
      return { ok: true, payload: { content: parsed } };
    }

    if (parsed && typeof parsed === "object") {
      const content = typeof parsed.content === "string" ? parsed.content.trim() : "";
      const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
      if (!content) {
        return { ok: false, error: "json-missing-content" };
      }
      return { ok: true, payload: { content, actions } };
    }
  } catch {
    return { ok: true, payload: { content: trimmed } };
  }

  return { ok: false, error: "unsupported-output" };
}

function makeFrame(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32LE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

function createIpcClient() {
  let socket = null;
  let buffer = Buffer.alloc(0);
  let pendingLength = null;
  let nextRequestId = 1;
  let initialized = false;
  let clientId = null;
  let closed = false;
  const pendingRequests = new Map();
  const broadcastHandlers = new Map();
  const anyBroadcastHandlers = new Set();
  const reconnectListeners = new Set();

  function emitBroadcast(message) {
    log(`ipc-broadcast ${message.method}`);
    const specific = broadcastHandlers.get(message.method);
    if (specific) {
      try {
        specific(message);
      } catch (error) {
        log(`ipc-broadcast-handler-error ${error.message}`);
      }
    }
    for (const handler of anyBroadcastHandlers) {
      try {
        handler(message);
      } catch (error) {
        log(`ipc-any-broadcast-handler-error ${error.message}`);
      }
    }
  }

  function rejectAll(error) {
    for (const { reject, timer } of pendingRequests.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pendingRequests.clear();
  }

  function handleMessage(message) {
    switch (message.type) {
      case "response": {
        const pending = pendingRequests.get(message.requestId);
        if (!pending) return;
        pendingRequests.delete(message.requestId);
        clearTimeout(pending.timer);
        if (message.resultType === "success" && message.method === "initialize") {
          clientId = message.result?.clientId || clientId;
          initialized = true;
        }
        pending.resolve(message);
        return;
      }
      case "broadcast":
        emitBroadcast(message);
        return;
      case "client-discovery-request":
      case "client-discovery-response":
        return;
      default:
        return;
    }
  }

  function handleData(chunk) {
    if (chunk.length === 0) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      if (pendingLength === null) {
        if (buffer.length < 4) return;
        pendingLength = buffer.readUInt32LE(0);
        buffer = buffer.subarray(4);
      }
      if (buffer.length < pendingLength) return;
      const payload = buffer.subarray(0, pendingLength);
      buffer = buffer.subarray(pendingLength);
      pendingLength = null;
      try {
        handleMessage(JSON.parse(payload.toString("utf8")));
      } catch (error) {
        log(`ipc-parse-error ${error.message}`);
        disconnect(error);
        return;
      }
    }
  }

  function disconnect(error) {
    if (closed) return;
    initialized = false;
    clientId = null;
    rejectAll(error || new Error("ipc-disconnected"));
    if (socket) {
      socket.off("data", handleData);
      socket.destroy();
      socket = null;
    }
    for (const listener of reconnectListeners) {
      try {
        listener();
      } catch (listenerError) {
        log(`ipc-reconnect-listener-error ${listenerError.message}`);
      }
    }
  }

  async function connect() {
    if (closed) throw new Error("ipc-client-closed");
    if (socket?.writable) return;

    await new Promise((resolve, reject) => {
      const nextSocket = net.connect(ipcPipe, () => {
        socket = nextSocket;
        socket.on("data", handleData);
        socket.on("close", () => disconnect(new Error("ipc-closed")));
        socket.on("end", () => disconnect(new Error("ipc-ended")));
        socket.on("error", err => disconnect(err));
        resolve();
      });
      nextSocket.on("error", reject);
    });

    if (!initialized) {
      await sendRequest("initialize", { clientType: "outthread-dispatcher" });
    }
  }

  async function sendRequest(method, params, { timeoutMs = 10000, targetClientId = undefined } = {}) {
    await connect();
    if (closed) throw new Error("ipc-client-closed");
    if (!socket?.writable) throw new Error("ipc-not-connected");
    const requestId = `${nextRequestId++}`;
    const request = {
      type: "request",
      requestId,
      sourceClientId: clientId || "initializing-client",
      version: 0,
      method,
      params,
      ...(targetClientId ? { targetClientId } : {})
    };
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error(`ipc-request-timeout:${method}`));
      }, timeoutMs);
      pendingRequests.set(requestId, { resolve, reject, timer });
      socket.write(makeFrame(request));
    });
  }

  function onBroadcast(method, handler) {
    broadcastHandlers.set(method, handler);
    return () => broadcastHandlers.delete(method);
  }

  function onAnyBroadcast(handler) {
    anyBroadcastHandlers.add(handler);
    return () => anyBroadcastHandlers.delete(handler);
  }

  function close() {
    closed = true;
    disconnect(new Error("ipc-client-closed"));
  }

  return {
    connect,
    close,
    onAnyBroadcast,
    onBroadcast,
    sendRequest,
    waitForReconnect: listener => reconnectListeners.add(listener)
  };
}

function makeTurnStartParams(prompt) {
  return {
    threadId,
    input: [{ type: "text", text: prompt, text_elements: [] }],
    cwd: process.cwd(),
    approvalPolicy: null,
    approvalsReviewer: null,
    sandboxPolicy: null,
    model: null,
    effort: null,
    serviceTier: null,
    summary: "none",
    personality: null,
    outputSchema: null,
    collaborationMode: null,
    clientUserMessageId: randomUUID()
  };
}

function createTurnWaiter(ipc, conversationId) {
  let activeTurnId = null;
  let text = "";
  let completed = false;
  let resolveDone;
  let rejectDone;
  let sawAssistantText = false;
  let completionHintTimer = null;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  function matchesConversation(params) {
    const ids = [
      params?.threadId,
      params?.conversationId,
      params?.turn?.conversationId,
      params?.item?.conversationId
    ].filter(Boolean);
    return ids.length === 0 || ids.includes(conversationId);
  }

  function maybeResolveFromHint() {
    if (completed || !sawAssistantText) return;
    if (completionHintTimer) clearTimeout(completionHintTimer);
    completionHintTimer = setTimeout(() => {
      if (!completed && sawAssistantText) {
        completed = true;
        resolveDone({ text });
      }
    }, 1000);
  }

  const cleanupFns = [
    ipc.onAnyBroadcast(message => {
      if (!message?.method) return;
      const params = message.params || {};
      if (!matchesConversation(params)) return;

      switch (message.method) {
        case "turn/started":
          activeTurnId = params.turn?.id || params.turnId || activeTurnId;
          break;
        case "item/agentMessage/delta":
          if (activeTurnId && params.turnId && params.turnId !== activeTurnId) return;
          text += params.delta || "";
          sawAssistantText = true;
          maybeResolveFromHint();
          break;
        case "item/completed":
          if (activeTurnId && params.turnId && params.turnId !== activeTurnId) return;
          if (params.item?.type === "agentMessage" && typeof params.item.text === "string") {
            text = params.item.text;
            sawAssistantText = true;
            maybeResolveFromHint();
          }
          break;
        case "thread-stream-state-changed":
          if (params.state === "idle" || params.streamState === "idle") {
            maybeResolveFromHint();
          }
          break;
        case "turn/completed":
          if (activeTurnId && (params.turn?.id || params.turnId) && (params.turn?.id || params.turnId) !== activeTurnId) return;
          completed = true;
          if (completionHintTimer) clearTimeout(completionHintTimer);
          if (params.turn?.status !== "completed") {
            rejectDone(new Error(`codex-turn-${params.turn?.status || "failed"}`));
            return;
          }
          resolveDone({ text });
          break;
        case "error":
          if (activeTurnId && params.turnId && params.turnId !== activeTurnId) return;
          if (completionHintTimer) clearTimeout(completionHintTimer);
          rejectDone(new Error(params.error?.message || params.error || "codex-error"));
          break;
        default:
          break;
      }
    })
  ];

  const timeout = setTimeout(() => {
    if (!completed) rejectDone(new Error("codex-turn-timeout"));
  }, turnTimeoutMs);

  return {
    done,
    setTurnId(turnId) {
      activeTurnId = turnId || activeTurnId;
    },
    dispose() {
      clearTimeout(timeout);
      for (const fn of cleanupFns) fn();
    }
  };
}

function createJob(chat) {
  return {
    bridgeBase,
    workerId,
    threadId: threadId || null,
    requestId: chat.requestId,
    claimedAt: chat.claimedAt || now(),
    chat,
    prompt: buildPrompt(chat)
  };
}

async function claimNextChat() {
  const result = await httpJson(`${bridgeBase}/queue/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId, threadId: threadId || null })
  });

  if (!result.ok) {
    throw new Error(`claim-failed:${result.status}`);
  }

  return result.data?.chat || null;
}

async function releaseChat(requestId, reason) {
  return httpJson(`${bridgeBase}/queue/release`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, reason })
  });
}

async function recoverPreviousClaim() {
  const state = readState();
  if (!state.activeRequestId) return;

  const release = await releaseChat(state.activeRequestId, "dispatcher-restart-recovery");
  if (!release.ok && release.status !== 404 && release.status !== 409) {
    throw new Error(`restart-release-failed:${release.status}`);
  }

  writeState({
    ...state,
    activeRequestId: null,
    activeTurnId: null,
    activeNodeId: null,
    claimedAt: null,
    lastError: "dispatcher-restart-recovery"
  });
}

async function postReply(requestId, payload) {
  return httpJson(`${bridgeBase}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requestId,
      content: payload.content || "",
      actions: payload.actions || []
    })
  });
}

async function runCodexTurn(chat) {
  if (!threadId) {
    throw new Error("missing-thread-id");
  }

  const ipc = createIpcClient();
  const job = createJob(chat);
  const jobFile = path.join(jobDir, `${chat.requestId}.json`);
  fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));

  try {
    await ipc.connect();
    const waiter = createTurnWaiter(ipc, threadId);
    try {
      const response = await ipc.sendRequest("thread-follower-start-turn", {
        conversationId: threadId,
        turnStartParams: makeTurnStartParams(job.prompt)
      }, { timeoutMs: dispatchTimeoutMs });

      const startedTurnId = response.data?.result?.turn?.id || response.data?.result?.turnId || response.data?.result?.id || null;
      if (startedTurnId) {
        waiter.setTurnId(startedTurnId);
      }

      const result = await Promise.race([
        waiter.done,
        new Promise((_, reject) => setTimeout(() => reject(new Error("codex-turn-hard-timeout")), Math.min(turnTimeoutMs, 120000)))
      ]);
      return { ok: true, output: result.text };
    } finally {
      waiter.dispose();
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error), output: "" };
  } finally {
    ipc.close();
  }
}

function connectBridgeEvents(onMessage) {
  let buffer = "";
  let eventName = "message";
  return fetch(`${bridgeBase}/events`).then(response => {
    if (!response.ok || !response.body) {
      throw new Error(`event-stream-failed:${response.status}`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    return (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) throw new Error("dispatcher-event-stream-closed");

        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.trim() === "") {
            if (eventName === "chat.message" || eventName === "queue.updated" || eventName === "chat.released") {
              await onMessage(eventName);
            }
            eventName = "message";
          }
        }
      }
    })();
  });
}

async function dispatchNext() {
  const state = readState();
  if (state.activeRequestId) return false;

  const chat = await claimNextChat();
  if (!chat) return false;

  writeState({
    ...state,
    workerId,
    threadId: threadId || null,
    activeRequestId: chat.requestId,
    activeTurnId: null,
    activeNodeId: chat.nodeId,
    claimedAt: chat.claimedAt || now(),
    lastError: null
  });

  const result = await runCodexTurn(chat);
  if (!result.ok) {
    await releaseChat(chat.requestId, result.reason || "codex-failed");
    writeState({
      ...readState(),
      activeRequestId: null,
      activeTurnId: null,
      activeNodeId: null,
      claimedAt: null,
      lastError: result.reason || "codex-failed"
    });
    log(`dispatch-failed requestId=${chat.requestId} reason=${result.reason}`);
    return true;
  }

  const parsed = parseReplyText(result.output);
  if (!parsed.ok) {
    await releaseChat(chat.requestId, parsed.error);
    writeState({
      ...readState(),
      activeRequestId: null,
      activeTurnId: null,
      activeNodeId: null,
      claimedAt: null,
      lastError: parsed.error
    });
    log(`dispatch-invalid-output requestId=${chat.requestId} reason=${parsed.error}`);
    return true;
  }

  const replyResult = await postReply(chat.requestId, parsed.payload);
  if (!replyResult.ok) {
    writeState({
      ...readState(),
      activeRequestId: null,
      activeTurnId: null,
      activeNodeId: null,
      claimedAt: null,
      lastCompletedRequestId: chat.requestId,
      lastError: `reply-failed:${replyResult.status}`
    });
    log(`dispatch-reply-failed requestId=${chat.requestId} status=${replyResult.status}`);
    return true;
  }

  writeState({
    ...readState(),
    activeRequestId: null,
    activeTurnId: null,
    activeNodeId: null,
    claimedAt: null,
    lastCompletedRequestId: chat.requestId,
    lastError: null
  });
  log(`dispatch-complete requestId=${chat.requestId}`);
  return true;
}

function scheduleDispatch() {
  if (shuttingDown || dispatchScheduled) return;
  dispatchScheduled = true;
  queueMicrotask(async () => {
    if (shuttingDown) {
      dispatchScheduled = false;
      return;
    }
    if (dispatchRunning) {
      dispatchScheduled = false;
      return;
    }

    dispatchRunning = true;
    dispatchScheduled = false;
    try {
      const progressed = await dispatchNext();
      if (progressed && !shuttingDown) {
        scheduleDispatch();
      }
    } catch (error) {
      log(`dispatcher-cycle-error ${error.message}`);
    } finally {
      dispatchRunning = false;
    }
  });
}

function acquireLock() {
  if (fs.existsSync(lockFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      const pid = Number.parseInt(existing?.pid, 10);
      if (!Number.isFinite(pid)) {
        fs.unlinkSync(lockFile);
      } else {
        try {
          process.kill(pid, 0);
        } catch {
          fs.unlinkSync(lockFile);
        }
      }
    } catch {
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // keep going and let the exclusive open surface the real error
      }
    }
  }
  try {
    activeLockHandle = fs.openSync(lockFile, "wx");
    fs.writeFileSync(activeLockHandle, JSON.stringify({
      workerId,
      threadId: threadId || null,
      pid: process.pid,
      startedAt: now()
    }, null, 2));
  } catch (error) {
    throw new Error(`dispatcher-lock-unavailable:${error.message}`);
  }
}

function releaseLock() {
  if (activeLockHandle !== null) {
    fs.closeSync(activeLockHandle);
    activeLockHandle = null;
  }
  if (fs.existsSync(lockFile)) {
    fs.unlinkSync(lockFile);
  }
}

async function main() {
  if (!threadId) {
    log("missing OUTTHREAD_CODEX_THREAD_ID or CODEX_THREAD_ID");
    process.exit(1);
  }

  acquireLock();
  await recoverPreviousClaim();
  writeState({ ...emptyState(), lastCompletedRequestId: readState().lastCompletedRequestId });

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const state = readState();
    if (state.activeRequestId) {
      try {
        const release = await releaseChat(state.activeRequestId, "dispatcher-shutdown");
        if (!release.ok && release.status !== 404 && release.status !== 409) {
          throw new Error(`shutdown-release-failed:${release.status}`);
        }
      } catch (error) {
        log(`dispatcher-shutdown-release-error ${error.message}`);
      }
      writeState({
        ...state,
        activeRequestId: null,
        activeTurnId: null,
        activeNodeId: null,
        claimedAt: null,
        lastError: "dispatcher-shutdown"
      });
    }
    releaseLock();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    shutdown().catch(error => {
      log(`dispatcher-sigint-error ${error.message}`);
      process.exit(1);
    });
  });
  process.on("SIGTERM", () => {
    shutdown().catch(error => {
      log(`dispatcher-sigterm-error ${error.message}`);
      process.exit(1);
    });
  });
  process.on("exit", releaseLock);

  scheduleDispatch();

  while (true) {
    try {
      await connectBridgeEvents(async eventName => {
        if (eventName === "chat.message" || eventName === "queue.updated" || eventName === "chat.released") {
          scheduleDispatch();
        }
      });
    } catch (error) {
      log(`dispatcher-loop-error ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

main();
