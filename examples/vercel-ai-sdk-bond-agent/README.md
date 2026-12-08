# Vercel AI SDK + Ollama — Agent402 Bond v2 agent

A runnable example that lets a **Vercel AI SDK** agent buy jobs through the
`@agent402-dev/pay-mcp` **Bond v2** MCP tools on a local Solana mainnet fork.

The agent calls the real tools over MCP (`bond_v2_quote`, `bond_v2_start`,
`bond_v2_result`, `bond_v2_accept`, `bond_v2_settle`) — nothing is mocked.

Two scenes are demonstrated:

1. **The seller never delivers** → the buyer gets its deposit **and** the seller's bond back.
2. **The seller delivers** → the buyer verifies the output hash, accepts, and pays the balance.

No mainnet mode, no real wallet, no key files committed. The throwaway buyer key is created
by the demo in a temp folder and deleted when `--serve` stops.

## Requirements

- Node.js **20+**
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (local mainnet fork)
  - install: `curl -sL https://run.surfpool.run/ | bash`
- [Ollama](https://ollama.com) with a **tool-calling** model, e.g.
  `ollama pull qwen3.5:9b-opencode`

## Run

From the **repository root**:

```bash
npm install

# terminal 1: local mainnet fork
surfpool start --network mainnet --no-tui

# terminal 2: the demo seller + MCP config
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

Terminal 2 prints a path like `/tmp/bond-v2-demo-xxxx/mcp-config.json`.
Then, in a **third** terminal:

```bash
cd examples/vercel-ai-sdk-bond-agent
npm install
npm start -- /tmp/bond-v2-demo-xxxx/mcp-config.json
```

The demo is local-only and refuses non-loopback RPCs. Nothing is paid.

## What you will see

The script prints every tool call and its JSON result, the agent's reasoning text, the
fork-clock advance, and a final balance summary. Expected buyer USDC:

```
scene 1 (no deliver): 5.0 -> 4.8 (open, -0.2) -> 5.5 (settle, +0.7)
scene 2 (deliver):    5.5 -> 3.0 (accept + settle, net -2.5)
```

(`buyer +0.5`, `seller -0.5` in scene 1; `seller +2.5`, `buyer -2.5` in scene 2.)

## Versions used

- Node.js `v26.13.0`, npm `11.20.0`
- `ai` `7.1.1` (Vercel AI SDK)
- `@ai-sdk/openai-compatible` `3.0.100` (talk to Ollama's OpenAI-compatible `/v1` endpoint)
- `@modelcontextprotocol/sdk` `1.32.2`
- Ollama model: `qwen3.5:9b-opencode`
- Surfpool `1.9.0`
- Agent402 `pay-mcp` from this repository

## Files

- `src/index.ts` — the agent (MCP client + AI SDK tools + two scenes).
- `package.json` — pinned dependencies.
- `RUN.md` — the full local run output for both scenes.
- `README.md`
