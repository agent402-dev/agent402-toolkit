# CrewAI: check an x402 endpoint before paying it

A CrewAI agent with one custom tool, `check_x402_endpoint`, that runs

```sh
npx -y @agent402-dev/pay-server@0.15.0 check <url> --json
```

and hands the JSON report to the agent. The agent's instructions say: **do not pay when `fixes > 0`**.

**Nothing is paid:** the check sends one request without a payment header; nothing is signed or paid, and no key or wallet is read.

## Install

Needs Python 3.10–3.13 and Node.js 18+ (for `npx`).

```sh
cd examples/crewai-prepay-check
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
export GEMINI_API_KEY=...   # the LLM key for CrewAI; no wallet, RPC or paid API key is needed
```

Any CrewAI model works: set `MODEL` (default `gemini/gemini-3.5-flash-lite`), e.g. `MODEL=openai/gpt-4o-mini` with `OPENAI_API_KEY`.

## Run

A live x402 endpoint (the toolkit's paid check402 route, 0.01 USDC; it is only checked, not paid):

```sh
python main.py "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"
```

```
price: Solana mainnet, 0.01 USDC (amount "10000"); Base, 0.01 USDC (amount "10000")
fixes: 0
fix findings: none
decision: will pay. The endpoint has 0 fixes and can be successfully paid by a paying client.
```

A local endpoint that answers a broken 402 (its `PAYMENT-REQUIRED` header is not base64 JSON):

```sh
python broken_402_server.py &
python main.py http://127.0.0.1:4021/paid
```

```
ERROR:root:Google Gemini API error: 503 - This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.
ERROR:crewai.flow.runtime:Error executing listener call_llm_native_tools: 503 UNAVAILABLE. {'error': {'code': 503, 'message': 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.', 'status': 'UNAVAILABLE'}}
price: none found (endpoint returned header_undecodable error)
fixes: 1
fix findings: [
  {
    "code": "header_undecodable",
    "level": "fix",
    "message": "PAYMENT-REQUIRED is not base64 JSON that @x402/core can decode."
  }
]
decision: will not pay because fixes > 0 (specifically, the endpoint has configuration/header decoding issues).
```

The agent's wording varies from run to run; the decision follows `fixes`.

## What the tool returns

The CLI's JSON report, unchanged:

| Field | Meaning |
| --- | --- |
| `url` | The URL that was checked. |
| `fixes` | Number of `fix` findings: problems a paying client hits. `0` means it can be paid. |
| `findings` | `{level, code, message}` items, `level` is `fix`, `note` or `ok`. The `price` findings give network, asset and amount for each `accepts` option. |
| `signedOrPaid` | Always `false`. |

Non-https URLs are refused before the CLI is started (`{"fixes": 1, "refused": "..."}`). As in the CLI, plain http is accepted only on `localhost` and `127.0.0.1`, for a local test server. `python -m unittest test_tool.py` checks this without an LLM key.

## Files

- `tool.py`: the CrewAI tool (`Check402Tool`) and `run_check402(url)`.
- `main.py`: the agent, its task and the pay rule.
- `broken_402_server.py`: the local broken 402 (standard library only).
- `test_tool.py`: the URL refusal, without npx or an LLM.

## Versions used

Run with crewai 1.15.50 (`crewai[google-genai]`, google-genai 1.65.0), model `gemini/gemini-3.5-flash-lite`, Python 3.12.16, Node.js 24.22.1 / npm 11.21.1, `@agent402-dev/pay-server` 0.15.0.
