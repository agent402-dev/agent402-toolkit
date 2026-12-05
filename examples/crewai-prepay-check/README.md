# Example: pre-pay check of an x402 endpoint in a CrewAI agent

A small, runnable [CrewAI](https://docs.crewai.com) example that lets an agent check an x402 paid endpoint **before** anything pays for it. The agent has one tool — the pre-pay check — and no way to pay: it reports the price and the number of fixes, and states whether it would pay.

Nothing is paid: the check sends one request without a payment header, nothing is signed, and no wallet, key or RPC is read or needed.

## Files

| File | What it does |
| --- | --- |
| `tool.py` | CrewAI tool (`Check402Tool`) that runs `npx -y @agent402-dev/pay-server check <url> --json` and returns the JSON to the agent. Non-https URLs are refused before the CLI is started (http is allowed only for `localhost` / `127.0.0.1`, the same exception the check itself makes, so the local test below works). It runs `npx` from a scratch directory so an enclosing npm workspace — this repository is one — cannot shadow the published package. |
| `main.py` | One agent + one task: check the URL given on the command line, then answer with the price, the fixes count, and pay / will-not-pay. The agent's instructions say: do not pay when `fixes > 0`. |
| `broken402.py` | ~20-line local server that answers a broken 402 (its `resource.url` is http), for the local test below. |
| `requirements.txt` | Pinned Python dependency: `crewai==1.15.50`. |

## Install

Needs Python 3.10–3.13, Node 18+ (for `npx`), and an OpenAI API key for the agent's LLM (the check itself needs no key of any kind):

```bash
cd examples/crewai-prepay-check
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export OPENAI_API_KEY=...   # LLM only
```

## Run

Against a live x402 endpoint:

```bash
python main.py https://<a live x402 endpoint>
```

One live endpoint you can try is the toolkit's own hosted check402 route (0.01 USD per request, USDC on Solana or Base):

```bash
python main.py "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"
```

The agent prints its answer with the price and `fixes: 0` when the endpoint's 402 is clean.

Against a local server that answers a broken 402:

```bash
python broken402.py &                              # http://127.0.0.1:8402/paid
python main.py http://127.0.0.1:8402/paid          # the agent says it will not pay
```

The broken 402's payment option is fine but its `resource.url` is http, which is one `fix` finding — and the agent's rule is: do not pay when `fixes > 0`.

## What the tool returns

The CLI's JSON, unchanged:

```json
{
  "url": "https://seller.example.com/paid",
  "fixes": 0,
  "findings": [{ "level": "ok", "code": "price", "message": "accepts[0]: Solana mainnet, 0.002 USDC (amount \"2000\")." }],
  "signedOrPaid": false
}
```

- `fixes`: number of findings a buyer will fail on (`null`, with an `error` field, when the request itself failed or the URL was refused).
- `findings`: `fix` first, then `note`, then `ok`; each has `level`, `code`, `message`. The price is the message of the finding with code `price` (USDC amounts are also spelled out there, in USDC and in base units).
- `signedOrPaid`: always `false` — one request, no payment header, nothing signed or paid.

## Versions used

CrewAI 1.15.50 · the check CLI is `@agent402-dev/pay-server` fetched by `npx` (0.15.0 at the time of writing) · model `gpt-5-mini` (OpenAI, via `OPENAI_API_KEY`) · developed on Python 3.12 / Node 24. The author ran the tool against a live endpoint and the local broken-402 server above.

Apache-2.0, same as the repository.
