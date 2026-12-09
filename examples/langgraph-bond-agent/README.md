# Buy bonded jobs with a LangGraph agent

A [LangGraph](https://docs.langchain.com/oss/javascript/langchain/) buyer that pays through the real
`@agent402-dev/pay-mcp` Bond v2 tools over stdio MCP, on a local fork of Solana mainnet. Two jobs:

- **no delivery** — the agent opens a job, the seller misses the delivery window, the harness moves the
  fork clock past `deliver_by + grace`, and the agent settles: the buyer gets its 0.2 USDC deposit and the
  seller's 0.5 USDC bond back (net **+0.5 USDC**).
- **delivered** — the agent opens a job, the seller delivers, `bond_v2_result` verifies the work against
  the hash the seller committed on chain, the agent accepts and settles (buyer net **−2.5 USDC**).

The model chooses every tool call. `agent.mjs` is only the harness around it: it pins the seller URL, the
job input and the opened deal, reads the buyer's USDC straight from the fork RPC before and after each
call, advances the fork clock for the missed delivery, and fails unless the deal account ends up closed
with exactly the balances the program must produce. It never signs and never opens the throwaway key.

## What you need

- Node.js 22.12 or newer (the repository's `engines` requirement), npm, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (local mainnet fork; this
  run used surfpool 1.9.0, the demo documents 1.7.0), on Linux or WSL2
- An OpenAI-compatible endpoint with tool calling: by default a local `llama-server` on
  `http://127.0.0.1:8080/v1` (the setup in `examples/qwen-local-bond-buyer`). Any OpenAI-compatible
  model works through `MODEL_BASE_URL` / `MODEL` / `MODEL_API_KEY`, and `MODEL_DELAY_MS` spaces model
  calls for free endpoints that allow one reply per minute (the run pasted in the pull request used a
  keyless hosted endpoint with `MODEL_DELAY_MS=46000`).

Nothing here touches mainnet: the demo seller refuses a non-loopback RPC, and the fork is throwaway.

## Install

From the repository root:

```sh
npm install
npm --prefix examples/langgraph-bond-agent install
```

## Run

Three terminals, all from the repository root.

1. The fork:

   ```sh
   surfpool start --network mainnet --no-tui
   ```

2. The demo seller, which prints the buyer address and a ready-made stdio MCP config:

   ```sh
   npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
   ```

3. The agent, with both values from that output:

   ```sh
   node examples/langgraph-bond-agent/agent.mjs /tmp/bond-v2-demo-XXXXXX/mcp-config.json <demo buyer address>
   ```

   Pass `no-deliver` or `hello bond` as a third argument to run one job instead of both. Each job can run
   against the same `--serve` session; a fresh session gives fresh funded wallets.

Stop the seller with Ctrl+C, or `POST http://127.0.0.1:8791/stop`, to remove the throwaway key.

### Pointing it at a model

| Variable | Meaning |
| --- | --- |
| `MODEL_BASE_URL` | OpenAI-compatible base URL (default `http://127.0.0.1:8080/v1`) |
| `MODEL` | model name (default `qwen3-4b-instruct`) |
| `MODEL_API_KEY` | API key, if the endpoint needs one |
| `MODEL_DELAY_MS` | minimum gap between model calls, for rate-limited free tiers |

## What the output looks like

Each tool call is printed with its MCP result and the buyer's USDC balance, so the model's decisions and
the money are visible side by side:

```
=== Job input: no-deliver | buyer before: 5.000000 USDC
Model call: bond_v2_quote {"url":"http://127.0.0.1:8791"}
MCP: {"result":"ok","price":"2.5 USDC","sellerBond":"0.5 USDC","depositNow":"0.2 USDC", ...}
Buyer: 5.000000 USDC | change: 0.000000
Model call: bond_v2_start {"url":"http://127.0.0.1:8791","input":"no-deliver"}
MCP: {"result":"opened","deal":"...","deposit":"0.2 USDC", ...}
Buyer: 4.800000 USDC | change: -0.200000
Fork advanced: {"deal":"...","clock":"...","markDeadline":"..."}
Model call: bond_v2_settle {"deal":"..."}
MCP: {"result":"done","settledNow":true, ...}
Buyer: 5.500000 USDC | change: 0.700000
Verified buyer net: 0.500000 USDC. Deal closed.
```

| Job input | Buyer USDC at open | Buyer net after settlement |
| --- | ---: | ---: |
| `no-deliver` | −0.2 | **+0.5** (0.7 returned at settlement) |
| `hello bond` | −0.2 | **−2.5** (2.3 paid at acceptance) |

`all checks passed` means both jobs produced those numbers and both deal accounts closed.

## Notes

- The five `bond_v2_*` tools come from the MCP server itself (`listTools()`), so the buyer uses exactly
  what the demo seller publishes; `wallet_status` and the other x402 tools are available too.
- `X402_BOND_CONFIRM_ABOVE_USD=3` is set for the stdio MCP server, as the demo README allows, so the
  2.5 USDC local purchase does not need an MCP elicitation form. The other env values are unchanged.
- The harness, not the model, moves the fork clock (`POST /fork/advance`) after a `no-deliver` deal is
  opened, because the fork clock does not move by itself. On mainnet that wait is about 65 minutes.
- Out of scope by design: no mainnet mode, no funded wallet, no key files, no payment-code changes.
