# LangGraph Bond v2 Agent

A runnable [LangGraph](https://langchain-ai.github.io/langgraph/) example that acts as a buyer using Agent402 Bond v2 on a local Solana mainnet fork. The agent uses the real `@agent402-dev/pay-mcp` MCP tools over stdio to quote, buy, verify, accept, and settle bonded jobs.

## What It Does

Runs two complete Bond v2 scenes against the demo seller from `packages/pay-mcp/examples/bond-v2-demo`:

| Scene | Job Input | Expected Buyer Net Change | What Happens |
|-------|-----------|---------------------------|--------------|
| **Run 1** | `no-deliver` | **+0.5 USDC** | Seller misses delivery → harness advances fork clock → agent settles and claims deposit + seller bond |
| **Run 2** | `hello bond` | **−2.5 USDC** | Seller delivers → agent verifies on-chain hash → accepts → settles and closes deal |

The LLM (OpenAI GPT-4o by default) drives all tool calls. The harness only advances the fork clock for Run 1.

## Prerequisites

- **Node.js 20+** and **npm**
- **Surfpool** (local Solana mainnet fork) — tested with v1.7.0
  - Install: `curl -sL https://run.surfpool.run/ | bash`
  - On Windows: run inside WSL2
- **OpenAI API key** (for GPT-4o) or compatible endpoint
- Repository root as working directory

## Setup

```bash
# 1. Install root dependencies (from repo root)
npm ci --ignore-scripts

# 2. Install example dependencies
npm --prefix examples/langgraph-bond-agent ci --ignore-scripts
```

## Run

### Terminal 1: Start Surfpool

```bash
surfpool start --network mainnet --no-tui
```
Leave this running. It forks Solana mainnet on `http://127.0.0.1:8899`.

### Terminal 2: Start Demo Seller (--serve mode)

```bash
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

This starts the demo seller on `http://127.0.0.1:8791` and prints:

```
demo seller <SELLER_ADDRESS> | demo buyer <BUYER_ADDRESS> (throwaway keys)
...
MCP server config (stdio) for your agent framework: /tmp/bond-v2-demo-XXXXXX/mcp-config.json
{
  "mcpServers": {
    "agent402-pay": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/packages/pay-mcp/src/server.ts"],
      "env": {
        "X402_KEYPAIR_PATH": "/tmp/bond-v2-demo-XXXXXX/buyer.json",
        "X402_RPC_URL": "http://127.0.0.1:8899",
        "X402_HISTORY_PATH": "/tmp/bond-v2-demo-XXXXXX/history.jsonl",
        "X402_BOND_SELLERS": "<SELLER_ADDRESS>",
        "X402_BOND_MAX_USD": "3",
        "X402_MAX_USD_PER_DAY": "5",
        "X402_ALLOWED_DOMAINS": "127.0.0.1:8791",
        "X402_BOND_V2_PROGRAM": "Dpvdw53zwFbNhNp4KiTBXS1SNge467M8frtHn2Gr36Ev"
      }
    }
  }
}
```

**Copy two values:**
1. The **demo buyer public address** (after `demo buyer`)
2. The **MCP config file path** (after `MCP server config (stdio) for your agent framework:`)

### Terminal 3: Run the LangGraph Agent

```bash
export OPENAI_API_KEY=sk-...  # Your OpenAI API key

npm --prefix examples/langgraph-bond-agent start -- \
  /tmp/bond-v2-demo-XXXXXX/mcp-config.json \
  BUYER_PUBLIC_ADDRESS
```

Replace the config path and buyer address with the values from Terminal 2.

Optional: override the model with `MODEL` (any OpenAI-compatible model name):
```bash
MODEL=gpt-4o-mini npm --prefix examples/langgraph-bond-agent start -- ...
```

## What You'll See

```
LangGraph | Model: gpt-4o | Local RPC: http://127.0.0.1:8899

Initial buyer balance: 5.000000 USDC

============================================================
RUN: MISSED DELIVERY (Claim Seller Bond)
============================================================
Job input: "no-deliver" | Buyer starting balance: 5.000000 USDC
Available tools: bond_v2_quote, bond_v2_start, bond_v2_result, bond_v2_accept, bond_v2_settle

--- Step 1 ---
[Model] Calling bond_v2_quote with: { "url": "http://127.0.0.1:8791" }
[MCP] Result: { "result": "ok", "price": "2.500000", "sellerBond": "0.500000", ... }

--- Step 2 ---
[Model] Calling bond_v2_start with: { "url": "http://127.0.0.1:8791", "input": "no-deliver" }
[MCP] Result: { "result": "opened", "deal": "DealAddress...", "transaction": "..." }

[Harness] Deal opened: DealAddress...
[Harness] Advancing fork clock past deliver_by + grace...
[Harness] Fork advanced: { "deal": "DealAddress...", "clock": "1234567890", "markDeadline": "1234567590" }

--- Step 3 ---
[Model] Calling bond_v2_settle with: { "deal": "DealAddress..." }
[MCP] Result: { "result": "done", "transaction": "...", "buyerUSDC": "5.500000", "changeUSDC": "0.700000", "netUSDC": "0.500000" }

[Harness] Buyer balance: 5.500000 USDC | Net change: 0.500000 USDC

✓ MISSED DELIVERY (Claim Seller Bond) completed successfully
  Verified buyer net change: 0.500000 USDC
  Observed tool results: bond_v2_quote:ok, bond_v2_start:opened, bond_v2_settle:done

============================================================
RUN: NORMAL DELIVERY (Verify & Accept)
============================================================
Job input: "hello bond" | Buyer starting balance: 5.500000 USDC
...

✓ NORMAL DELIVERY (Verify & Accept) completed successfully
  Verified buyer net change: -2.500000 USDC
  Observed tool results: bond_v2_quote:ok, bond_v2_start:opened, bond_v2_result:verified, bond_v2_accept:accepted, bond_v2_settle:done

============================================================
ALL SCENES COMPLETED SUCCESSFULLY
============================================================
Run 1 (no-deliver):  net +0.500000 USDC
Run 2 (hello bond):  net -2.500000 USDC
Total net change:      -2.000000 USDC
```

## Key Implementation Details

### MCP Connection
- Uses `StdioClientTransport` to connect to the `@agent402-dev/pay-mcp` server
- Passes the exact `command`, `args`, and `env` from the demo seller's printed config
- Adds `X402_BOND_CONFIRM_ABOVE_USD=3` to the env so the 2.5 USDC purchases don't require MCP elicitation (which most clients can't display)

