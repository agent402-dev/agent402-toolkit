# CrewAI pre-pay check example

A small, runnable example that lets a CrewAI agent check an x402 paid
endpoint **before** anything pays for it. The agent has one tool — the
pre-pay check — and no wallet and no way to pay. Its instructions say:
do not pay when `fixes > 0`.

Nothing is paid by this example: the check sends one request without a
payment header, signs nothing, and reads no key.

## What the tool does

`tool.py` defines `PrepayCheckTool`, a CrewAI custom tool that runs

```sh
npx -y @agent402-dev/pay-server@0.15.6 check <url> --json
```

and returns the CLI's JSON report to the agent:

- `fixes` — how many things about the endpoint's 402 answer need fixing.
- `findings` — one entry per check (`level`, `code`, `message`),
  including the price of each payment option (for example
  "Solana mainnet, 0.05 USDC").
- `signedOrPaid` — always `false` for a check.

Only https URLs are checked. Plain http is accepted on loopback
(localhost, 127.0.0.1, ::1) so the local test server below can be used —
the same carve-out the CLI itself makes. Any other http URL is refused
by the tool before the CLI is even started.

## Install

Needs Python 3.10+ and Node 18+ (for `npx`).

```sh
python -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

CrewAI needs an LLM API key in the environment. With an OpenAI key,
the model defaults to `gpt-4o-mini`. With a Google AI Studio key, set
`GOOGLE_API_KEY`; the example then defaults to
`gemini/gemini-3.5-flash-lite`. You can override the model with
`CREWAI_MODEL`. Do not put an API key in the source code.

For example, to use Google Gemini:

```sh
export GOOGLE_API_KEY="your-google-ai-studio-key"
python main.py http://127.0.0.1:8402/paid
```

## Running inside Firejail

Create and use the virtual environment inside the Firejail shell; this
keeps Python dependencies out of the system installation:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

The Firejail profile must allow `npx` to reach the npm registry and the
selected endpoint over HTTPS. For the local test, the server and agent
must share a network namespace that allows loopback traffic to
`127.0.0.1:8402`. If the profile blocks either requirement, use an
approved profile that permits them; do not disable Firejail. This
example does not change Firejail settings.

## Run

Against a live x402 endpoint (one of the toolkit developer's services,
0.05 USDC per request — the check itself pays nothing):

```sh
python main.py https://agent402-tx-receipts.agent402-ebc.workers.dev/x402/receipts
```

The agent's answer reports the price and `fixes: 0`.

Against a local server that answers a broken 402:

```sh
python local_broken402.py          # serves http://127.0.0.1:8402/paid
python main.py http://127.0.0.1:8402/paid
```

The check reports `fixes: 1` (the `PAYMENT-REQUIRED` header cannot be
decoded) and the agent says it will not pay.

## Files

- `tool.py` — the CrewAI custom tool (the check itself).
- `main.py` — one agent, one task: check a URL from the command line
  and report price, fixes and verdict.
- `local_broken402.py` — a ~20-line server answering a broken 402, for
  the will-not-pay case.
- `requirements.txt` — pinned versions.

## Versions used to run this example

- Python 3.12.3
- crewai 1.15.50, google-genai 1.65.0, pydantic 2.12.5,
  openai 2.30.0, setuptools 80.9.0
- Node v24.22.1
- `@agent402-dev/pay-server` 0.15.6 (exact version in `tool.py`; fetched by `npx`)
- The tool checks only the origin given on the command line (scheme, host and port)
- On Windows run it under WSL: the tool starts `npx` without a shell, and Windows only has `npx.cmd`
- Model: `gpt-4o-mini` by default, or Gemini 3.5 Flash-Lite when `GOOGLE_API_KEY` is
  set; configurable with `CREWAI_MODEL`.
