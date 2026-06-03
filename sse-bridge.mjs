import fs from "node:fs";
import http from "node:http";

const BASE_URL = "https://outthread.xyz";

const [projectId, apiKey, bridgePort = "3999"] = process.argv.slice(2);
const pidFile = `${process.env.TEMP || "."}\\sse-bridge-${projectId}.pid`;
const logFile = `${process.env.TEMP || "."}\\sse-bridge-${projectId}.log`;

if (!projectId || !apiKey) {
  console.error("Usage: node sse-bridge.mjs <projectId> <apiKey> [bridgePort]");
  console.error("  baseUrl is hardcoded to " + BASE_URL);
  process.exit(1);
}

let pendingChats = [];
let sseClients = [];

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(logFile, line + "\n");
}

function savePid() {
  fs.writeFileSync(pidFile, String(process.pid));
}

function broadcastEvent(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try { client.write(msg); } catch (e) { /* ignore */ }
  }
}

async function replyToWebapp(requestId, content) {
  try {
    const res = await fetch(`${BASE_URL}/api/v1/chat/respond`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId, content })
    });
    const text = await res.text();
    if (!res.ok) log(`respond-error requestId=${requestId} status=${res.status} body=${text}`);
    else log(`responded requestId=${requestId} status=${res.status}`);
    return res.ok;
  } catch (err) {
    log(`respond-fetch-error ${err.message}`);
    return false;
  }
}

async function executeAction(action) {
  if (action.type === "addNode") {
    const res = await fetch(`${BASE_URL}/api/v1/projects/${projectId}/nodes`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ label: action.label, parentId: action.parentId, description: action.description || "", position: action.position || { x: 0, y: 0 } })
    });
    const text = await res.text();
    log(`action-addNode label="${action.label}" parent=${action.parentId} status=${res.status}`);
    return res.ok ? JSON.parse(text) : null;
  }
  if (action.type === "addEdge") {
    const res = await fetch(`${BASE_URL}/api/v1/projects/${projectId}/edges`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ source: action.source, target: action.target })
    });
    const text = await res.text();
    log(`action-addEdge source=${action.source} target=${action.target} status=${res.status}`);
    return res.ok;
  }
  log(`action-unknown type=${action.type}`);
  return false;
}

function handleIncomingChat(payload) {
  pendingChats.push(payload);
  log(`incoming requestId=${payload.requestId} node=${payload.nodeId} label=${payload.nodeLabel}`);
  broadcastEvent("chat.message", payload);
}

async function handleReply(requestId, reply) {
  const idx = pendingChats.findIndex(c => c.requestId === requestId);
  if (idx === -1) { log(`reply-unknown requestId=${requestId}`); return false; }
  pendingChats.splice(idx, 1);
  if (reply.actions) {
    for (const action of reply.actions) await executeAction(action);
  }
  if (reply.content) return replyToWebapp(requestId, reply.content);
  return true;
}

function startHttpServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${bridgePort}`);
    const path = url.pathname;

    if (path === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, projectId, pendingChats: pendingChats.length, sseClients: sseClients.length }));
      return;
    }

    if (path === "/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "Access-Control-Allow-Origin": "*"
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ projectId })}\n\n`);
      sseClients.push(res);
      req.on("close", () => { sseClients = sseClients.filter(c => c !== res); log("sse-client-disconnected"); });
      log("sse-client-connected");
      return;
    }

    if (path === "/reply" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => body += chunk);
      req.on("end", async () => {
        try {
          const data = JSON.parse(body);
          if (!data.requestId) { res.writeHead(400); res.end('{"error":"missing requestId"}'); return; }
          const ok = await handleReply(data.requestId, data);
          res.writeHead(ok ? 200 : 404);
          res.end(JSON.stringify({ ok }));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (path.startsWith("/api/") && req.method !== "GET") {
      let body = "";
      req.on("data", chunk => body += chunk);
      req.on("end", async () => {
        try {
          const targetUrl = `${BASE_URL}${path}`;
          const headers = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
          const fetchRes = await fetch(targetUrl, { method: req.method, headers, body: body || undefined });
          const text = await fetchRes.text();
          res.writeHead(fetchRes.status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
          res.end(text);
        } catch (e) {
          res.writeHead(502);
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (path.startsWith("/api/") && req.method === "GET") {
      const targetUrl = `${BASE_URL}${path}`;
      fetch(targetUrl, { headers: { authorization: `Bearer ${apiKey}` } })
        .then(fetchRes => fetchRes.text())
        .then(text => { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(text); })
        .catch(e => { res.writeHead(502); res.end(JSON.stringify({ error: e.message })); });
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: "not found", paths: ["GET /health", "GET /events", "POST /reply", "POST /api/*"] }));
  });

  const port = parseInt(bridgePort);
  server.listen(port, "127.0.0.1", () => log(`http-server listening on http://127.0.0.1:${port}`));
  return server;
}

async function listenWebapp() {
  log(`connecting to webapp project=${projectId}`);
  const res = await fetch(`${BASE_URL}/api/v1/sse?projectId=${projectId}`, {
    headers: { authorization: `Bearer ${apiKey}` }
  });
  log(`webapp-sse status=${res.status}`);
  if (!res.ok || !res.body) throw new Error(`SSE connection failed: ${res.status}`);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let eventName = "message";
  let dataLines = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) throw new Error("Webapp SSE stream closed");

    buffer += value;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      else if (line.trim() === "") {
        if (eventName === "chat.message" && dataLines.length) {
          handleIncomingChat(JSON.parse(dataLines.join("\n")));
        } else if (eventName === "connected") {
          log(`webapp-connected ${dataLines.join(" ")}`);
        } else if (eventName === "graph.node.added") {
          log(`graph.node.added ${dataLines.join(" ")}`);
        }
        eventName = "message";
        dataLines = [];
      }
    }
  }
}

async function main() {
  savePid();
  log(`bridge starting projectId=${projectId} bridgePort=${bridgePort}`);
  startHttpServer();
  while (true) {
    try { await listenWebapp(); }
    catch (err) { log(`webapp-sse-error ${err?.stack || err}`); await new Promise(r => setTimeout(r, 2000)); }
  }
}

main();
