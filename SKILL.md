---
name: outthread-bridge
description: Use when an agent needs to control mindmaps at https://outthread.xyz — create projects, add nodes/edges, respond to node chats via the SSE bridge.
---

# Outthread Bridge

Use this skill to operate mindmaps on https://outthread.xyz from any agent. The bridge relays SSE events and proxies API calls locally.

## Rules

- Never invent a `projectId` or `apiKey`. Ask the user.
- If the user shares a URL like `https://outthread.xyz/projects/<id>`, extract the `projectId` from it.
- If the user has no `projectId`, offer to create a new project by calling `POST /api/v1/projects` with `{ title }`.
- Present the new project URL (`https://outthread.xyz/projects/<id>`) to the user after creation.
- Do not send fake chat messages to test the bridge — only respond to real `chat.message` events.
- Prefer `POST /api/v1/projects/:id/nodes` with `parentId` over `PUT /mindmap` to add nodes.
- The `/api/*` proxy on the bridge forwards all requests to `https://outthread.xyz` — use it instead of calling the API directly.

## Workflow

### Starting the bridge

```bash
git clone https://github.com/madc0der/outthread-bridge.git
cd outthread-bridge
node sse-bridge.mjs <projectId> <apiKey> [bridgePort]
```

Default bridge port is `3999`. The bridge:
- Connects to the Outthread SSE stream for live `chat.message` events
- Exposes `GET /health`, `GET /events`, `POST /reply`, and `/api/*` proxy

### Receiving and replying to chat messages

The bridge buffers incoming node chats internally. Two approaches:

**Approach A: Poll `/health` (simplest, fits any agent)**

Poll every 1–2 seconds. The health endpoint returns `pendingChats` count — you only need the `requestId` from the buffer to reply.

```
loop:
  GET /health → sees pendingChats = 1
  POST /reply { requestId, content }
  sleep 1s
```

**Approach B: SSE `/events` (realtime, no polling)**

Connect once via `GET /events` and stream `chat.message` events. Requires a persistent connection.

```
connect GET /events
read stream → on chat.message → POST /reply { requestId, content }
```

**Reply format:**

```json
{ "requestId": "...", "content": "reply text" }
```

**With diagram mutations:**

```json
{
  "requestId": "...",
  "content": "I added two child nodes.",
  "actions": [
    { "type": "addNode", "label": "Child A", "parentId": "root" },
    { "type": "addNode", "label": "Child B", "parentId": "root" },
    { "type": "addEdge", "source": "child-a-id", "target": "child-b-id" }
  ]
}
```

### Mutating the diagram

All API calls go through the bridge proxy at `/api/v1/...`:

```bash
# Add a child node
curl -X POST http://127.0.0.1:3999/api/v1/projects/<projectId>/nodes \
  -H "Content-Type: application/json" \
  -d '{"label":"Child node","parentId":"root"}'

# Add an edge
curl -X POST http://127.0.0.1:3999/api/v1/projects/<projectId>/edges \
  -H "Content-Type: application/json" \
  -d '{"source":"root","target":"child-id"}'

# Get project/mindmap data
curl http://127.0.0.1:3999/api/v1/projects/<projectId>
```

### Project creation (new mindmap)

```bash
curl -X POST http://127.0.0.1:3999/api/v1/projects \
  -H "Content-Type: application/json" \
  -d '{"title":"Project title"}'
```

Returns the new `projectId`. Share the URL `https://outthread.xyz/projects/<id>` with the user.


