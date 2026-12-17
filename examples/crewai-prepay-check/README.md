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
npx -y @agent402-dev/pay-server check <url> --json
```

and returns the CLI's JSON report to the agent:

- `fixes` — how many things about the endpoint's 402 answer need fixing.
- `findings` — one entry per check (`level`, `code`, `message`),
  including the price of each payment option (for example
  "Solana mainnet, 0.05 USDC").
- `signedOrPaid` — always `false` for a check.
- `verdict` — a deterministic pay / do-not-pay gate: `ok` (clean check),
  `fixes` (the endpoint must not be paid), or `unknown` (refused, error,
  or no parseable report). The verdict is fail-closed: anything that is
  not a clean report is `unknown`, never `ok`.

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

CrewAI needs an LLM key in the environment (for example
`OPENAI_API_KEY`). The model defaults to `gpt-4o-mini`; set
`CREWAI_MODEL` to use another model (anything CrewAI/LiteLLM accepts,
for example `ollama/llama3.2:3b` for a local model).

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

## Standalone check (`--check-only`)

The same check can run without CrewAI and without an LLM — useful for
scripts, CI, and a quick manual look:

```sh
python main.py --check-only https://agent402-tx-receipts.agent402-ebc.workers.dev/x402/receipts
python main.py --check-only http://127.0.0.1:8402/paid   # with local_broken402.py
```

It prints the full JSON result and exits with the verdict:

| exit code | verdict | meaning |
|---|---|---|
| 0 | `ok` | the endpoint is payable as listed |
| 3 | `fixes` | the endpoint must not be paid |
| 1 | `unknown` | refused, errored, or no parseable report |

`--check-only` needs a bare Python 3.10+ interpreter; `crewai` is not
imported for this path.

## Caching

Check results are cached **in memory for the life of the process**
(default TTL 5 minutes, `CACHE_TTL_SECONDS` in `tool.py`). Nothing is
written to disk: a pay / do-not-pay decision must not depend on a file
any local process could edit. Refused and unknown results are never
cached, so a transient CLI error does not stick around for a TTL.
Cached entries are marked `"cached": true` in the result.

## Tests

Regression tests for the verdict, the refusals, the cache and the
exit codes. They mock the `npx` subprocess, so they need no network,
no Node, and no third-party packages — they run on a bare
`python -m unittest` from a clean checkout:

```sh
python -m unittest test_tool -v
```

## Files

- `tool.py` — the CrewAI custom tool (the check itself).
- `main.py` — one agent, one task: check a URL from the command line
  and report price, fixes and verdict.
- `local_broken402.py` — a ~20-line server answering a broken 402, for
  the will-not-pay case.
- `test_tool.py` — regression tests (stdlib only, mocked subprocess).
- `requirements.txt` — pinned versions.

## Versions used to run this example

- Python 3.12.3, crewai 1.15.50 (see `requirements.txt`)
- Node v24.22.1, `@agent402-dev/pay-server` 0.15.6 (exact version in `tool.py`, fetched by `npx`; the CLI gets only the environment npx needs)
- The tool checks only the origin given on the command line (scheme, host and port)
- On Windows run it under WSL: the tool starts `npx` without a shell, and Windows only has `npx.cmd`
- Model: see the pull request description for the model the runs were
  made with.
