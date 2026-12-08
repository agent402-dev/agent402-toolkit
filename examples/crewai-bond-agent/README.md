# CrewAI Bond v2 buyer agent

A CrewAI agent that hires the Agent402 demo seller on a local Surfpool fork
of Solana mainnet, using the real `@agent402-dev/pay-mcp` Bond v2 tools over
MCP. The agent has the five Bond v2 tools:

- `bond_v2_quote` — read the seller's terms and check them against the wallet rules
- `bond_v2_start` — open a deal (locks the buyer deposit and the seller bond)
- `bond_v2_result` — fetch and verify the delivered work
- `bond_v2_accept` — accept good work and pay the balance
- `bond_v2_settle` — settle and close (claim funds after time decides)

plus one local-fork helper, `advance_fork_clock`, that moves the Surfpool
clock past one deal's `deliver_by + grace` (POST `/fork/advance`) so a
no-deliver deal can be settled without waiting an hour of real time.

Nothing here touches mainnet or real funds: it runs only against the local
fork and throwaway wallets created by the demo server.

## Prerequisites

- Node.js 20 or newer
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (`surfpool start --network mainnet --no-tui --slot-time 100`, see the
  fork-clock note below)
- Python 3.10 or newer
- An LLM key. This example points CrewAI at an OpenAI-compatible endpoint:
  set `OPENAI_API_KEY` (the key file is read into the env, never written to
  the repo), `OPENAI_BASE_URL` (the endpoint base URL), and
  `CREWAI_MODEL=openai/sn-deepseek-v4-1-flash-1017` (a model with tool calling).

## Three terminals (all from the repository root)

1. Start a fresh fork and leave it running:

   ```sh
   surfpool start --network mainnet --no-tui --slot-time 100
   ```

   Use a fresh fork for every group of runs: a fork that has been up for a
   while drifts ahead of real time, and then `advance_fork_clock`
   (`POST /fork/advance`) fails. On a machine whose own clock is set back
   from the remote datasource's recent slot time, even a default fresh fork
   starts ahead and keeps drifting, so `--slot-time 100` (a small positive
   slot time) is used: the fork is anchored to real time and time travel
   works. `--slot-time 0` freezes the clock and is not usable here, because
   `surfnet_timeTravel` then answers "Cannot calculate time travel with zero
   slot time". See "Fork clock" below.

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

## The two runs

Both runs talk to the same `--serve` session over MCP and go through the
CrewAI model (`verbose=True`). Every tool call prints the buyer and seller
USDC balance before and after, read from the local fork RPC
(`http://127.0.0.1:8899`, read only). The full transcript of each run is
written to `run-<mode>-output.txt` in this folder (override with the
`RUN_OUTPUT` environment variable).

```sh
# with the OpenAI-compatible endpoint and key env set as above
python run.py run1     # the seller does not deliver -> settle after the deadline
python run.py run2     # the seller delivers -> verify, accept, settle
```

Run 1 (`no-deliver`): quote, `bond_v2_start` with input `no-deliver demo
job`, `bond_v2_result` (the seller breaks its promise → `not_delivered`, HTTP
503), an early `bond_v2_settle` (refused: not settleable yet),
`advance_fork_clock` past `deliver_by + grace`, then `bond_v2_settle`
(`done`, closes the deal and returns the buyer deposit plus the seller bond).

Run 2 (`delivered`): `bond_v2_start` with input `Agent402 demo: delivered`,
`bond_v2_result` (`verified`; the work is the input in upper case,
`AGENT402 DEMO: DELIVERED`, matching the on-chain output hash),
`bond_v2_accept`, then `bond_v2_settle` (`done`, closes the deal).

## The settle response on a closed deal

`bond_v2_settle` reads the deal account first. A Bond v2 deal account is
removed once the deal is settled and both the buyer's and the seller's shares
are claimed; the first settle that claims both closes it. Calling
`bond_v2_settle` again on that deal then finds no account and answers
`refused` with `not an Agent402 Bond v2 deal (or already closed)`. That is
deterministic, not a race: the deal is already fully closed, the money has
already moved, and settling again cannot change anything. When this appears
on the last settle of a run, the settlement has landed; the `[balance]` print
(a chain read) is what to trust, not the tool's word on that last call.

## Measured results

One `--serve` session, buyer and seller start with 5.0 USDC each:

| Run | Step | Buyer USDC | Seller USDC |
|---|---|---|---|
| — | start | 5.000 | 5.000 |
| 1 | open `no-deliver` (−0.2 deposit, −0.5 bond) | 4.800 | 4.500 |
| 1 | settle after advance (deposit + bond back) | **5.500** | 4.500 |
| 2 | open `delivered` (−0.2 deposit, −0.5 bond) | 5.300 | 4.000 |
| 2 | accept (pays the 2.3 balance) | 3.000 | 6.300 |
| 2 | settle (seller bond back) | **3.000** | **7.000** |

- Run 1 buyer net **+0.5** (5.0 → 5.5: −0.2 at open, +0.7 at settle); seller
  net 0.0 (bond posted then returned in the same settlement), deal closed.
- Run 2 buyer net **−2.5** (5.5 → 3.0: −0.2 deposit, −2.3 balance); seller
  net **+2.5** (4.5 → 7.0: bond returned plus the paid balance), deal closed.

Both deals were closed on chain (their accounts were removed and the rent
returned).

The agent's own prose summary at the end of a run has been wrong about the
balances (for example it says a run's net was 0 when the chain shows
+0.5). Read the `[balance]` lines: they are the on-chain figures. `run.py`
also prints the `=== <mode>: final balances: ...` line from the same chain
read, and writes the full transcript to `RUN_OUTPUT`.

## Fork clock

`advance_fork_clock` moves the Surfpool clock past one deal's
`deliver_by + grace` with `POST /fork/advance` at the demo server, which calls
`surfnet_timeTravel`. Surfpool's clock is tied to the datasource's most recent
slot time and advances as slots are produced, so a fork that has been up for a
while drifts ahead of wall-clock time and `markDeadline` can already be in the
past — `surfnet_timeTravel` then refuses ("Cannot travel to past timestamp")
and the advance answers HTTP 500. Start a fresh fork for every group of runs.
When this machine's real clock is behind the remote slot time, even a fresh
default fork starts about an hour ahead and drifts further; `--slot-time 100`
anchors a fresh fork to real time and time travel works.

## env notes

- `mcp-config.json` `command`/`args`/`env` are used unchanged. On this local
  fork the example adds `X402_BOND_CONFIRM_ABOVE_USD=3` on top (CrewAI's MCP
  client cannot show the purchase confirmation form). Keep the other env
  values as printed.
- `MCP_CONFIG` overrides the config path; `CREWAI_MODEL` / `OPENAI_BASE_URL`
  select the LLM; `BOND_DEMO_URL` overrides the seller URL
  (default `http://127.0.0.1:8791`); `RUN_OUTPUT` sets the per-run transcript
  path.

## Dependencies

Every dependency is pinned to an exact version in `requirements.txt` (and
`pyproject.toml`): `crewai==1.15.50`, `crewai-tools==1.15.50`,
`mcp==1.30.0`, `mcpadapt==0.1.20`, `solana==0.36.9`, `solders==0.26.0` and
`litellm==1.112.3`. `solana` 0.36.9 is the newest release that does not force
`pydantic>=2.13` (which CrewAI 1.15.50 rejects); with these pins a fresh
install resolves to `pydantic` 2.12.x, within CrewAI's range. `solana` and
`solders` are used only to read the buyer and seller USDC balances, and
`litellm` lets CrewAI reach the `openai/<model>` endpoint.
