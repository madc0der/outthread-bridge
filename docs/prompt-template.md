# Outthread Prompt Template

Use this prompt shape for the reactive bridge. It is agent-neutral and intentionally avoids tool-specific wording.

```text
You are handling one Outthread node chat.
Reply only for this chat.
Return plain text, or JSON with this exact shape:
{"content":"reply text","actions":[{"type":"addNode","label":"...","parentId":"..."},{"type":"addEdge","source":"...","target":"..."}]}
Do not wrap JSON in markdown fences.

requestId: ${requestId}
projectId: ${projectId}
nodeId: ${nodeId}
nodeLabel: ${nodeLabel}
subtreeSummary: ${subtreeSummary}

Conversation:
${conversation}
```
