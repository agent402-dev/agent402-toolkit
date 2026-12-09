# Vercel AI SDK bond agent

A buyer agent built on the Vercel AI SDK: the real `@agent402-dev/pay-mcp`
Bond v2 tools are wrapped with the SDK's `tool()` and a language model drives
them over MCP against a local Surfpool fork of Solana mainnet, through the
SDK's `generateText` tool-calling loop. It runs both scenes from the bounty
issue: the seller never delivers (the buyer settles after
`deliver_by + grace` and gets its 0.2 USDC deposit plus the 0.5 USDC seller
bond back), and the seller delivers (the buyer verifies the result against
the on-chain output hash, accepts, and settles). No mainnet mode, no wallet
with real funds, nothing is sent to mainnet.

The driver is a **real model** — by default `openai/gpt-oss-120b` served by
Groq's free tier through its OpenAI-compatible endpoint (any compatible
endpoint works; see `LLM_BASE_URL` / `MODEL_ID` below). The model picks
every tool call: the harness only hands it one scene goal at a time, moves
the fork clock between the two halves of scene 1 (the fork clock does not
move by itself), and independently reads the buyer's USDC balance from the
fork RPC after every phase, checking it against the expected value. The
process exits non-zero if any check fails — including the model calling the
tools in the wrong order — and prints `all checks passed` at the end of a
good run. One safety rule a buyer should have anyway is enforced in the tool
wrapper: a second `bond_v2_start` for the same job input in one run returns
the first deal instead of opening (and paying for) a duplicate, and calls
that need a deal address are rejected unless they carry the exact address
`bond_v2_start` returned.

## You need

- Node.js 20 or newer, git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (tested with surfpool 1.9.0)
- A Groq API key — free at [console.groq.com](https://console.groq.com)
  (or any OpenAI-compatible endpoint key, via the env vars below)

## Run

Two terminals, all from the repository root:

1. `surfpool start --network mainnet --no-tui` (leave it running)
2. `npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve` (leave it
   running; it prints the path of an `mcp-config.json` file)

Then, from this folder:

```
npm install
GROQ_API_KEY=<your key> npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json
```

Environment variables:

- `GROQ_API_KEY` (or `LLM_API_KEY`) — required, your model endpoint key.
  Never commit it.
- `MODEL_ID` — model to drive the agent, default `openai/gpt-oss-120b`.
- `LLM_BASE_URL` — OpenAI-compatible base URL, default
  `https://api.groq.com/openai/v1`.

The demo prints the config path when it starts serving. The config's env points
at a throwaway buyer key the demo creates and deletes; do not copy it anywhere
or commit it. This example adds `X402_BOND_CONFIRM_ABOVE_USD=3` to the printed
env, which the bounty issue allows for this local fork only, so the purchase
confirmation the MCP server would otherwise ask for through elicitation does
not block a client that cannot show the form. The buyer's address is read from
the server's read-only `wallet_status` tool at run time, only to read its USDC
balance from the fork RPC for the checks — the throwaway keypair file itself is
never opened by this example.

## What you will see

The model is asked for this sequence, and the harness checks each phase:

1. **Scene 1 — open.** `bond_v2_quote`, then `bond_v2_start` with input
   `no-deliver`. Check: the buyer's balance dropped by exactly the 0.2 USDC
   deposit.
2. **Scene 1 — early settle.** `bond_v2_settle` at once: the tool refuses,
   because `deliver_by + grace` has not passed. Check: nothing moved.
3. **Scene 1 — settle after the deadline.** The harness sends
   `POST /fork/advance` to the demo seller (on mainnet this would be a real
   wait of about 65 minutes), then the model is asked to settle. Checks: the
   buyer got 0.7 USDC back (deposit plus the seller's 0.5 USDC bond),
   net +0.5.
4. **Scene 2 — delivered.** `bond_v2_quote`, `bond_v2_start` with input
   `hello`, `bond_v2_result` (verified against the on-chain output hash),
   `bond_v2_accept`, then `bond_v2_settle` to claim and close. Check: the
   buyer's net for the scene is −2.5 USDC and the seller's is +2.5.

Every tool call the model makes and every result is printed as it happens,
together with the model's own step list per scene.

## Versions used

- Node.js 24.22.1, npm 10.9.4
- surfpool 1.9.0
- `ai` 5.0.0, `@ai-sdk/openai-compatible` 1.0.31,
  `@modelcontextprotocol/sdk` 1.20.0, `zod` 4.3.6 — pinned in `package.json`
- Model for the recorded run: `openai/gpt-oss-120b` via Groq
- pay-mcp + bond-v2-demo from this repository at `8cbd9ae`
