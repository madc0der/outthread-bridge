---
name: outthread-bridge
description: Use when an agent needs to control mindmaps at https://outthread.xyz - create projects, add nodes or edges, and respond to node chats through the local bridge.
---

# Outthread Bridge

Use this skill to operate mindmaps on https://outthread.xyz from any agent. The bridge relays SSE events, reacts immediately to each chat, and posts the reply back without any local queue or persisted pending state.

## Rules

- Never invent a `projectId` or `apiKey`. Ask the user.
- If the user shares a URL like `https://outthread.xyz/projects/<id>`, extract the `projectId` from it.
- If the user has no `projectId`, offer to create a new project with `POST /api/v1/projects`.
- Present the project URL `https://outthread.xyz/projects/<id>` after creation.
- Do not send fake node chats just to test the system.
- Prefer `POST /api/v1/projects/:id/nodes` with `parentId` for node creation.
- Let the reactive bridge handle chat replies; use the Outthread API directly only for non-chat operations such as project creation or node edits outside the bridge flow.
- When choosing an implementation, inspect the available adapters, such as Codex, and produce the equivalent implementation for the tool or environment you are working in.

## Start the bridge

```bash
node sse-bridge.mjs <projectId> <apiKey>
```

The bridge:

- connects to the Outthread SSE stream
- reacts to `chat.message` events
- forwards each chat through the selected adapter
- posts the reply back to Outthread
- keeps only minimal in-memory in-flight protection

The bridge does not expose queue endpoints and does not persist pending state.

## Contract

See [`docs/bridge-contract.md`](./docs/bridge-contract.md) for the generic reply contract.

## Prompt

See [`docs/prompt-template.md`](./docs/prompt-template.md) for the agent-neutral prompt template.

## Adapter layer

See [`adapters/codex.md`](./adapters/codex.md) for the Codex-specific runtime notes and the separate queued adapter example.

## Legacy queued dispatcher

See [`adapters/codex.md`](./adapters/codex.md) for the separate queued adapter example.

## Project creation

```bash
curl -X POST https://outthread.xyz/api/v1/projects \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-..." \
  -d '{"title":"Project title"}'
```

Share the returned URL `https://outthread.xyz/projects/<id>` with the user.
