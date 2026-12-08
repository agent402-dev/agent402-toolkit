# Vercel AI SDK agent buying a bonded job (Bond v2)

An agent built with the [Vercel AI SDK](https://ai-sdk.dev) uses the
`@agent402-dev/pay-mcp` Bond v2 tools over stdio MCP against the local
Surfpool mainnet fork demo, in two scenes:

1. **Seller does not deliver** — the agent quotes and opens a deal with the
   job input `no-deliver`; after the harness moves the fork clock past
   `deliver_by + grace`, the agent settles and gets its 0.2 USDC deposit
   plus the seller's 0.5 USDC bond back (buyer -0.2 at open, +0.7 at
   settle, net +0.5).
2. **Seller delivers** — the agent opens a deal, verifies the result with
   `bond_v2_result` (checked against the on-chain output hash), accepts
   with `bond_v2_accept`, and closes with `bond_v2_settle` (buyer net -2.5).

Local fork only: throwaway wallets funded on the fork, no real funds, and
the agent refuses a non-local RPC. The MCP config printed by
`demo.ts --serve` is passed to the framework's stdio MCP client unchanged
except `X402_BOND_CONFIRM_ABOVE_USD=3`, because this client has no
elicitation UI (allowed for the local fork, see the demo README).

## You need

- Node.js 20 or newer, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (tested with surfpool 1.9.0)
- A Google AI API key (any hosted or local model with tool calling works;
  this example uses `gemini-3.5-flash-lite`, override with `MODEL`)

## Run

Three terminals, from a fresh clone of this repository:

```sh
# 1. local mainnet fork
surfpool start --network mainnet --no-tui

# 2. demo seller + throwaway wallets (prints an MCP config path)
npm install
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve

# 3. this agent
cd examples/vercel-ai-bond-agent
npm install
GOOGLE_GENERATIVE_AI_API_KEY=... MCP_CONFIG=/tmp/bond-v2-demo-XXXX/mcp-config.json npm start
```

`MCP_CONFIG` is the `mcp-config.json` path printed by terminal 2. The agent
prints every tool call and result, the buyer USDC balance before/after each
scene, and `PASS`/`FAIL` per scene (exit code 0 only if both pass).

## Versions used

- Node.js 24.22.1, surfpool 1.9.0
- `ai` 7.1.1, `@ai-sdk/google` 4.0.133, `@ai-sdk/mcp` 2.0.110
- `@modelcontextprotocol/sdk` 1.32.2, `@solana/web3.js` 1.98.4, `zod` 4.6.7
- Model: `gemini-3.5-flash-lite` (Google AI)
