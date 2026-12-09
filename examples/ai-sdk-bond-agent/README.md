# Vercel AI SDK agent: buys a Bond v2 job, and gets its deposit plus the seller's bond back when nothing arrives

A [Vercel AI SDK](https://ai-sdk.dev) agent (v7) that does both sides of the Bond v2 story from
[`packages/pay-mcp/examples/bond-v2-demo`](../../packages/pay-mcp/examples/bond-v2-demo) on a local fork of Solana
mainnet. Every state change is a tool call the model makes, through the real `@agent402-dev/pay-mcp` server over stdio
MCP. The example adds no payment logic of its own: the demo seller's guards, wallet rules, caps, allowlists and the
throwaway key stay exactly as the demo prints them.

- **Run 1, the seller does not deliver.** The agent quotes and opens a job whose input contains `no-deliver` (buyer
  deposit locked: 5.00 → 4.80 USDC). The harness moves the fork clock past `deliver_by + grace` with the demo's own
  `POST /fork/advance` - on mainnet that is a real wait of about 65 minutes - and the agent settles by itself:
  `bond_v2_settle` returns the deposit plus the seller's bond (4.80 → 5.50 USDC, +0.7), with no human step after the
  purchase.
- **Run 2, the seller delivers.** The agent opens a second job, checks the delivered work with `bond_v2_result`
  against the output hash the seller committed on chain, accepts with `bond_v2_accept` (the balance is paid) and
  closes the deal with `bond_v2_settle`: 5.50 → 3.00 USDC, the 2.5 USDC price it agreed to.

Both runs use one `demo.ts --serve` session and one MCP server process. Nothing reaches mainnet, no wallet with real
funds is involved, and the key file stays in the demo's temp folder (deleted when the demo stops).

## You need

- Node.js 20 or newer
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) (tested with 1.7.0), started as the
  demo README says: `surfpool start --network mainnet --no-tui`
