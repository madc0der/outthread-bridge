import { spawn } from "node:child_process";

const BASE_URL = process.env.OUTTHREAD_BASE_URL || "https://outthread.xyz";
const [projectId, apiKey] = process.argv.slice(2);
const reconnectDelayMs = Number.parseInt(process.env.OUTTHREAD_SSE_RECONNECT_DELAY_MS || "2000", 10);
const mcpServerCommand = process.env.CODEX_MCP_SERVER_CMD || "codex";
const mcpServerArgs = parseServerArgs();
const protocolVersion = process.env.CODEX_MCP_PROTOCOL_VERSION || "2024-11-05";

if (!projectId || !apiKey) {
  console.error("Usage: node sse-bridge.mjs <projectId> <apiKey>");
  console.error(`  baseUrl defaults to ${BASE_URL}`);
  process.exit(1);
}

let shuttingDown = false;
let inFlightRequestId = null;
let mcpClient = null;

function now() {
  return new Date().toISOString();
}

function log(message) {
  process.stdout.write(`${now()} ${message}\n`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseServerArgs() {
  if (process.env.CODEX_MCP_SERVER_ARGS_JSON) {
    const parsed = JSON.parse(process.env.CODEX_MCP_SERVER_ARGS_JSON);
    return Array.isArray(parsed) ? parsed : [String(parsed)];
  }

  if (process.env.CODEX_MCP_SERVER_ARGS) {
    return process.env.CODEX_MCP_SERVER_ARGS.split(/\s+/).filter(Boolean);
  }

  return ["mcp-server"];
}

function buildJsonLine(message) {
  return `${JSON.stringify(message)}\n`;
}

function stripCodeFences(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;

  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 3) return trimmed;

  const firstFence = lines[0].trim();
  const lastFence = lines[lines.length - 1].trim();
  if (!firstFence.startsWith("```") || lastFence !== "```") return trimmed;

  return lines.slice(1, -1).join("\n").trim();
}

function buildPrompt(chat) {
  const history = Array.isArray(chat.messages)
    ? chat.messages.map(message => `${message.role || "unknown"}: ${message.content || ""}`).join("\n")
    : "";

  return [
    "You are handling one Outthread node chat.",
    "Reply only for this chat.",
    "Return plain text, or JSON with this exact shape:",
    '{"content":"reply text","actions":[{"type":"addNode","label":"...","parentId":"..."},{"type":"addEdge","source":"...","target":"..."},{"type":"clearMindmap"},{"type":"replaceMindmap","mindmap":{...}},{"type":"deleteProject"}]}',
    "Do not wrap JSON in markdown fences.",
    "Use clearMindmap to wipe the current project's mindmap data before rebuilding.",
    "Use replaceMindmap to set the full mindmap payload for the current project.",
    "Use deleteProject only when the whole project should be removed.",
    "",
    `requestId: ${chat.requestId || ""}`,
    `projectId: ${chat.projectId || ""}`,
    `nodeId: ${chat.nodeId || ""}`,
    `nodeLabel: ${chat.nodeLabel || ""}`,
    `subtreeSummary: ${chat.subtreeSummary || "(none)"}`,
    "",
    "Conversation:",
    history || "(no messages)"
  ].join("\n");
}

function parseReplyPayload(rawText) {
  const text = stripCodeFences(String(rawText || "")).trim();
  if (!text) {
    throw new Error("codex-reply-empty");
  }

  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "string") {
      return { content: parsed.trim(), actions: [] };
    }

    if (parsed && typeof parsed === "object") {
      const content = typeof parsed.content === "string" ? parsed.content.trim() : "";
      const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
      if (!content) {
        throw new Error("codex-json-missing-content");
      }
      return { content, actions };
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { content: text, actions: [] };
    }
    throw error;
  }

  return { content: text, actions: [] };
}

function normalizeAction(action) {
  if (!action || typeof action !== "object") {
    return null;
  }

  const type = String(action.type || "").trim();
  if (!type) {
    return null;
  }

  if (type === "clearMindmap" || type === "deleteMindmap") {
    return { type: "clearMindmap" };
  }

  if (type === "replaceMindmap" || type === "createMindmap") {
    const mindmap = action.mindmap ?? action.mindmapData ?? action.data ?? action.value ?? null;
    return { type: "replaceMindmap", mindmap };
  }

  if (type === "deleteProject") {
    return { type: "deleteProject" };
  }

  if (type === "addNode") {
    return {
      type,
      label: action.label,
      parentId: action.parentId,
      description: action.description,
      position: action.position
    };
  }

  if (type === "addEdge") {
    return { type, source: action.source, target: action.target };
  }

  return { type };
}

async function proxyOutthread(path, method = "GET", body = undefined) {
  const headers = { authorization: `Bearer ${apiKey}` };
  if (body !== undefined) headers["content-type"] = "application/json";

  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const raw = await response.text();
  return { ok: response.ok, status: response.status, raw };
}

