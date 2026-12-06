# Mastra x402 pre-pay check example

A runnable Mastra agent that checks an x402 paid endpoint **before** paying.

## Install

```bash
npm install
```

Set your LLM key (e.g. `OPENAI_API_KEY`).

## Run

```bash
npm start -- https://<a-live-x402-endpoint>
```

The tool calls `runCheck402({ url })` once, then the agent answers with the price and `fixes` count.

## Result fields

The tool returns JSON with `fixes`, `findings`, and `amounts`. If `fixes > 0`, the agent says it will **not** pay.

## Important

Nothing is paid, signed, or charged. No wallet, key, or RPC is used (only the LLM key). Mastra `@mastra/core@0.9.0`, model `openai/gpt-4o-mini`.
