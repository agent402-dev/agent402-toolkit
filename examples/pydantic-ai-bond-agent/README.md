# PydanticAI Bond v2 buyer agent

A runnable [PydanticAI](https://ai.pydantic.dev/) example where a single agent connected directly to `@agent402-dev/pay-mcp` over stdio MCP buys Bond v2 jobs on a local Surfpool mainnet fork, using goal-level prompts with no hardcoded tool names or per-step tool restrictions.

Both outcomes run against one `demo.ts --serve` session:

1. **No delivery (`no-deliver`)** — the agent checks its USDC balance, quotes and opens a deal (locking the `0.2 USDC` buyer deposit), verifies nothing arrived, and attempts early settlement before the deadline (refused). The harness moves the local fork clock past `deliver_by + grace` via `POST http://127.0.0.1:8791/fork/advance`, and the agent settles to recover its deposit plus the seller's bond (`+0.7 USDC`, net `+0.5 USDC`).
2. **Delivered (`hello bond v2`)** — the agent opens a second deal, fetches and verifies the delivered result (`HELLO BOND V2`) against the on-chain output hash, accepts the work, and settles/closes the deal (buyer net `-2.5 USDC`).

The script exits non-zero if any protocol check or expected USDC balance delta fails.

## Safety and guards

- **Local fork only**: refuses any non-loopback host (`127.0.0.1`, `localhost`, `::1`) for `--seller-url`, `BOND_RPC`, `X402_RPC_URL`, `X402_ALLOWED_DOMAINS`, and every `url` / `sellerUrl` tool argument before execution.
- **No key-file reads**: `agent.py` passes `command`, `args`, and `env` from the `demo.ts --serve` JSON config unchanged to the stdio MCP server and never opens or reads `X402_KEYPAIR_PATH` or any secret key file. Buyer address and USDC balances come strictly from the read-only `wallet_status` MCP tool.
- **Local-fork confirmation setting**: because headless MCP clients do not show interactive elicitation forms, `agent.py` sets `X402_BOND_CONFIRM_ABOVE_USD=3` in the MCP subprocess env **only after confirming the RPC is on loopback** (local fork only — never use this on mainnet).
- **No leaked secrets**: `LLM_API_KEY` / `OPENAI_API_KEY` are never passed into the MCP subprocess and never printed.

## Requirements

- Node.js 20+ and `npm`
- Python 3.11–3.13 and [`uv`](https://docs.astral.sh/uv/)
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
- An OpenAI-compatible LLM endpoint with tool calling — defaults to local [Ollama](https://ollama.com/) (`http://127.0.0.1:11434/v1`) with `qwen3:8b`.

## Run from a fresh clone

Install repository dependencies at the repository root first (required by `demo.ts --serve` and `@agent402-dev/pay-mcp`):

```sh
git clone https://github.com/agent402-dev/agent402-toolkit
cd agent402-toolkit
npm install
```

Start the local model (default Ollama setup; `OLLAMA_CONTEXT_LENGTH=16384` avoids Ollama's default 4096-token truncation across multi-turn MCP tool schemas and JSON results):

```sh
OLLAMA_CONTEXT_LENGTH=16384 ollama serve
ollama pull qwen3:8b
```

Then open three terminals from the repository root:

**Terminal 1 — local mainnet fork (leave running):**

```sh
surfpool start --network mainnet --no-tui
```

**Terminal 2 — demo seller and throwaway fork wallets (leave running):**

```sh
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

Copy the MCP config JSON path printed by Terminal 2 (for example `/tmp/bond-v2-demo-.../mcp-config.json`).

**Terminal 3 — install Python deps and run the PydanticAI agent:**

```sh
cd examples/pydantic-ai-bond-agent
uv sync --frozen
uv run --frozen python agent.py /path/to/mcp-config.json
```

When finished, stop Terminal 2 (`Ctrl+C` or `POST http://127.0.0.1:8791/stop`) so the demo deletes its throwaway keypair, and stop Surfpool.

### Using a different local or hosted OpenAI-compatible model

Defaults match the tested local Ollama configuration:

| Environment variable | Default | Notes |
|---|---|---|
| `LLM_BASE_URL` | `http://127.0.0.1:11434/v1` | Any OpenAI-compatible `/v1` endpoint |
| `LLM_MODEL` | `qwen3:8b` | Must support tool calling |
| `LLM_API_KEY` | *(not needed on loopback)* | Required for non-local `LLM_BASE_URL` (falls back to `OPENAI_API_KEY`) |
| `MCP_CONFIG_PATH` | *(or pass path on CLI)* | Path printed by `demo.ts --serve` |
| `SELLER_URL` | `http://127.0.0.1:8791` | Loopback only |

Example with a hosted OpenAI-compatible endpoint:

```sh
LLM_BASE_URL=https://api.openai.com/v1 \
LLM_MODEL=gpt-4o-mini \
LLM_API_KEY=sk-... \
uv run --frozen python agent.py /path/to/mcp-config.json
```

## Offline tests

Run the unit tests (no Surfpool, no Ollama, no network):

```sh
cd examples/pydantic-ai-bond-agent
uv sync --frozen
uv run --frozen pytest
```

These verify the loopback guards, zero secret-key file reads, subprocess env isolation, USDC balance math, and that none of the prompts hardcode MCP tool names or numbered tool sequences.

## Files

- `agent.py` — PydanticAI agent, stdio MCP transport, loopback guards, trace printer, and balance assertions.
- `test_guards.py` — offline `pytest` suite.
- `pyproject.toml` and `uv.lock` — pinned Python dependencies and lockfile.

## Versions tested

- Python `3.12.12`, `uv 0.9.27`
- `pydantic-ai-slim[mcp,openai]==2.79.0`, `httpx2==2.18.1`, `pytest==9.2.0`
- Node.js `v25.3.0`, `@agent402-dev/pay-mcp` `0.21.0`
- Surfpool `1.9.0`
- Ollama `0.40.21`, model `qwen3:8b`