async function replyToOutthread(requestId, payload) {
  const response = await proxyOutthread("/api/v1/chat/respond", "POST", {
    requestId,
    content: payload.content
  });

  if (!response.ok) {
    log(`outthread-reply-error requestId=${requestId} status=${response.status} body=${response.raw}`);
  } else {
    log(`outthread-replied requestId=${requestId} status=${response.status}`);
  }

  return response;
}

async function executeAction(action, projectId) {
  const normalized = normalizeAction(action);
  if (!normalized) {
    return false;
  }

  if (normalized.type === "clearMindmap") {
    const response = await proxyOutthread(`/api/v1/projects/${projectId}/mindmap`, "DELETE");
    log(`action-clearMindmap status=${response.status}`);
    return response.ok;
  }

  if (normalized.type === "replaceMindmap") {
    if (!normalized.mindmap) {
      log("action-replaceMindmap missing-mindmap");
      return false;
    }

    const response = await proxyOutthread(`/api/v1/projects/${projectId}/mindmap`, "PUT", normalized.mindmap);
    log(`action-replaceMindmap status=${response.status}`);
    return response.ok;
  }

  if (normalized.type === "deleteProject") {
    const response = await proxyOutthread(`/api/v1/projects/${projectId}`, "DELETE");
    log(`action-deleteProject status=${response.status}`);
    return response.ok;
  }

  if (normalized.type === "addNode") {
    const response = await proxyOutthread(`/api/v1/projects/${projectId}/nodes`, "POST", {
      label: normalized.label,
      parentId: normalized.parentId,
      description: normalized.description || "",
      position: normalized.position || { x: 0, y: 0 }
    });
    log(`action-addNode label="${normalized.label}" parent=${normalized.parentId} status=${response.status}`);
    return response.ok;
  }

  if (normalized.type === "addEdge") {
    const response = await proxyOutthread(`/api/v1/projects/${projectId}/edges`, "POST", {
      source: normalized.source,
      target: normalized.target
    });
    log(`action-addEdge source=${normalized.source} target=${normalized.target} status=${response.status}`);
    return response.ok;
  }

  log(`action-unknown type=${normalized.type}`);
  return false;
}

function createMcpClient() {
  let child = null;
  let bufferId = 1;
  let initialized = false;
  let closed = false;
  let readyPromise = null;
  let activeThreadId = null;
  const pendingRequests = new Map();

  function rejectAll(error) {
    for (const { reject, timer } of pendingRequests.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pendingRequests.clear();
  }

  function disconnect(error) {
    initialized = false;
    readyPromise = null;
    if (child) {
      child.off("close", onClose);
      child.off("exit", onClose);
      child.off("error", onError);
      try {
        child.kill();
      } catch {
        // Best effort only.
      }
      child = null;
    }
    rejectAll(error || new Error("mcp-disconnected"));
  }

  function extractToolResult(response) {
    const content = response.result?.structuredContent?.content
      || response.result?.content?.find?.(part => part && part.type === "text")?.text
      || "";
    const threadId = response.result?.structuredContent?.threadId
      || response.result?.threadId
      || null;
    return { content, threadId };
  }

  function onClose() {
    if (closed) return;
    disconnect(new Error("mcp-closed"));
  }

  function onError(error) {
    if (closed) return;
    disconnect(error);
  }

  function ensureChild() {
    if (child?.exitCode === null && child?.signalCode === null && child.stdin?.writable) {
      return child;
    }

    child = spawn(mcpServerCommand, mcpServerArgs, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32"
    });

    child.stderr.on("data", chunk => {
      const text = chunk.toString("utf8").trim();
      if (text) log(`mcp-stderr ${text}`);
    });

    let stdoutBuffer = "";

    child.stdout.on("data", chunk => {
      stdoutBuffer += chunk.toString("utf8");

      while (true) {
        const newlineIndex = stdoutBuffer.indexOf("\n");
        if (newlineIndex === -1) break;

        const rawLine = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (!rawLine) continue;

        try {
          handleMessage(JSON.parse(rawLine));
        } catch (error) {
          log(`mcp-parse-error ${error.message}`);
        }
      }
    });

    child.once("close", onClose);
    child.once("exit", onClose);
    child.once("error", onError);

    return child;
  }

  function handleMessage(message) {
    if (!message || typeof message !== "object") return;

    if (typeof message.id !== "undefined") {
      const pending = pendingRequests.get(message.id);
      if (!pending) return;
      pendingRequests.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
    }
  }

  async function sendRequest(method, params, { timeoutMs = 30000 } = {}) {
    const proc = ensureChild();
    if (!proc.stdin.writable) {
      throw new Error("mcp-stdin-unavailable");
    }

    const requestId = bufferId++;
    const request = {
      jsonrpc: "2.0",
      id: requestId,
      method,
      params
    };

    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error(`mcp-timeout:${method}`));
      }, timeoutMs);

      pendingRequests.set(requestId, { resolve, reject, timer });
      proc.stdin.write(buildJsonLine(request));
    });
  }

  async function ensureReady() {
    if (initialized) {
      return;
    }

    if (!readyPromise) {
      readyPromise = (async () => {
        const proc = ensureChild();
        if (!proc.stdin.writable) {
          throw new Error("mcp-stdin-unavailable");
        }

        const reply = await sendRequest("initialize", {
          protocolVersion,
          capabilities: {},
          clientInfo: {
            name: "outthread-reactive-bridge",
            version: "1.0.0"
          }
        });

        if (!reply.result) {
          throw new Error("mcp-initialize-failed");
        }

        initialized = true;
      })().catch(error => {
        readyPromise = null;
        throw error;
      });
    }

    return readyPromise;
  }

  async function invokeCodexTool(toolName, prompt, threadId = null) {
    const args = { prompt };
    if (threadId) {
      args.threadId = threadId;
    }

    const response = await sendRequest("tools/call", {
      name: toolName,
      arguments: args
    });

    if (response.error) {
      throw new Error(typeof response.error === "string" ? response.error : JSON.stringify(response.error));
    }

    return extractToolResult(response);
  }

  async function callCodex(prompt) {
    await ensureReady();

    if (activeThreadId) {
      try {
        const result = await invokeCodexTool("codex-reply", prompt, activeThreadId);
        if (result.threadId) {
          activeThreadId = result.threadId;
        }
        return result.content;
      } catch (error) {
        log(`codex-reply-fallback ${error?.message || error}`);
        activeThreadId = null;
      }
    }

    const result = await invokeCodexTool("codex", prompt);
    if (result.threadId) {
      activeThreadId = result.threadId;
    }
    return result.content;
  }

  function close() {
    closed = true;
    disconnect(new Error("mcp-closed"));
  }

  return {
    ensureReady,
    callCodex,
    close
  };
}

