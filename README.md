# Outthread Bridge Pack

This repository contains a reusable reactive Outthread bridge pack. The generic layer describes the bridge contract, operator guidance, and prompt template; concrete adapters live beside it and provide the tool- or environment-specific implementation.

## Installation prompt

Use this prompt when installing or enabling the pack from the GitHub repository `madc0der/outthread-bridge`:

> Install from the GitHub repository `madc0der/outthread-bridge` and use it as the Outthread Bridge pack. Read the generic contract, prompt template, and operator guidance first, then choose the adapter that matches the tool or environment you are working in.

## What this pack contains

- `sse-bridge.mjs`: the reactive bridge runtime
- `SKILL.md`: agent-neutral operator guidance
- `docs/bridge-contract.md`: generic reply and action contract
- `docs/prompt-template.md`: generic prompt template
- `adapters/codex.md`: adapter example and runtime notes for Codex
- `codex-dispatcher.mjs`: separate queued adapter example

## Architecture

The bridge is long-lived and reactive:

- connects to Outthread SSE
- reacts immediately to each `chat.message`
- forwards each chat through the selected adapter
- posts the reply back to Outthread
- keeps only a minimal in-memory in-flight guard

There is no local queue, backlog, or persisted pending state in the reactive path.

## Runtime behavior

The runtime listens to live Outthread events, builds one prompt per incoming chat, sends that prompt through the adapter layer, and posts the reply back. If the SSE connection drops, the bridge reconnects automatically and waits for the next message.

## Generic contract

See [`docs/bridge-contract.md`](./docs/bridge-contract.md) for the reply shape and action handling contract.

## Prompt template

See [`docs/prompt-template.md`](./docs/prompt-template.md) for the agent-neutral prompt template.

## Operator guidance

See [`SKILL.md`](./SKILL.md) for the agent-facing operating rules.

## Adapter selection

Choose an adapter that matches the tool or environment you are working in. If you need a concrete example, inspect the available adapters, such as Codex, and produce the equivalent implementation for the tool or environment you are working in.

## Manual verification

1. Start the bridge.
2. Send one real chat message in Outthread.
3. Confirm the bridge logs `chat-received` and `outthread-replied`.
4. Drop the SSE connection and confirm the bridge logs a reconnect and resumes listening.
5. Confirm there is no local queue file or replay state to inspect.

## Notes

- Never invent `projectId` or `apiKey`.
- Use the bridge `/api/*` proxy instead of calling Outthread directly from adapters.
- Do not log or commit API keys.
