# Mastra Bond v2 agent: the seller does not deliver, and the agent claims the bond

A runnable example where an agent built with [Mastra](https://mastra.ai) uses
the `@agent402-dev/pay-mcp` Bond v2 tools over MCP to buy a job from the demo
seller on a local mainnet fork, and gets its deposit plus the seller's bond
back when the seller does not deliver.

Everything runs against the Surfpool local fork that
`packages/pay-mcp/examples/bond-v2-demo` serves: throwaway wallets, no real
funds, nothing is sent to mainnet, and the demo refuses non-local RPC
endpoints. Read that example's README first; this one only adds the agent.

## The two scenes

Both scenes run against one `demo.ts --serve` session, driven by the agent
itself through the MCP tools (`wallet_status`, `bond_v2_quote`,
`bond_v2_start`, `bond_v2_result`, `bond_v2_accept`, `bond_v2_settle`):

1. **The seller does not deliver.** The agent opens a job with the input
   `no-deliver` (buyer USDC −0.2: the deposit is locked). The harness then
   sends `POST /fork/advance` for the deal, moving the fork clock past
   `deliver_by + grace` (on mainnet this is a real wait of about 65 minutes).
   The agent calls `bond_v2_settle` with no human step: the program decides
   `SellerDefault` and the agent's wallet gets +0.7 USDC back (its deposit
   plus the seller bond), net +0.5.
2. **The seller delivers.** The agent opens a second job, calls
   `bond_v2_result` (the delivered work is checked against the output hash
   the seller committed on chain), then `bond_v2_accept` and a final
   `bond_v2_settle` to close the deal. Buyer net for this job: −2.5 USDC.

The script prints every tool result and ends with a summary of the buyer
USDC readings taken from `wallet_status`, checked against the expected
changes (−0.2 at open, +0.7 at settle; −2.5 net for the delivered job).

## You need

- Node.js 20 or newer, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (local mainnet fork), started as in the demo README
- An LLM API key for a model with tool calling. The default model is
  `gemini-2.5-flash` via `@ai-sdk/google`, so set
  `GOOGLE_GENERATIVE_AI_API_KEY`. Override the model id with `MASTRA_MODEL`
  (any `@ai-sdk/google` model id).

## Run

From a fresh clone, three terminals:

```sh
# terminal 1: the local mainnet fork (leave it running)
surfpool start --network mainnet --no-tui

# terminal 2: the demo seller and the MCP server config (leave it running)
npm install
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
# it prints an MCP server config (stdio) and the path of the same JSON
# in a temp folder, e.g. /tmp/bond-v2-demo-XXXXXX/mcp-config.json

# terminal 3: this agent
cd examples/mastra-bond-agent
npm install
GOOGLE_GENERATIVE_AI_API_KEY=... npm start -- /tmp/bond-v2-demo-XXXXXX/mcp-config.json
```

Pass the config's `command`, `args` and `env` to the framework unchanged:
the script reads the file the demo printed and hands it to Mastra's
`MCPClient` as-is, with one addition described below. The env points at a
throwaway buyer key file in the demo's temp folder; it is created and
deleted by the demo, so do not copy it anywhere or commit it.

## The one addition: `X402_BOND_CONFIRM_ABOVE_USD=3`

Opening a deal asks for a purchase confirmation through MCP elicitation (a
form). Mastra's MCP client cannot show one, so without this setting
`bond_v2_start` answers `confirmation_required` and signs nothing. As the
demo README allows on this local fork only, the script adds
`"X402_BOND_CONFIRM_ABOVE_USD": "3"` to the env, so the 2.5 USDC demo
purchase does not need the confirmation. Every other env value is kept
exactly as the demo printed it.

## Files

- `src/index.ts` — the agent, the two scene prompts, the `/fork/advance`
  harness step between them, and the balance summary.
- `package.json` — pinned dependency versions.

## On mainnet

This example is fork-only by construction: it takes its seller, program and
RPC from the demo's printed config, and the demo itself refuses non-local
RPC endpoints. There is no mainnet mode and no wallet with real funds.