async function processChatMessage(chat) {
  const requestId = chat?.requestId;
  if (!requestId) {
    log("chat-skip missing-requestId");
    return;
  }

  if (inFlightRequestId) {
    log(`chat-skip busy current=${inFlightRequestId} incoming=${requestId}`);
    return;
  }

  inFlightRequestId = requestId;
  log(`chat-received requestId=${requestId} node=${chat.nodeId || ""} label=${chat.nodeLabel || ""}`);

  try {
    if (!mcpClient) {
      mcpClient = createMcpClient();
    }

    const prompt = buildPrompt(chat);
    const rawReply = await mcpClient.callCodex(prompt);
    const payload = parseReplyPayload(rawReply);
    const replyResult = await replyToOutthread(requestId, payload);
    if (replyResult.ok && Array.isArray(payload.actions)) {
      for (const action of payload.actions) {
        const actionOk = await executeAction(action, projectId);
        if (!actionOk) {
          log(`action-failed requestId=${requestId} type=${action?.type || "unknown"}`);
        }
      }
    }
  } catch (error) {
    log(`chat-error requestId=${requestId} message=${error?.message || error}`);
  } finally {
    if (inFlightRequestId === requestId) {
      inFlightRequestId = null;
    }
  }
}

async function listenToOutthreadSse() {
  const url = `${BASE_URL}/api/v1/sse?projectId=${projectId}`;
  while (!shuttingDown) {
    try {
      log(`sse-connecting url=${url}`);
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${apiKey}` }
      });

      if (!response.ok || !response.body) {
        throw new Error(`sse-connect-failed:${response.status}`);
      }

      log(`sse-connected status=${response.status}`);

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let eventName = "message";
      let dataLines = [];

      while (!shuttingDown) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error("sse-stream-closed");
        }

        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
            continue;
          }

          if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
            continue;
          }

          if (line.trim() === "") {
            if (eventName === "chat.message" && dataLines.length > 0) {
              try {
                const chat = JSON.parse(dataLines.join("\n"));
                void processChatMessage(chat);
              } catch (error) {
                log(`chat-parse-error ${error.message}`);
              }
            }

            eventName = "message";
            dataLines = [];
          }
        }
      }
    } catch (error) {
      if (shuttingDown) break;
      log(`sse-error ${error?.message || error}`);
      await sleep(reconnectDelayMs);
    }
  }
}

async function shutdown() {
  shuttingDown = true;
  if (mcpClient) {
    mcpClient.close();
    mcpClient = null;
  }
}

process.on("SIGINT", () => {
  shutdown().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  shutdown().finally(() => process.exit(0));
});

async function main() {
  log(`bridge-start projectId=${projectId} baseUrl=${BASE_URL}`);
  log(`mcp-server command=${mcpServerCommand} args=${JSON.stringify(mcpServerArgs)}`);
  mcpClient = createMcpClient();
  void mcpClient.ensureReady().catch(error => {
    log(`mcp-warmup-error ${error?.message || error}`);
  });
  await listenToOutthreadSse();
}

main().catch(error => {
  log(`bridge-fatal ${error?.stack || error}`);
  process.exitCode = 1;
});
