# LangChain bond agent

A [LangGraph](https://docs.langchain.com/oss/javascript/langgraph) buyer that takes one Agent402 Bond v2 job from the local demo seller. The model calls `@agent402-dev/pay-mcp` over stdio MCP. Two scenes run against one `demo.ts --serve` session:

1. **The seller does not deliver.** Job input `no-deliver`. The buyer quotes, opens the deal (buyer −0.2 USDC, seller bond −0.5 USDC), sees `not_delivered`, and is refused by `bond_v2_settle` before the deadline. The harness then `POST`s `/fork/advance`. The buyer settles with no further confirmation and receives +0.7 USDC (its deposit plus the seller bond). Net +0.5 USDC.
2. **The seller delivers.** Job input `Agent402 demo: delivered`. `bond_v2_result` must come back `verified` with the on-chain output hash and the upper-cased work. Only then does the buyer call `bond_v2_accept` and `bond_v2_settle`. Buyer net −2.5 USDC, seller net +2.5 USDC, and the deal account is closed.

The graph checks every tool argument before the call is sent. A URL other than the demo seller, a different job input, or a different deal address is not forwarded. `bond_v2_accept` is not called unless the result is `verified`. Balances are read from the fork and compared with those deltas. `wallet_status` must show the same buyer USDC and `confirmAboveUsd` 3 before either scene starts.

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
npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json
```

The path is the one terminal 2 printed. The command, args, and env from that file are passed through. The only env change is `X402_BOND_CONFIRM_ABOVE_USD=3`, and only after the RPC and the allowed domain are both loopback. That is the demo README's local-fork setting for an MCP client that cannot show an elicitation form. The other printed env values are kept.

The process prints both scenes and exits 0 with `both scenes passed`. Ctrl+C in terminal 2 (or `POST http://127.0.0.1:8791/stop`) stops the seller and deletes the throwaway key.

## Tests

```sh
npm test
npm run typecheck
```

`npm test` checks loopback rejection, USDC parsing, the MCP config loader, and both scenes against an in-memory fork. The in-memory run also covers a model that calls the wrong tool, a `confirmation_required` open (nothing is signed and the clock is not moved), a result that is not `verified` (accept is not called), a deal account left open, a failed clock move, and a tool argument whose URL is not the seller.

## Files

- `src/scene.ts` — LangGraph (`begin` → `model` → `tools`, and `clock` for the no-delivery wait).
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

The run pasted in the pull request used Node.js v22.23.5, Surfpool 1.9.0, and llama.cpp b13077 serving Qwen2.5-3B-Instruct Q4_K_M as `qwen2.5-3b-instruct` at `http://127.0.0.1:8080/v1` (`OPENAI_BASE_URL`, `OPENAI_API_KEY=local`, `BOND_AGENT_MODEL=qwen2.5-3b-instruct`). pay-mcp and `bond-v2-demo` were this repository at `8cbd9ae`. Any other tool-calling model that speaks the OpenAI chat API can be selected with `BOND_AGENT_MODEL`.

Internal review only, not independently audited. Apache-2.0.
