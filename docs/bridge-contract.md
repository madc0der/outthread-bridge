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
    { "type": "addEdge", "source": "child-a-id", "target": "child-b-id" },
    { "type": "clearMindmap" },
    { "type": "replaceMindmap", "mindmap": { "...": "..." } },
    { "type": "deleteProject" }
  ]
}
```

## Rules

- `content` is required.
- `actions` is optional.
- If `actions` are present, the bridge sends the reply first and then executes the actions against Outthread.
- `clearMindmap` maps to `DELETE /projects/{id}/mindmap`.
- `deleteMindmap` is accepted as an alias for `clearMindmap`.
- `replaceMindmap` maps to `PUT /projects/{id}/mindmap` and should carry the full replacement mindmap payload.
- `createMindmap` is accepted as an alias for `replaceMindmap`.
- `deleteProject` maps to `DELETE /projects/{id}`.
- Do not wrap JSON replies in markdown fences.
- Keep replies scoped to the single incoming chat.
