# Mastra bond agent for Agent402 Bond v2

Small runnable [Mastra](https://mastra.ai) example that buys jobs through the real
Bond v2 tools (`@agent402-dev/pay-mcp`) on a local mainnet fork, using the
[`bond-v2-demo`](../../packages/pay-mcp/examples/bond-v2-demo) seller.

Two runs, both driven by the model itself:

1. **Seller does not deliver** — the agent opens a `no-deliver` deal, watches
   `bond_v2_settle` answer `refused` before the deadline, moves the fork clock
   past `deliver_by + grace` with its own `advanceForkClock` tool, settles, and
   reports the buyer balance changes: **−0.2 USDC at open, +0.7 USDC at settle
   (net +0.5 USDC)**.
2. **Seller delivers** — the agent opens a deal, verifies the result against the
   on-chain output hash with `bond_v2_result`, accepts with `bond_v2_accept`,
   settles, and reports the net changes: **buyer −2.5 USDC, seller +2.5 USDC**.

Nothing leaves the machine: the fork is local (Surfpool), the wallets are
throwaway keys the demo creates and deletes, and the script refuses any
non-local RPC — the same guards as the demo.

## Run

Three terminals, all from the repository root:

```sh
surfpool start --network mainnet --no-tui
```

```sh
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

Terminal 2 prints an MCP server config path. Then, in a third terminal:

```sh
cd examples/mastra-bond-agent
npm install
RUNCOMPUTER_API_KEY=<your key> npm start -- <mcp-config.json>
```

The agent prints a full trace (every tool call and result) plus a final answer
for each run, with deal addresses and transaction signatures.

## Model

Any hosted or local model with tool calling works. Set one of these:

```sh
# Free: DeepSeek through Runcomputer's OpenAI-compatible API
export RUNCOMPUTER_API_KEY=<your key>
# Optional: override the model (default deepseek-v4.1-flash-1017)
# export RC_MODEL=deepseek-v4.1-flash-1017

# Any other OpenAI-compatible endpoint (local server, another free host)
# export OPENAI_COMPAT_BASE_URL=https://text.pollinations.ai/openai
# export OPENAI_COMPAT_MODEL=openai
# export OPENAI_COMPAT_API_KEY=<key, if the endpoint needs one>

# Or any provider/model in Mastra provider/model format
# export MODEL=openai/gpt-5-mini
```

With no model env vars it defaults to `openai/gpt-5-mini` (needs
`OPENAI_API_KEY`). Model calls go through a small `fetch` wrapper that retries
`402`/`429` responses honouring `Retry-After`, so free-tier rate limits pause
the run instead of failing it. Tool calls use the Chat Completions API
(`.chat()`), because the Responses API is not served by every OpenAI-compatible
endpoint.

## Notes

- **Confirmation:** opening a deal asks for confirmation through MCP
  elicitation (a form) which this client cannot show. On this local fork only,
  the script adds `"X402_BOND_CONFIRM_ABOVE_USD": "3"` to the MCP server env,
  exactly as the demo README allows, so the 2.5 USDC demo purchase needs no
  form. The other env values from the printed config are passed unchanged.
- **Tools:** the pay-mcp server exposes more tools than this example needs
  (v1 job tools, x402 tools, wallet/status tools, `bond_v2_job_status`,
  `bond_v2_reject`). Each run wires only the tools its scene needs, which keeps
  the prompt small enough for free-tier models.
- **Refusals:** the pay-mcp server reports a not-yet-settleable deal as an
  in-band tool error (`isError: true`, result `refused`). The MCP client is
  configured with `onToolError: 'return'` so the model sees that answer
  instead of the call throwing; the agent treats `refused` as the expected
  answer before the deadline, not a failure.
- **Clock:** the fork clock does not move by itself. The local
  `advanceForkClock` tool POSTs to the demo seller's `/fork/advance` endpoint
  and is bound to the seller origin given on the command line; it cannot be
  pointed at another host.
- **Balances:** the Bond v2 tools do not return wallet balances, so the agent
  reports the balance changes implied by the quote terms and the tool results
  (deposit locked at open, deposit plus seller bond back at settle, full price
  on accept). The demo's own scene checks the same numbers on chain.

## Versions

- `@mastra/core`: `1.87.0`
- `@mastra/mcp`: `2.12.0`
- `@ai-sdk/openai`: `4.0.132`
- `zod`: `4.6.7`
- `tsx`: `4.23.15`
- `typescript`: `5.9.3`
- Model tested: Pollinations `openai` alias (API reported model
  `gpt-6-luna-classic`), via `OPENAI_COMPAT_BASE_URL`
  `https://text.pollinations.ai/openai` — used because Runcomputer was
  unreachable from this machine on the day of the run; the Runcomputer path
  above is the same code path with a different base URL and key.
