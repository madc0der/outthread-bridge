# Phase 2: Split Generic Pack From Codex Adapter

**Status:** completed

**Implemented summary:** The generic bridge contract now lives in `docs/bridge-contract.md`, the agent-neutral prompt lives in `docs/prompt-template.md`, the operator guidance lives in `SKILL.md`, and Codex-specific runtime notes live in `adapters/codex.md`. The reactive bridge runtime itself was left unchanged.

**Goal:** Turn the current reactive bridge into a reusable Outthread pack with a generic core and a Codex-specific adapter.

**What to do:**  
1. Extract the generic bridge contract, reply/action format, and operator guidance into agent-neutral docs.
2. Keep Codex-specific prompting and reply parsing in a separate adapter layer.
3. Make the generic docs describe adapter selection as a pattern: inspect available adapters, such as Codex, and produce the equivalent implementation for the current tool or environment.

**How we verify:**  
- Read the generic docs and confirm they do not assume Codex.
- Read the Codex adapter docs and confirm they still map cleanly onto the generic contract.
- Confirm the existing reactive behavior is unchanged and the bridge file still parses.

**Success criteria:**  
- A new agent can use the generic pack without reading Codex-only instructions.
- Codex remains a concrete adapter example, not the only supported shape.
- The current bridge behavior still works after the split.

**Validation steps:**  
1. Inspect the generic skill/prompt/docs and check for Codex-specific wording.
2. Inspect the Codex adapter docs and verify they still fit the generic contract.
3. Run the existing reactive flow once and confirm no behavior changed.
4. If any docs still assume Codex, move that wording into the adapter-specific layer.

**Prompt for the next chat:**  
> Implement Phase 2 only: split the current reactive Outthread bridge into a generic reusable pack and a Codex-specific adapter. Work in `work/outthread-bridge` and inspect the existing skill, README, and reactive bridge first. Keep the runtime behavior unchanged. Extract the generic contract, operator guidance, and prompt into agent-neutral docs, and move Codex-specific wording into the adapter layer. Use the wording “inspect the available adapters, such as Codex, and produce the equivalent implementation for the tool or environment you are working in.” After implementing, validate that the generic docs no longer assume Codex and that the current reactive flow still works.
