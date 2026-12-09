# CrewAI + Agent402 Bond v2 on a local fork

A runnable example where an agent built with **CrewAI** buys jobs from the
Agent402 demo seller using the real `@agent402-dev/pay-mcp` **Bond v2** tools
over **MCP** — on a local Surfpool mainnet fork. The agent has only the
pay-mcp tools; it holds no key itself and never signs anything in this
directory. Every bond rule is enforced inside pay-mcp.

This is the other half of `packages/pay-mcp/examples/bond-v2-demo`: the demo
script drives the tools with its own tiny MCP client; this example lets any
CrewAI agent drive the same tools.

## What it does

Two scenes, matching the demo:

- **Scene A — the seller does not deliver.** The agent calls `bond_v2_quote`
  then `bond_v2_start` (input contains `no-deliver`). The harness then advances
  the fork clock past `deliver_by + grace` with
  `POST http://127.0.0.1:8791/fork/advance`. The agent calls `bond_v2_settle`
  and gets its deposit (0.2 USDC) plus the seller bond (0.5 USDC) back:
  buyer **+0.5 USDC** (5.0 → 5.5 at settle; −0.2 at open, +0.7 at settle).
- **Scene B — the seller delivers.** The agent calls `bond_v2_quote`,
  `bond_v2_start`, `bond_v2_result` (verifies the work against the on-chain
  output hash), `bond_v2_accept` (pays the 2.3 USDC balance) and
  `bond_v2_settle`: buyer **−2.5 USDC** (5.0 → 2.5).

## You need

- Node.js 20+ and git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (a local mainnet fork), in its own terminal:
  ```
  surfpool start --network mainnet --no-tui
  ```
- Python 3.10+
- An LLM key for CrewAI. This example reads the key at runtime from the file
  `PINAT_ENV_FILE` (default `~/.hermes/profiles/buzz/.env`,
  variable `HERMES_CUSTOM_AI_PINAT_NL_API_KEY`) or from `OPENAI_API_KEY`. The
  model/base URL default to an OpenAI-compatible endpoint; override with
  `CREWAI_MODEL` and `CREWAI_BASE_URL`. The key is never written into this
  directory.

## Install

```
cd agent402-toolkit
npm install
cd examples/crewai-bond-agent
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

## Run

Start the demo seller and keep it running; it prints the MCP server config path:

```
cd agent402-toolkit
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
# MCP server config (stdio) for your agent framework: /tmp/bond-v2-demo-XXXX/mcp-config.json
```

In another terminal, run a scene against that config:

```
. .venv/bin/activate
python main.py --config /tmp/bond-v2-demo-XXXX/mcp-config.json --scene A   # or B, or all
```

`main.py` reads the `command`/`args`/`env` from the config, adds
`X402_BOND_CONFIRM_ABOVE_USD=3`, starts the pay-mcp stdio server as a child
process, and hands its Bond v2 tools to the CrewAI agent.

## The MCP config and the confirmation form

The pay-mcp server normally asks a human to confirm a purchase through MCP
elicitation (a form). Most framework MCP clients cannot show one, so — exactly
as the issue allows for a local fork — this example adds
`X402_BOND_CONFIRM_ABOVE_USD=3` to the server environment. Every payment here
(2.5 USDC price, 2.3 USDC balance) is below $3, so no form is needed and
nothing blocks. **The on-chain rules are unchanged**: seller allowlist
(`X402_BOND_SELLERS`), the per-deal cap (`X402_BOND_MAX_USD`), the daily cap
(`X402_MAX_USD_PER_DAY`), the domain allowlist (`X402_ALLOWED_DOMAINS`) and the
Bond v2 program all still apply, and every signature still happens inside
pay-mcp.

## Files

- `bond_mcp.py` — runs the pay-mcp stdio server in a background thread, speaks
  MCP to it, and exposes `bond_v2_quote`, `bond_v2_start`, `bond_v2_result`,
  `bond_v2_accept`, `bond_v2_settle` and `wallet_status` as CrewAI tools.
- `main.py` — builds the CrewAI agent, runs the two scenes, advances the fork
  clock for Scene A, and prints the buyer's USDC balance before open and after
  settle.

## Safety

Local fork only. No mainnet, no real funds. The throwaway key the demo creates
is removed when the demo stops (`POST /stop` or Ctrl+C). This example never
reads, writes or signs with a key itself and never puts a key in this directory.

## Expected output

Scene A ends with:

```
[Scene A result] before open: 5.0 USDC | after settle: 5.5 USDC | net: 0.5
[Scene A] expected before 5.0 / after 5.5 (net +0.5) -> PASS
```

Scene B ends with:

```
[Scene B result] before open: 5.0 USDC | after settle: 2.5 USDC | net: -2.5
[Scene B] expected before 5.0 / after 2.5 (net -2.5) -> PASS
```
