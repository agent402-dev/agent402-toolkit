# CrewAI pre-pay check example

A small, runnable CrewAI example that lets an agent check an x402 paid
endpoint **before** anything pays for it. The agent runs the read-only
`check` command from `@agent402-dev/pay-server`, reads the report, and
answers with the price asked and the number of fixes. Its instructions
forbid paying when `fixes > 0`.

Nothing is paid by this example: the check sends one request to the
endpoint without a payment header, and nothing is signed or paid.

## What the tool does

`tool.py` defines a CrewAI custom tool, `prepay_check`, that runs:

```
npx -y @agent402-dev/pay-server check <url> --json
```

and returns the CLI's JSON report to the agent:

- `fixes` — how many findings a buyer would fail on (`null` if the request itself failed)
- `findings` — the findings, each with `level` (`fix` / `note` / `ok`), `code` and `message`
- `amounts` — the price lines lifted from the `price` findings, e.g. `accepts[0]: Solana mainnet, 0.05 USDC (amount "50000")`
- `signedOrPaid` — always `false`

The tool refuses non-https URLs before running the check. The only
exception is `http://localhost` / `http://127.0.0.1`, so the check can be
tried against a local test server (see `broken402.py` below).

One implementation note: the tool runs `npx` from a neutral working
directory, not from this repository. Inside the toolkit tree, npm
resolves `@agent402-dev/pay-server` to the workspace's own TypeScript
source instead of the published package, and the CLI shim ends up
"not found".

## Install

Needs Python 3.10+ and Node.js 18+ (for `npx`).

```
pip install -r requirements.txt
```

An LLM the agent can talk to. The defaults expect a local
OpenAI-compatible server — no wallet, key, RPC or paid API key is needed
(an LLM API key for a hosted model is fine). Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PREPAY_LLM` | `openai/qwen2.5-1.5b-instruct` | model name (CrewAI/LiteLLM format) |
| `PREPAY_LLM_BASE` | `http://localhost:11434/v1` | API base URL |
| `PREPAY_LLM_KEY` | `sk-local` | API key (a local server ignores it) |

## Run

Against a live x402 endpoint:

```
python main.py https://agent402-tx-receipts.agent402-ebc.workers.dev/x402/receipts?signatures=5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW
```

Output from the verification run below:

```
The price is 50000 (base units) and there are 0 fixes. You will not pay.
```

(50000 base units is the 0.05 USDC the endpoint asks for; the agent
itself never pays anything in this example.)

Against a local server that answers a broken 402 — `broken402.py`
(about 20 lines) serves one whose amount is `0` and whose Solana option
has no `feePayer`:

```
python broken402.py &                 # http://127.0.0.1:8402/paid
python main.py http://127.0.0.1:8402/paid
```

Output from the verification run below:

```
The price asked is 0, and there are 2 fixes. I will not pay.
```

## Verification

Run by the author on 2026-12-05 with:

- Python 3.12.3, crewai 1.15.50 (see `requirements.txt`), Node v24.22.1
- `@agent402-dev/pay-server` 0.15.0 via `npx` (the published package)
- LLM: Qwen2.5-1.5B-Instruct (Q4_K_M GGUF) served locally by Ollama
  0.40.21 at `http://localhost:11434/v1` — no paid API key

Both runs above are the agent's actual printed answers. The tool was
also exercised directly: the broken server reports `fixes: 2`
(`amount_zero`, `fee_payer`), the live endpoint reports `fixes: 0`, and
a plain `http://` URL for a public host is refused before any request.
