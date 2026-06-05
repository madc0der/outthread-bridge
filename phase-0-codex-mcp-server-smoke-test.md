# Phase 0: `codex mcp-server` Headless Smoke Test

**Goal:** Prove that `codex mcp-server` can start headless, speak stdio, accept one request, and return one validated reply from a standalone script.

**Why this phase exists:**  
We want to replace the broken IPC path with a transport that is actually usable for the bridge. This phase is a pure transport check and must not depend on Outthread.

**Target outcome:**  
A script starts `codex mcp-server`, waits briefly for startup, sends a request, prints the reply, validates that the reply is not an error, and exits `0`.

**Status:** Completed. The harness now uses newline-delimited JSON-RPC over stdio, prints the validated reply, and shuts the child process down cleanly on success or failure.

---

## What the test harness must do

1. Start `codex mcp-server` as a child process in headless mode.
2. Wait for startup readiness.
3. Send one request over stdio.
4. Read one reply from the server.
5. Validate the reply.
6. Print the reply for inspection.
7. Exit with success only if the reply is valid.

---

## Recommended validation rule

Use one of these validations:

- JSON reply contains a non-empty `content` field.
- Or reply matches a known success phrase or schema chosen before the run.

Prefer JSON validation if the server returns structured output. If the server only returns text, validate that it is non-empty and does not contain an error marker.

---

## What counts as pass

- Server starts without manual interaction.
- Request is delivered over stdio.
- Reply arrives within the test timeout.
- Reply is valid by the chosen rule.
- Script prints the reply and exits cleanly.

---

## What counts as fail

- Server never starts.
- Request cannot be delivered.
- Reply is empty, malformed, or an error.
- Harness times out.
- Process exits unexpectedly.

---

## Suggested implementation shape

- A single Node script is enough for the first pass.
- The script should own process startup, request sending, reply parsing, validation, and teardown.
- Keep the harness independent from Outthread code so it can be run in a clean chat.

---

## How to hand this to a new chat

Use this prompt in the next chat:

> Please implement Phase 0 only: create a standalone Node smoke-test harness that starts `codex mcp-server` headless, waits 2-5 seconds or until ready, sends one request over stdio, receives one reply, validates that the reply is not an error, prints the reply, and exits `0` on success. Do not touch Outthread code yet. First inspect the existing repo and choose the smallest viable script location. Then implement and verify the test end-to-end.

---

## Phase 0 success criteria

- The harness can be run independently from the rest of the bridge.
- The harness confirms that `codex mcp-server` is usable in headless stdio mode.
- The result is strong enough to decide whether the later bridge should use `codex mcp-server` as its Codex transport.

**Result:** Verified complete in this session.
