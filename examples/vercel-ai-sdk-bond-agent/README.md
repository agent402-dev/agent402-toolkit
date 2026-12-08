# Vercel AI SDK agent that buys a job with a seller bond (Bond v2)

Runnable [Vercel AI SDK](https://ai-sdk.dev) example where the model — not the script — drives a Bond v2 deal through the real
`@agent402-dev/pay-mcp` tools over **MCP**, on a local mainnet fork (Surfpool). Two scenes:

1. **The seller never delivers.** The agent quotes, opens the deal, checks the work, and settles after `deliver_by + grace`;
   it gets its deposit plus the seller's bond back (buyer goes 5.00 → 4.80 → 5.50 USDC: −0.2 at open, +0.7 at settle).
2. **The seller delivers.** The agent checks the result against the on-chain output hash, accepts, settles and pays the
   balance (buyer 5.50 → 3.00 USDC: −2.5, the seller's price).

The only steps the harness performs are the ones a human or a clock would perform on mainnet: it moves the fork clock past
`deliver_by + grace` (the demo's own `POST /fork/advance`) and it reads the buyer's USDC balance on the fork to check the
numbers the agent reports. Every quote, open, result check, accept and settle is a tool call the model made.

No real funds: Surfpools forks Solana mainnet, the seller and the buyer wallets are throwaway keys created by
`packages/pay-mcp/examples/bond-v2-demo`, and the script refuses an RPC that is not `127.0.0.1` / `localhost` / `::1`.

## You need

- Node.js 20 or newer
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (tested with 1.9.0)
- A model with tool calling, OpenAI-compatible. Tested with `deepseek-chat`; any hosted or local endpoint works.

## Run

Terminal 1 — the fork:

```sh
surfpool start --network mainnet --no-tui
```

Terminal 2 — the agent:

```sh
cd examples/vercel-ai-sdk-bond-agent
npm install
export MODEL_BASE_URL=https://api.deepseek.com/v1   # any OpenAI-compatible endpoint
export MODEL_ID=deepseek-chat
export MODEL_API_KEY=...                            # your key
npm start
```

Environment read by the script: `MODEL_BASE_URL` (default `http://127.0.0.1:8000/v1`), `MODEL_ID`, `MODEL_API_KEY`,
`BOND_DEMO_PORT` (default `8791`), `BOND_RPC` (default `http://127.0.0.1:8899`).
Local model? `llama-server -m <model.gguf> --jinja --port 8105` and `MODEL_BASE_URL=http://127.0.0.1:8105/v1`.

## What you will see

- the demo seller's own log (throwaway keys, MCP config) prefixed with `[demo]`;
- `[tool] bond_v2_quote {…}` for every MCP call the model makes, and `[agent]` with its short report;
- `[harness]` lines with the balances read on the fork, and a final `all checks passed` when both scenes match
  (−0.2/+0.7 in scene 1, −2.5 in scene 2).

The script stops after both scenes, posts `/stop` to the demo seller (which deletes the throwaway buyer key) and exits
non-zero if any balance is off.

## How the MCP tools reach the model

`src/agent.ts` starts `packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve`, reads the stdio MCP config it prints, connects
with `@modelcontextprotocol/sdk`, keeps only the `bond_v2_*` tools (a small tool set is easier for a model to drive) and wraps
each one with `tool({ inputSchema: jsonSchema(...) })` so `generateText({ stopWhen: stepCountIs(16) })` can call it.

This MCP host has no elicitation form, so the purchase confirmation is pre-answered with `X402_BOND_CONFIRM_ABOVE_USD=3` — the
demo README's documented escape hatch for a local fork (`X402_BOND_MAX_USD` stays 3 in the demo's own env). Do not carry that
setting to a mainnet wallet.

## Versions

- `ai`: 7.1.1, `@ai-sdk/openai-compatible`: 3.0.100
- `@modelcontextprotocol/sdk`: 1.32.2
- `@solana/web3.js`: 1.99.0, `@solana/spl-token`: 0.4.14
- `zod`: 4.6.7, `tsx`: 4.23.15, `typescript`: 7.0.2
- Surfpool 1.9.0, `@agent402-dev/pay-mcp` + bond-v2-demo as in this repository
- Model tested: `deepseek-chat` (tool calling)
