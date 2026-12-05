# Example: pre-pay check of an x402 endpoint in a Mastra agent

A small, runnable [Mastra](https://mastra.ai) example that checks an x402 paid endpoint before anything pays for it. The agent has one tool — the pre-pay check from `@agent402-dev/ai-sdk-tools` — and no way to pay: it reports the price and the number of fixes, and states whether it would pay.

Nothing is paid: the check sends one request without a payment header, nothing is signed, and no wallet, key or RPC is needed.

## Files

| File | What it does |
| --- | --- |
| `src/index.ts` | A Mastra tool (`createTool`) whose `execute` calls `runCheck402({ url })` from `@agent402-dev/ai-sdk-tools` (with `allowLocal: true`, so the local test server below can be checked; public URLs still have to be https), plus one agent whose instructions say: do not pay when `fixes > 0`. |
| `package.json` | Pinned versions (below). |
| `broken402.mjs` | ~20-line local server that answers a broken 402 (its `resource.url` is http), for the local test below. |

## Install

Needs Node 20+ and an OpenAI API key for the agent's LLM (the check itself needs no key of any kind):

```bash
cd examples/mastra-prepay-check
npm install
export OPENAI_API_KEY=...   # LLM only
```

## Run

Against a live x402 endpoint:

```bash
npm start -- https://<a live x402 endpoint>
```

One live endpoint you can try is the toolkit's own hosted check402 route (0.01 USD per request, USDC on Solana or Base):

```bash
npm start -- "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"
```

The agent prints its answer with the price and `fixes: 0` when the endpoint's 402 is clean.

Against a local server that answers a broken 402:

```bash
node broken402.mjs &                            # http://127.0.0.1:8402/paid
npm start -- http://127.0.0.1:8402/paid         # the agent says it will not pay
```

The broken 402's payment option is fine but its `resource.url` is http, which is one `fix` finding — and the agent's rule is: do not pay when `fixes > 0`.

## Result fields

The tool returns the `runCheck402` result:

```json
{
  "url": "https://seller.example.com/paid",
  "method": "GET",
  "fixes": 0,
  "findings": [{ "level": "ok", "code": "price", "message": "accepts[0]: Solana mainnet, 0.002 USDC (amount \"2000\")." }],
  "usdcAmounts": ["2000"],
  "signedOrPaid": false
}
```

- `fixes`: number of findings a buyer will fail on; `null` (with an `error` field) when the request itself failed or the URL was refused before any request.
- `findings`: `fix` first, then `note`, then `ok`; each has `level`, `code`, `message`.
- `usdcAmounts`: USDC base units the 402 asks for, one per USDC payment option (1000000 = 1 USDC).
- `signedOrPaid`: always `false` — one request, no payment header, nothing signed or paid.

## Versions used

Mastra `@mastra/core` 1.87.0 · `@agent402-dev/ai-sdk-tools` 0.1.0 · zod 4.6.7 · runs with tsx 4.23.15 on Node 24 · model `openai/gpt-5-mini` (via `OPENAI_API_KEY`). The author ran the tool against a live endpoint and the local broken-402 server above.

Apache-2.0, same as the repository.
