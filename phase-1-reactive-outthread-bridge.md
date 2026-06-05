# Phase 1: Purely Reactive Outthread Bridge

**Status:** completed

**Implemented summary:** The bridge now listens to Outthread SSE, reuses one warm Codex MCP child, reuses a Codex thread with `codex-reply` after the first turn, and executes returned `addNode` / `addEdge` actions against Outthread after sending the reply.

**Verified:** live against project `cmpydc17f007401pcejdrad8x` with real `chat.message` events, real Outthread replies, and action execution logging.

**Goal:** Make the bridge listen to Outthread SSE and immediately hand each incoming chat to `codex mcp-server`, then send the reply back to Outthread. Do not add a local queue or backlog.

**Why this phase exists:**  
Outthread already persists chats. The bridge only needs to react to live SSE events, forward them to Codex, and post the result back. If the connection drops or the browser closes, the bridge should simply reconnect and wait for the next message.

**Target outcome:**  
A single incoming chat message causes one Codex request and one Outthread reply, with no polling and no persisted queue on the bridge side.

---

## What the implementation must do

1. Keep the bridge running as a long-lived local process.
2. Subscribe to Outthread SSE.
3. On each incoming `chat.message`, send one request to `codex mcp-server`.
4. Read one reply from Codex.
5. Send the reply back to Outthread as text or actions.
6. Reconnect on SSE interruption and continue waiting for the next message.

---

## Minimal state allowed

Only transient in-memory protection is allowed:

- `inFlightRequestId` or equivalent
- a guard to avoid double-processing one active message

No local persistence, queue file, backlog replay, or retry queue is needed.

---

## What counts as pass

- A real SSE event reaches the bridge.
- The bridge immediately calls `codex mcp-server`.
- The bridge receives a reply and sends it back to Outthread.
- The bridge does not poll for chats.
- If SSE disconnects, the bridge reconnects and waits for the next message.

---

## What counts as fail

- The bridge depends on a local queue or pending file.
- The bridge polls Outthread for messages.
- A message is ignored while SSE is healthy.
- A disconnect crashes the process instead of reconnecting.

---

## Suggested implementation shape

- Keep the SSE listener and Codex dispatch in one small bridge module if that stays readable.
- If the reply path is easier to reason about separately, factor a tiny Outthread API client out of the bridge.
- Prefer the smallest change that proves the reactive loop end to end.

---

## Prompt for a new chat

Use this prompt in the next chat:

> Implement Phase 1 only: make the Outthread bridge purely reactive. Work in `work/outthread-bridge` and inspect the current bridge implementation first. Keep the bridge as a long-lived local process that subscribes to Outthread SSE, reacts immediately to each `chat.message`, sends the message directly to `codex mcp-server`, receives one reply, and sends the reply back to Outthread. Do not add any local queue, backlog, or persisted pending state. Use only minimal in-memory protection to avoid double-processing one in-flight message. If SSE disconnects, reconnect and wait for the next message. After implementing, verify with a minimal end-to-end test or manual check and report exactly what changed, what was verified, and any remaining risks.

---

## Phase 1 success criteria

- The bridge is event-driven only.
- No local queue or persisted backlog exists.
- A live SSE message immediately triggers Codex handling.
- A successful reply reaches Outthread.
- SSE reconnect behavior is stable and does not require manual intervention.
