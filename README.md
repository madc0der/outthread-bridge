# Outthread Bridge

Control mindmaps at https://outthread.xyz from any AI agent.

## Quick start (copy-paste to your agent)

> **Outthread Bridge** — control mindmaps at https://outthread.xyz
>
> 1. Install: `git clone https://github.com/madc0der/outthread-bridge.git && cd outthread-bridge`
> 2. **Existing project**: ask user for `apiKey` + URL like `https://outthread.xyz/projects/<id>` (extract `projectId`). **New project**: ask user for `apiKey` + topic, then `POST /api/v1/projects` with `{ title }`, share the URL.
> 3. Start: `node sse-bridge.mjs <projectId> <apiKey>`
> 4. Once running: poll `GET /health` for pending chats, reply via `POST /reply { requestId, content }`, add nodes via `POST /api/v1/projects/:id/nodes { label, parentId }`.
> 5. Never invent `projectId` or `apiKey`. See `SKILL.md` for full rules.

---

## Prerequisites

- Node.js 18+ (`node --version`)
- An Outthread API key (starts with `sk-...`)
- A project ID or the will to create one

## Setup

```bash
git clone https://github.com/madc0der/outthread-bridge.git
cd outthread-bridge
```

## Scenarios

### Scenario A: Existing project

The user provides their API key and either:

- A project URL like `https://outthread.xyz/projects/cmpydc17f007401pcejdrad8x`
- Or just the `projectId` directly

If given a URL, extract `projectId` as the path segment after `/projects/`.

```
https://outthread.xyz/projects/cmpydc17f007401pcejdrad8x
                               └──────────────────────────┘
                                       projectId
```

Start the bridge:

```bash
node sse-bridge.mjs <projectId> <apiKey>
```

You can optionally fetch the current diagram to understand context:

```bash
curl http://127.0.0.1:3999/api/v1/projects/<projectId>
```

### Scenario B: New project

The user wants a mindmap created for a topic (e.g. "create a mindmap of our conversation about the marketing campaign").

1. Ask the user for their API key and the topic/title
2. Create the project:

```bash
curl -X POST http://127.0.0.1:3999/api/v1/projects \
  -H "Content-Type: application/json" \
  -d '{"title": "Marketing campaign for VR game"}'
```

3. Present the URL to the user: `https://outthread.xyz/projects/<newProjectId>`
4. Start the bridge with the new project ID

```bash
node sse-bridge.mjs <newProjectId> <apiKey>
```

5. Build the mindmap by adding nodes:

```bash
curl -X POST http://127.0.0.1:3999/api/v1/projects/<projectId>/nodes \
  -H "Content-Type: application/json" \
  -d '{"label": "Root idea", "parentId": "root"}'
```

6. Ask follow-up questions to expand the map further.

## Bridge endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Bridge status, pending chat count, SSE client count |
| `/events` | GET | SSE stream for real-time `chat.message` events |
| `/reply` | POST | Reply to a pending chat: `{ requestId, content, actions? }` |
| `/api/*` | ANY | Proxy to `https://outthread.xyz/api/*` (authenticated) |

## Receiving chat messages (two approaches)

### Approach A: Poll `/health` (simplest)

Poll every 1–2 seconds — it's localhost, negligible cost:

```python
import time, requests

while True:
  h = requests.get("http://127.0.0.1:3999/health").json()
  if h["pendingChats"] > 0:
    # bridge buffers full payloads — send requestId to your LLM, get reply
    ...
    requests.post("http://127.0.0.1:3999/reply",
      json={"requestId": "...", "content": "reply text"})
  time.sleep(1)
```

The `/health` response includes `pendingChats` count. The full payloads live in the bridge buffer — you only need the `requestId` to reply.

### Approach B: SSE `/events` (realtime, no polling)

Connect once and stream events as they arrive:

```python
import json, requests
from sseclient import SSEClient

for event in SSEClient("http://127.0.0.1:3999/events"):
  if event.event == "chat.message":
    payload = json.loads(event.data)
    # payload contains requestId, nodeId, nodeLabel, messages
    ...
    requests.post("http://127.0.0.1:3999/reply",
      json={"requestId": payload["requestId"], "content": "reply text"})
```

Requires a persistent connection. Best for agents that run as long-lived services.

## Notes

- The bridge connects to the Outthread SSE stream and buffers `chat.message` events. Poll `/health` or watch `/events` to receive them.
- All `/api/*` requests are proxied to `https://outthread.xyz` with the API key — you never need to pass `Authorization` headers.
- Do not expose the API key in logs, commits, or file names.

### actions format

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

## Stopping the bridge

```bash
# Find the PID
Get-Process -Name node | Where-Object { $_.CommandLine -match "sse-bridge" }

# Kill it
Stop-Process -Id <pid>
```

Or just close the terminal.
