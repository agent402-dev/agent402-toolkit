# CrewAI x402 pre-pay check example

A runnable example where a CrewAI agent checks an x402 paid endpoint **before** paying.

## Install

```bash
pip install -r requirements.txt
```

Requires Node 18+ (for `npx`). Set your CrewAI LLM key in the environment (e.g. `OPENAI_API_KEY`).

## Run

```bash
python main.py https://<a-live-x402-endpoint>
```

The agent runs `npx -y @agent402-dev/pay-server check <url> --json` once, then answers with the price and `fixes` count.

## What it returns

- `fixes: 0` → the agent reports the price and is willing to proceed.
- `fixes > 0` → the agent says it will **not** pay.
- non-https URL → the tool refuses and never starts the check.

## Important

Nothing is paid, signed, or charged. No wallet, key, or RPC is used (only the CrewAI LLM key).
