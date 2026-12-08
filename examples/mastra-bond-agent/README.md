# Mastra bond agent example

A runnable example where a [Mastra](https://mastra.ai) agent buys a job with
an Agent402 Bond v2 seller bond — and gets its deposit plus the seller's bond
back when the seller does not deliver.

The agent itself calls the real `@agent402-dev/pay-mcp` Bond v2 tools
(`bond_v2_quote`, `bond_v2_start`, `bond_v2_result`, `bond_v2_accept`,
`bond_v2_settle`) through MCP (stdio), against the toolkit's demo seller on a
local Surfpool mainnet fork. No payment code is touched; the only code here is
the agent and its harness.

Two scenes run against one demo `--serve` session:

1. **No delivery** — the agent opens a deal with the job input `no-deliver`
   (the demo seller then breaks its promise). The harness moves the fork clock
   past `deliver_by + grace` with `POST /fork/advance`, and the agent settles:
   the program decides `SellerDefault`. Buyer USDC: **-0.2 at open, +0.7 at
   settle** (deposit back plus the 0.5 seller bond), net **+0.5**.
2. **Delivered** — the agent buys the same job with a normal input, checks the
   delivery with `bond_v2_result` (verified against the on-chain output hash),
   accepts with `bond_v2_accept`, and closes with `bond_v2_settle`. Buyer net
   **-2.5** (the price), seller net +2.5 and its bond back.

The harness reads the buyer's USDC balance from the fork RPC before and after
each step and prints it next to the agent's own report, so the numbers above
are checked on chain, not just narrated.

## You need

- Node.js 20 or newer, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (local mainnet fork; the demo was tested with surfpool 1.7.0)
- An LLM with tool calling, hosted or local:
  - hosted: set the provider key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or
    `GOOGLE_GENERATIVE_AI_API_KEY`) and optionally `MODEL`
    (for example `MODEL=anthropic/claude-haiku-4-5`)
  - local: run [Ollama](https://ollama.com) and set `MODEL=ollama/<model>`
    (for example `MODEL=ollama/qwen2.5:3b`; `OLLAMA_BASE_URL` overrides
    `http://127.0.0.1:11434/v1`)

## Run

From a fresh clone of this repository, three terminals:

```sh
# terminal 1 — the local mainnet fork (leave it running)
surfpool start --network mainnet --no-tui

# terminal 2 — the demo seller + fork wallets (leave it running)
npm install
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
# prints the path of an MCP config JSON in a temp folder — copy it

# terminal 3 — this example
cd examples/mastra-bond-agent
npm install
MODEL=anthropic/claude-haiku-4-5 ANTHROPIC_API_KEY=... npm start -- /tmp/bond-v2-demo-XXXXXX/mcp-config.json
```

The config's `command`, `args` and `env` are passed to the MCP client
unchanged, with one addition the demo README allows on the local fork only:
`X402_BOND_CONFIRM_ABOVE_USD=3`, because framework MCP clients cannot answer
the purchase-confirmation elicitation (without it, `bond_v2_start` answers
`confirmation_required` and signs nothing). All other env values are kept.

Safety: everything runs on 127.0.0.1 against throwaway fork wallets created
by the demo (deleted when `--serve` stops). No mainnet mode, no real funds,
no key files in this example.

## Files

- `src/index.ts` — the Mastra agent (instructions + MCP tools), the two
  scenes, the `/fork/advance` harness step, and the on-chain balance checks.
- `package.json` — pinned dependency versions.

## Versions used to run this example

See the pull request description for the framework, model and versions the
pasted run output was produced with, and the full output of both scenes.
