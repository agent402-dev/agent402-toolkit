# CrewAI: check an x402 endpoint before the agent pays

A CrewAI agent with one tool, `prepay_check`. It reads an x402 endpoint's 402 the way a buyer's
agent reads it, reports the price and the number of fixes, and does not pay when `fixes > 0`.

The tool runs the free pay-server check:

```
npx -y @agent402-dev/pay-server check <url> --json
```

That is one GET to the URL without a payment header. **Nothing is signed or paid, no wallet or key
is read, and the agent has no payment tool.** No wallet, RPC or paid API key is needed.

The tool runs the check outside any Node project: `npx` would otherwise run a local package with
the same name (this repository has one) instead of the published check.

## What the tool returns

The CLI's JSON, unchanged: `fixes` (how many findings stop a buyer), `findings` (each `ok`, `note`
or `fix`), and the USDC amounts the endpoint asks. Against a live x402 endpoint (`fixes: 0`):

```json
{
  "url": "https://…/x402/check402?url=…",
  "fixes": 0,
  "findings": [
    { "level": "ok", "code": "price", "message": "accepts[0]: Solana mainnet, 0.01 USDC (amount \"10000\")." }
  ],
  "signedOrPaid": false
}
```

(findings abridged.)

The agent is told to answer with the price and `Pay: yes/no`, and never `yes` when `fixes > 0` or
when the check itself failed. It refuses URLs that are not https before starting the check; http is
allowed only on `127.0.0.1`/`localhost`, the same rule the CLI applies.

## Install and run

Needs Python 3.10-3.13 (CrewAI does not support 3.14 yet) and Node.js 18+ for `npx`.

```
python -m venv .venv
.venv/bin/pip install -r requirements.txt      # Windows: .venv\Scripts\pip install -r requirements.txt
```

Point it at a live x402 endpoint, for example the toolkit's own paid check route (0.01 USD; the
check still sends no payment):

```
export OPENAI_API_KEY=…                        # Windows: set OPENAI_API_KEY=…
python main.py "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https%3A%2F%2Fexample.com"
```

To see the agent refuse, start the local server that answers a broken 402 (402 with no
`PAYMENT-REQUIRED` header) in another terminal:

```
python broken_402_server.py
python main.py http://127.0.0.1:8402/paid
```

The check reports one fix (`header_missing`), so the agent answers `Pay: no` and names the fix.

## Model

`MODEL` picks the LiteLLM model, default `gpt-4o-mini` (with `OPENAI_API_KEY` set). Any provider
LiteLLM supports works, with that provider's key in the environment:

```
MODEL=anthropic/claude-3-5-haiku-latest python main.py https://…
```

The example turns CrewAI's trace upload off (`CREWAI_TRACING_ENABLED=false`), so a run sends
nothing but the one check request.

## Ran and verified

- `crewai==1.15.50`, Node.js 24.15.0, npm 11.12.1, Python 3.12.10 on Windows 11.
- `prepay_check` against the live check route above: `fixes: 0`, price `0.01 USDC`; against
  `broken_402_server.py`: `fixes: 1`, `header_missing`.
- The CrewAI agent loop (tool call, JSON back to the agent, final answer) was run against a local
  OpenAI-compatible stub in place of a hosted model: no hosted model key was available on this
  machine. Run it with your own model to see a hosted model's wording; the tool output is the same.
