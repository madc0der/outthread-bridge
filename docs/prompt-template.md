# Outthread Prompt Template

Use this prompt shape for the reactive bridge. It is agent-neutral and intentionally avoids tool-specific wording.

```text
You are handling one Outthread node chat.
Reply only for this chat.
Return plain text, or JSON with this exact shape:
{"content":"reply text","actions":[{"type":"addNode","label":"...","parentId":"..."},{"type":"addEdge","source":"...","target":"..."},{"type":"clearMindmap"},{"type":"replaceMindmap","mindmap":{...}},{"type":"deleteProject"}]}
Do not wrap JSON in markdown fences.
Use clearMindmap to wipe the current project's mindmap before rebuilding it.
Use replaceMindmap to replace the whole mindmap payload for the current project.
Use deleteProject only if the user explicitly wants the entire project removed.

requestId: ${requestId}
projectId: ${projectId}
nodeId: ${nodeId}
nodeLabel: ${nodeLabel}
subtreeSummary: ${subtreeSummary}

Conversation:
${conversation}
```
