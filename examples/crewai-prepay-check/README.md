# Example: pre-pay check of an x402 endpoint in a CrewAI agent

A CrewAI agent that checks an x402 paid endpoint **before** anything pays for it. The agent has one custom tool that runs the toolkit's checker CLI, reads the price and the number of fixes, and follows one rule: **do not pay when `fixes > 0`**.

Nothing is paid by this example. There is no wallet, key or RPC here — the check is the whole point: a buying agent should only reach for its wallet after a check like this comes back with `fixes: 0`.

## Files

| File | What it does |
| --- | --- |
| `tool.py` | The CrewAI custom tool (`check_x402_endpoint`). Runs `npx -y @agent402-dev/pay-server check <url> --json` and returns the JSON report to the agent. Refuses non-https URLs before the CLI is even started (http is allowed for localhost, for the local demo below — the CLI makes the same exception). |
| `main.py` | Builds one agent with that tool and one task: check the URL given on the command line and answer with the price, the fixes count, and a pay / will-not-pay decision. |
| `broken402.py` | A ~20-line local server that answers a broken 402 (no `PAYMENT-REQUIRED` header), for the negative demo. |

## Install

Needs Python 3.10+ and Node 18+ (for `npx`).

```sh
cd examples/crewai-prepay-check
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

The agent needs an LLM key for CrewAI — set `OPENAI_API_KEY`, or point CrewAI at another provider. To pick the model explicitly, set `CREWAI_EXAMPLE_MODEL` (for example `CREWAI_EXAMPLE_MODEL=gpt-4o-mini`). No wallet, payment key or RPC is needed.

## Run it against a live x402 endpoint

The toolkit developer's hosted check route is itself a live x402 endpoint (0.01 USDC on Solana and Base), so it works as the demo target:

```sh
python main.py "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"
```

The agent's answer names the price from the report and `fixes: 0`:

```json
{
  "url": "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com",
  "fixes": 0,
  "findings": [
    { "level": "ok", "code": "price", "message": "accepts[0]: Solana mainnet, 0.01 USDC (amount \"10000\")." },
    { "level": "ok", "code": "price", "message": "accepts[1]: Base, 0.01 USDC (amount \"10000\")." }
  ],
  "signedOrPaid": false
}
```

## Run it against a broken 402

```sh
python broken402.py &                 # serves http://127.0.0.1:8402/paid
python main.py http://127.0.0.1:8402/paid
```

The check reports `fixes: 1` (`HTTP 402 without a PAYMENT-REQUIRED header`), and the agent says it will not pay.

## What the tool returns

The CLI's JSON report, passed through untouched:

- `fixes` — how many findings are level `fix`. Anything above 0 means a buyer's agent cannot pay as-is, and this agent refuses to pay.
- `findings` — one entry per check (`level`: `fix` / `note` / `ok`, a `code`, and a `message`). The price appears in the `price` findings when the endpoint answers a readable 402.
- `signedOrPaid` — always `false` here: the check sends one request with no payment header, and nothing is signed or paid.

If the URL is not https (and not localhost), the tool refuses before starting the CLI and returns an `error` report with `fixes: null` instead.

## Versions used

Python 3.12.3, CrewAI 1.15.50 (pinned in `requirements.txt`), Node v24.22.1, `@agent402-dev/pay-server` 0.15.0 (fetched by `npx -y` at run time).
