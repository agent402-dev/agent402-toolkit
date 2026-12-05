# Mastra pre-pay check example

A small, runnable Mastra example that checks an x402 paid endpoint
**before** anything pays for it. The agent's tool calls
`runCheck402({ url })` from `@agent402-dev/ai-sdk-tools`, and the agent
answers with the price asked and the number of fixes. Its instructions
forbid paying when `fixes > 0`.

Nothing is paid by this example: the check sends one request to the
endpoint without a payment header, and nothing is signed or paid.

## What the tool returns

`runCheck402` resolves to a `Check402Result`:

- `url`, `method` — what was checked
- `fixes` — how many findings a buyer would fail on (`null` if the request itself failed)
- `findings` — the findings, each with `level` (`fix` / `note` / `ok`), `code` and `message`
- `usdcAmounts` — the USDC amounts (base units) the 402 asks for, one per USDC payment option
- `error` — set when the URL was refused or the request failed
- `signedOrPaid` — always `false`

Non-https URLs are refused before any request. The tool is created with
`allowLocal: true`, which additionally permits `http://localhost` /
`http://127.0.0.1` so the check can be tried against a local test server
(see `broken402.mjs` below); every other non-https URL is still refused.

## Install

Needs Node.js 18+.

```
npm install
```

An LLM the agent can talk to. The defaults expect a local
OpenAI-compatible server — no wallet, key or RPC is needed (an LLM API
key for a hosted model is fine). Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PREPAY_MODEL` | `qwen2.5-1.5b-instruct` | model id |
| `PREPAY_LLM_BASE` | `http://localhost:11434/v1` | OpenAI-compatible API base URL |
| `PREPAY_LLM_KEY` | `sk-local` | API key (a local server ignores it) |

## Run

Against a live x402 endpoint:

```
npm start -- https://agent402-tx-receipts.agent402-ebc.workers.dev/x402/receipts?signatures=5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW
```

Output from the verification run below:

```
The endpoint asks for 0.05 USDC each. The fixes count is 0, so you would not pay.
```

(The agent itself never pays anything in this example; the line means
the check passed and payment is a separate step this example does not take.)

Against a local server that answers a broken 402 — `broken402.mjs`
serves one whose amount is `0` and whose Solana option has no
`feePayer`:

```
node broken402.mjs &                  # http://127.0.0.1:8402/paid
npm start -- http://127.0.0.1:8402/paid
```

Output from the verification run below:

```
The endpoint asks for a price of 0 USDC. There are 2 fixes that a buyer would fail on.

I will not pay. Fixes count: 2.
```

## Verification

Run by the author on 2026-12-05 with:

- Node v24.22.1, `@mastra/core` 1.87.0, `@agent402-dev/ai-sdk-tools`
  0.1.0 (which uses `@agent402-dev/pay-server` 0.15.0) — see
  `package.json` for the pinned versions; `npm run typecheck` passes
- LLM: Qwen2.5-1.5B-Instruct (Q4_K_M GGUF) served locally by Ollama
  0.40.21 at `http://localhost:11434/v1` — no paid API key

Both runs above are the agent's actual printed answers.
`runCheck402` was also exercised directly: the broken server reports
`fixes: 2`, the live endpoint reports `fixes: 0` with
`usdcAmounts: ["50000", "50000"]`, and a plain `http://` URL for a
public host is refused with `Only https URLs are checked.`
