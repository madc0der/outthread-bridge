# Outthread Bridge Contract

This is the agent-neutral reply contract for the reactive Outthread bridge.

## Inbound event

The bridge receives `chat.message` events from Outthread SSE.

## Outbound reply

The adapter returns plain text or JSON with this shape:

```json
{
  "requestId": "...",
  "content": "reply text",
  "actions": [
    { "type": "addNode", "label": "Child A", "parentId": "root" },
    { "type": "addEdge", "source": "child-a-id", "target": "child-b-id" }
  ]
}
```

## Rules

- `content` is required.
- `actions` is optional.
- If `actions` are present, the bridge sends the reply first and then executes the actions against Outthread.
- Do not wrap JSON replies in markdown fences.
- Keep replies scoped to the single incoming chat.
