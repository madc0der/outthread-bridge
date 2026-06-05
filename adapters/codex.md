# Codex Adapter

This adapter layer preserves the current Codex-backed runtime while keeping the generic bridge docs agent-neutral.

## Runtime notes

- Uses `codex mcp-server` as the model/tool runtime.
- Reuses a warm child process for the reactive path.
- Reuses a Codex thread with `codex-reply` after the first turn.
- Falls back to the base `codex` tool when thread reuse is not available.

## Codex-specific environment

- `CODEX_MCP_SERVER_CMD`
- `CODEX_MCP_SERVER_ARGS_JSON`
- `CODEX_MCP_SERVER_ARGS`
- `CODEX_MCP_PROTOCOL_VERSION`

## Separate queued adapter

`codex-dispatcher.mjs` remains as the separate queued Codex adapter example for the local IPC pipe path. It is intentionally distinct from the reactive bridge and does not change the generic contract.
