# LangChain bond agent

A [LangGraph](https://docs.langchain.com/oss/javascript/langgraph) buyer that takes one Agent402 Bond v2 job from the local demo seller. The model calls `@agent402-dev/pay-mcp` over stdio MCP. Two scenes run against one `demo.ts --serve` session.

`npm run demo` is free choice. Every turn offers all five tools (`bond_v2_quote`, `bond_v2_start`, `bond_v2_result`, `bond_v2_accept`, `bond_v2_settle`). The model decides which to call and when. A call that names a url other than the demo seller is not sent; the model gets that refusal as the tool result. Every other call is sent, including one that is early or out of order, and the tool's own result comes back so the model can choose again.

1. **The seller does not deliver.** Job input `no-deliver`. When `bond_v2_settle` is refused because the deadlines have not passed, the harness `POST`s `/fork/advance` and tells the model the clock moved. It does not name the next tool. After the claim the buyer is net +0.5 USDC and the deal account is closed.
2. **The seller delivers.** Job input `Agent402 demo: delivered`. The run is accepted only when `bond_v2_result` came back `verified` with the on-chain output hash and the upper-cased work, and the buyer finishes net −2.5 USDC with the deal account closed.

Balances are read from the fork at the end and compared with those deltas. `wallet_status` must show the same buyer USDC and `confirmAboveUsd` 3 before either scene starts. `--gated` (or `npm run demo:gated`) restores the older per-phase tool list.

Nothing here is a mainnet mode. The example refuses an RPC or an allowed domain that is not `127.0.0.1`, `localhost`, or `::1`. It does not read the throwaway key file. That file stays the temp path printed by `demo.ts --serve` and is deleted when `--serve` stops.

## You need

- Node.js 20 or newer
- This repository installed (`npm install` at the root), so `npx tsx` can run the demo
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) for the live run (the demo's page installs it; this example was run with surfpool 1.9.0)
- A tool-calling chat model reached with an OpenAI-compatible API

`npm test` in this directory does not start Surfpool, does not start a model, and does not need a key.

## Install

From the repository root:

```sh
npm install
cd examples/langchain-bond-agent
npm install
```

Copy the env file and fill in the model. Do not put a wallet key here.

```sh
cp .env.example .env
```

Hosted model:

```sh
OPENAI_API_KEY=sk-...
BOND_AGENT_MODEL=gpt-4o-mini
```

Local OpenAI-compatible server (llama.cpp, Ollama, or another). The key can be any non-empty string; it is not a wallet key.

```sh
OPENAI_BASE_URL=http://127.0.0.1:8080/v1
OPENAI_API_KEY=local
BOND_AGENT_MODEL=qwen2.5-3b-instruct
```

`.env` is not committed. Existing shell variables win over the file.

## Run

Three terminals, from the repository root unless noted.

1. `surfpool start --network mainnet --no-tui`
2. `npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve`

   Leave it running. It prints a JSON block and the path of `mcp-config.json` in a temp folder.

3. In `examples/langchain-bond-agent`:

```sh
npm run demo -- /tmp/bond-v2-demo-XXXX/mcp-config.json
```

`npm start` is the same free-choice run. `npm run demo:gated -- <mcp-config.json>` is the per-phase list.

The path is the one terminal 2 printed. The command, args, and env from that file are passed through. The only env change is `X402_BOND_CONFIRM_ABOVE_USD=3`, and only after the RPC and the allowed domain are both loopback. That is the demo README's local-fork setting for an MCP client that cannot show an elicitation form. The other printed env values are kept.

The process prints both scenes and exits 0 with `both scenes passed`. Ctrl+C in terminal 2 (or `POST http://127.0.0.1:8791/stop`) stops the seller and deletes the throwaway key.

## Tests

```sh
npm test
npm run typecheck
```

`npm test` checks loopback rejection, USDC parsing, the MCP config loader, the gated scenes, and the free-choice loop. The free-choice mock calls `bond_v2_settle` before any deal and a quote against another host, then recovers: the early settle is sent and the foreign URL is not. It also accepts only after a verified result on the delivery scene. The gated checks still cover `confirmation_required`, a result that is not `verified`, a deal left open, and a failed clock move.

## Files

- `src/free.ts` — default LangGraph. All five tools on every step, URL guard, clock move only after a real settle refusal.
- `src/scene.ts` — optional `--gated` graph, one expected tool per phase.
- `src/model.ts` — OpenAI-compatible tool calling via `@langchain/openai`.
- `src/mcp-client.ts` — stdio client for the printed pay-mcp server.
- `src/mcp-config.ts` — reads the demo's JSON and refuses a non-local RPC.
- `src/run.ts` — both scenes, balance cross-check, deal-closed check.
- `check/` — unit checks and the in-memory scenes.

## Versions

Pinned in `package.json`:

- `@langchain/langgraph` 1.7.7
- `@langchain/openai` 1.8.7
- `@langchain/core` 1.5.3
- `@modelcontextprotocol/sdk` 1.32.2
- `zod` 4.6.7
- `tsx` 4.23.15
- `typescript` 5.9.3

The free-choice runs pasted on the pull request used Node.js v22.23.5, Surfpool 1.9.0, and llama.cpp b13077 serving Qwen2.5-7B-Instruct Q4_K_M as `qwen2.5-7b-instruct` at `http://127.0.0.1:8080/v1` (`OPENAI_BASE_URL`, `OPENAI_API_KEY=local`, `BOND_AGENT_MODEL=qwen2.5-7b-instruct`). pay-mcp and `bond-v2-demo` were this repository at `8cbd9ae`. `BOND_AGENT_MODEL` selects another tool-calling model.

Internal review only, not independently audited. Apache-2.0.