### Environment Variables (Preserved from `--serve`)
| Variable | Purpose |
|----------|---------|
| `X402_KEYPAIR_PATH` | Throwaway buyer key file (created/deleted by demo) |
| `X402_RPC_URL` | Local Surfpool RPC (`http://127.0.0.1:8899`) |
| `X402_HISTORY_PATH` | Local payment history JSONL |
| `X402_BOND_SELLERS` | Demo seller public key (allowlist) |
| `X402_BOND_MAX_USD` | Max 3 USDC per deal |
| `X402_MAX_USD_PER_DAY` | Max 5 USDC per day |
| `X402_ALLOWED_DOMAINS` | `127.0.0.1:8791` (demo seller) |
| `X402_BOND_V2_PROGRAM` | Bond v2 program on mainnet |
| `X402_BOND_CONFIRM_ABOVE_USD` | **Added by harness**: `3` (skips elicitation for local fork) |

### Tool Calls (Driven by LLM)
The agent uses these MCP tools in sequence:

| Tool | Run 1 (`no-deliver`) | Run 2 (`hello bond`) |
|------|---------------------|---------------------|
| `bond_v2_quote` | ✓ | ✓ |
| `bond_v2_start` | ✓ (input: `no-deliver`) | ✓ (input: `hello bond`) |
| `bond_v2_result` | ✗ (seller never delivers) | ✓ (verifies on-chain hash) |
| `bond_v2_accept` | ✗ | ✓ (pays balance) |
| `bond_v2_settle` | ✓ (claims deposit + seller bond) | ✓ (claims + closes deal) |

### Fork Clock Advancement (Run 1 Only)
After `bond_v2_start` returns `opened` for the `no-deliver` job, the harness calls:
```bash
POST http://127.0.0.1:8791/fork/advance {"deal": "<deal-address>"}
```
This moves the Surfpool fork clock past `deliver_by + grace` (on mainnet this would be a ~65 minute real wait).

### Safety Guards (Intact)
- Only connects to loopback HTTP endpoints (`127.0.0.1`, `localhost`, `::1`)
- Validates config file is in a temp directory matching `bond-v2-demo-*`
- Verifies MCP server command/args match the expected `@agent402-dev/pay-mcp` server
- Validates all tool arguments against the current seller, job input, and deal address
- Refuses to run against non-local RPCs

## Troubleshooting

| Issue | Fix |
|-------|-----|
| `Cannot reach RPC` | Ensure Surfpool is running: `surfpool start --network mainnet --no-tui` |
| `MCP config not found` | Re-run `demo.ts --serve` and copy the new config path |
| `Model returns invalid tool args` | The harness validates args; check model temperature (should be 0) |
| `Deal not closed` | Ensure `bond_v2_settle` was called and returned `done` |
| `Balance mismatch` | Restart demo seller (Ctrl+C in Terminal 2) for fresh funded wallets |

## Stopping

- **Terminal 2 (demo seller)**: Press `Ctrl+C` — deletes throwaway key and stops seller
- **Terminal 1 (Surfpool)**: Press `Ctrl+C`

## Versions

- `@langchain/langgraph`: `0.2.54`
- `@langchain/openai`: `0.4.4`
- `@modelcontextprotocol/sdk`: `1.32.2`
- `@solana/web3.js`: `1.99.0`
- `@solana/spl-token`: `0.4.15`
- Model tested: `gpt-4o` (overridable via `MODEL`)