- An LLM with tool calling. By default it is reached through the OpenAI Responses API, which is what OpenAI and
  OpenAI-compatible gateways serve; `OPENAI_API=chat` uses `/v1/chat/completions` instead, for servers that do not
  implement the Responses API. `OPENAI_BASE_URL` is only needed for a non-OpenAI endpoint and `OPENAI_EXTRA_HEADERS`
  only if that endpoint wants extra headers. No hosted key is required: see
  [Local model, no hosted key](#local-model-no-hosted-key).

## Run it

From a fresh clone of this repository:

```sh
# from the repository root, first
npm install

# terminal 1: the local mainnet fork
surfpool start --network mainnet --no-tui

# terminal 2: the demo seller, which also prints the stdio MCP config for any agent framework
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve

# terminal 3, from the repository root
cd examples/ai-sdk-bond-agent
npm install                           # the example's own dependencies
export OPENAI_API_KEY=sk-...          # see .env.example; MODEL defaults to gpt-5-mini
npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json   # the path terminal 2 printed
```

`npm start -- <path>` reads that JSON, connects to the printed `agent402-pay` stdio server with `@ai-sdk/mcp`, and
gives the model the MCP tool set. Then it runs the two scenes above in one conversation.

Options (environment). `OPENAI_API_KEY` is the only required one; all of the following are optional: `MODEL`
(default `gpt-5-mini`), `OPENAI_API` (`responses` by default, `chat` for a server that only serves
`/v1/chat/completions`), `OPENAI_BASE_URL` (only for a non-OpenAI endpoint), `OPENAI_EXTRA_HEADERS` (JSON, only if
that endpoint wants extra headers), `OPENAI_USER_AGENT` and `OPENAI_H1_CLOSE=1` (only for gateways that serve known
coding clients or reject keep-alive), `REASONING_EFFORT` (default `medium`, Responses API only), `MODEL_RETRIES` (8),
`BOND_SELLER_URL` (default `http://127.0.0.1:8791`).

## Local model, no hosted key

The same goal-level prompts run against an open-weight model on your own machine; the harness, the tool loop and the
checks do not change - only the endpoint and model id do.

```sh
# llama.cpp (b13086, CPU only); --jinja gives it the model's tool template
llama-server -m qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf --host 127.0.0.1 --port 8100 -c 16384 --jinja

# or Ollama
ollama pull qwen2.5:7b          # and `ollama serve` if it is not already running
```

Then terminal 3 from [Run it](#run-it), with that endpoint instead of OpenAI:

```sh
export OPENAI_API_KEY=local                       # any non-empty value; nothing goes to a hosted service
export OPENAI_BASE_URL=http://127.0.0.1:8100/v1   # Ollama: http://127.0.0.1:11434/v1
export MODEL=qwen2.5-7b-instruct                  # Ollama: qwen2.5:7b
export OPENAI_API=chat                            # llama.cpp and Ollama: see below
npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json
```

`OPENAI_API=chat` is needed here because neither llama.cpp nor Ollama implements the whole Responses API: llama.cpp
answers the first request but rejects the follow-up that carries a tool result (`Cannot determine type of 'item'`),
while `/v1/chat/completions` handles the same tool loop in both. Everything else - the MCP server, the tools, the
prompts, the balances and the checks - is identical to the hosted run.

The model still decides everything, so its size matters. With Qwen2.5-3B/4B-Instruct on CPU the agent reaches the MCP
tool set and makes real calls (`wallet_status`, `bond_v2_quote`, and once `bond_v2_start`, which opened a deal) whose balances the harness reads,
but those sizes pass `{seller}/quote` instead of the seller's base URL that the tool schema asks for and stop when the
tool refuses it (temperature 0 and an explicit "base URL" in the schema made no difference). A 7B-class model is the
size to expect the full two scenarios from; on a CPU-only box it is slow, tens of seconds per step.

## What you see

For every step the harness prints the model's tool calls and the tool output, then the agent's own summary:

```
== run 1: the seller does not deliver
     agent -> wallet_status {}
     tool  -> wallet_status: { ... "balances": { "USDC": "5 USDC" ... } }
     agent -> bond_v2_quote {"url":"http://127.0.0.1:8791"}
     tool  -> bond_v2_quote: { "result": "ok", "price": "2.5 USDC", ... }
     agent -> bond_v2_start {"input":"Agent402 demo: not delivered","url":"http://127.0.0.1:8791"}
     tool  -> bond_v2_start: { "result": "opened", "deal": "...", ... }
     agent says: wallet_status before: 5 USDC ... wallet_status after: 4.8 USDC
ok   buyer deposit locked at open: 5.0 -> 4.8 USDC (-0.2)
     harness: fork clock moved to ... (settlement opens at ... = deliver_by + grace)
     agent -> bond_v2_settle {"deal":"..."}
     tool  -> bond_v2_settle: { "result": "done", "settledNow": true ... }
     agent says: ... wallet_status after: 5.5 USDC. Your balance increased by 0.7 USDC.
ok   settle returned deposit + seller bond: 4.8 -> 5.5 USDC (+0.7)
```

and ends with `all checks passed`. The harness checks are computed from the `wallet_status` results the tools returned
during the conversation - the same numbers the agent reports - not from anything the harness reads on chain itself.

## Where the pieces are

| Piece | What it does |
| --- | --- |
| `src/agent.ts` | starts the MCP client (`@ai-sdk/mcp` + `StdioMCPTransport`) from the config the demo printed, runs `streamText` with `stopWhen: stepCountIs(12)`, prints each tool call and result, and after run 1's deal is open posts `/fork/advance` like a person moving the clock |
| `packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve` | the demo seller, the fork wallets and the MCP server config; unchanged |
| `@agent402-dev/pay-mcp` | the tools (`bond_v2_*`, `wallet_status`) and all of the signing, guards and limits - untouched by this example |

## Notes

- **Purchase confirmation.** `bond_v2_start` asks for a purchase confirmation through MCP elicitation. This client
  cannot show that form, so `src/agent.ts` adds the demo README's local-fork-only escape hatch to the printed env
  (`X402_BOND_CONFIRM_ABOVE_USD=3`, the 2.5 USDC demo purchase); every other printed value - seller allowlist, caps,
  allowed domain, Bond v2 program, key path, local RPC - is passed through unchanged. Nothing else about the wallet
  rules is loosened, and the 0.5 USDC seller bond still has to come from the seller.
- **The clock.** Only the harness moves it, once, between the two halves of run 1, using the demo's own endpoint. The
  agent is told the deadline has passed; it is not told what to conclude.
- **Tool set.** The agent is handed `wallet_status` and the `bond_v2_*` tools the demo seller prints. The demo server
  also offers token-check and bond v1 tools that this example never calls; they are not passed to the model, which
  keeps each request's tool schema small enough for a 3B local model.
- **Local fork only.** The demo refuses a non-local `BOND_RPC`, and this example never sets one.
