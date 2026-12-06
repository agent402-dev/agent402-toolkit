# Mastra Pre-Pay Check Example

Checks an x402 paid endpoint in a Mastra agent before anything pays for it.

**Nothing is paid:** `runCheck402` sends a single request with no payment header, nothing is signed or paid, and no wallet key or RPC is read.

## Install

```bash
npm install
```

## Run

Set an LLM API key for your chosen model (default is `openai/gpt-6.2-sol`, which uses `OPENAI_API_KEY`; you can override with `MASTRA_MODEL`, e.g. `google/gemini-3.8-flash` with `GOOGLE_API_KEY` or `anthropic/claude-haiku-5-5` with `ANTHROPIC_API_KEY`):

```bash
export OPENAI_API_KEY=your-api-key
npm start -- https://<a-live-x402-endpoint>
```

## Result fields

The `check-402` tool returns `Check402Result` from `@agent402-dev/ai-sdk-tools`:
- `url`: Checked endpoint URL
- `method`: HTTP method used (`GET` or `POST`)
- `fixes`: Number of `"fix"` findings (`0` when valid; `null` if the request itself failed)
- `findings`: List of findings (`fix` first, then `note`, then `ok`)
- `usdcAmounts`: USDC amounts (in base units) requested by the 402 response
- `error`: Optional error message if the request failed
- `signedOrPaid`: Always `false`

The agent is instructed not to pay whenever `fixes > 0`.

## Versions

- `@mastra/core`: `1.87.0`
- `@agent402-dev/ai-sdk-tools`: `0.1.2`
- Default model: `openai/gpt-6.2-sol` (configurable via `MASTRA_MODEL`)
