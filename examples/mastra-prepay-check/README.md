# Mastra: check an x402 endpoint before paying it

A Mastra agent with one tool, `check_x402_endpoint` (`createTool`), that calls `runCheck402({ url })` from
[`@agent402-dev/ai-sdk-tools`](../../packages/ai-sdk-tools) and returns its result. The agent's instructions say:
**do not pay when `fixes > 0`** (nor when `fixes` is `null`, i.e. the check was refused or failed).

**Nothing is paid:** the check sends one request without a payment header; nothing is signed or paid, and no key or wallet is read.

## Install

Needs Node.js 22.13+ (Mastra's requirement).

```sh
cd examples/mastra-prepay-check
npm install
export GOOGLE_GENERATIVE_AI_API_KEY=...   # the LLM key; no wallet, RPC or paid API key is needed
```

The model is `google/gemini-3.5-flash-lite` by default. Set `MODEL` to use another Mastra model id,
e.g. `MODEL=openai/gpt-4o-mini` with `OPENAI_API_KEY`.

## Run

A live x402 endpoint (the toolkit's paid check402 route, 0.01 USDC; it is only checked, not paid):

```sh
npm start -- "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"
```

```
price: Solana mainnet or Base, 0.01 USDC (10000 base units).
fixes: 0
decision: will pay because there are no fixes required (`fixes: 0`) and all checks passed successfully.
```

A local endpoint that answers a broken 402 (its `PAYMENT-REQUIRED` header is not base64 JSON):

```sh
npm run broken-402 &
npm start -- http://127.0.0.1:4021/paid
```

```
price: none (no USDC amounts returned)
fixes: 1 (header_undecodable: PAYMENT-REQUIRED is not base64 JSON that @x402/core can decode)
decision: will not pay because fixes > 0 (the endpoint has decoding issues with its payment requirement header).
```

The agent's wording varies from run to run; the decision follows `fixes`.

## Result fields

`runCheck402` returns:

| Field | Meaning |
| --- | --- |
| `url`, `method` | What was checked (`GET`). |
| `fixes` | Number of `fix` findings: problems a paying client hits. `0` means it can be paid. `null` when the URL was refused or the request failed (see `error`). |
| `findings` | `{level, code, message}` items, `fix` first, then `note`, then `ok`. The `price` findings give network, asset and amount of each `accepts` option. |
| `usdcAmounts` | The USDC amounts the 402 asks for, in base units (6 decimals). |
| `error` | Why the check did not run, if it did not. |
| `signedOrPaid` | Always `false`. |

URLs that are not public https are refused before any request. The example passes `allowLocal: true`, which also lets the
check reach `http://127.0.0.1` and `http://localhost` for the local server above; drop it to check public https URLs only.
`npm test` checks the refusal and a local broken 402 without an LLM key.

## Files

- `src/tool.ts`: the `createTool` tool.
- `src/agent.ts`: the agent and the pay rule.
- `src/index.ts`: `npm start -- <url>`.
- `src/broken402Server.ts`: the local broken 402.
- `src/tool.test.ts`: tests that need no LLM key.

## Versions used

`@mastra/core` 1.87.0, model `google/gemini-3.5-flash-lite` (through Mastra's model router), `@agent402-dev/ai-sdk-tools` 0.1.0
(with `@agent402-dev/pay-server` 0.15.0), zod 4.6.7, tsx 4.23.15, Node.js 24.22.1, npm 11.21.1.
