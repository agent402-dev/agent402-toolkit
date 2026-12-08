# CrewAI Bond v2 buyer agent

A CrewAI agent that hires the Agent402 demo seller on a local Surfpool fork
of Solana mainnet, using the real `@agent402-dev/pay-mcp` Bond v2 tools over
MCP. The agent has the five Bond v2 tools and nothing else:

- `bond_v2_quote` — read the seller's terms and check them against the wallet rules
- `bond_v2_start` — open a deal (locks the buyer deposit and the seller bond)
- `bond_v2_result` — fetch and verify the delivered work
- `bond_v2_accept` — accept good work and pay the balance
- `bond_v2_settle` — settle and close (claim funds after time decides)

Nothing here touches mainnet or real funds: it runs only against the local
fork and throwaway wallets created by the demo server.

## Prerequisites

- Node.js 20 or newer
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (`surfpool start --network mainnet --no-tui`)
- Python 3.10 or newer
- An LLM key. This example points CrewAI at the in-box gateway: set
  `OPENAI_API_KEY` (the key file is read into the env, never written to the
  repo), `OPENAI_BASE_URL=http://100.87.83.110:3065/v1`, and
  `CREWAI_MODEL=openai/sn-deepseek-v4-1-flash-1017` (a model with tool calling).

## Three terminals (all from the repository root)

1. Start the fork and leave it running:

   ```sh
   surfpool start --network mainnet --no-tui
   ```

2. Start the demo (seller + fork wallets), print the MCP config, and wait:

   ```sh
   npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
   ```

   It prints a `mcp-config.json` (and its path in a temp folder). Copy that
   file into this example directory as `mcp-config.json` (or point
   `MCP_CONFIG` at it). The `env` it prints points at a throwaway buyer key
   file; do not copy that key elsewhere or commit it.

3. Set up the agent and run the smoke test:

   ```sh
   cd examples/crewai-bond-agent
   python3 -m venv .venv
   . .venv/bin/activate
   pip install -r requirements.txt
   python run.py smoke
   ```

   `smoke` connects to the stdio MCP server, lists the five Bond v2 tools,
   and calls `bond_v2_quote` once. It opens no deal and pays nothing.

## env notes

- `mcp-config.json` `command`/`args`/`env` are used unchanged. On this local
  fork the example adds `X402_BOND_CONFIRM_ABOVE_USD=3` on top (CrewAI's MCP
  client cannot show the purchase confirmation form). Keep the other env
  values as printed.
- `MCP_CONFIG` overrides the config path; `CREWAI_MODEL` / `OPENAI_BASE_URL`
  select the LLM; `BOND_DEMO_URL` overrides the seller URL
  (default `http://127.0.0.1:8791`).

## Two-round expectation (next segment)

Run 1 (seller default) and Run 2 (delivered), against one `--serve` session,
give these buyer USDC changes:

| Run | Event | Buyer USDC |
|---|---|---|
| Run 1 | open (no-deliver) | −0.2 |
| Run 1 | settle (deposit + seller bond) | +0.7 |
| Run 2 | open + accept + final settle (delivered) | −2.5 |

Run 2 net is −2.5. (Finalised after the two-round driver is wired in.)
