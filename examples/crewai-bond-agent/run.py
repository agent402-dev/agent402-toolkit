"""Command-line entry for the CrewAI Bond v2 buyer agent.

Modes:

    python run.py smoke   start the pay-mcp stdio MCP client, list the Bond v2
                          tools and call bond_v2_quote once. No deal is opened.

    python run.py run1    Run 1 (the seller does not deliver): quote, start a
                          no-deliver deal, result, a settle that is refused,
                          advance the local fork clock past deliver_by + grace,
                          then settle and close.

    python run.py run2    Run 2 (the seller delivers): start a delivered deal,
                          result (verified, work is the input in upper case),
                          accept, settle and close.

Both runs talk to http://127.0.0.1:8791 over the MCP tools in
mcp-config.json and go through the CrewAI model. Every tool call prints the
buyer and seller USDC balance before and after, read from the local fork RPC
(http://127.0.0.1:8899, read only). The full output of a run is written to
the file named by RUN_OUTPUT (default run-<mode>-output.txt in this folder).
"""

import json
import os
import sys
import urllib.request
from pathlib import Path

DEFAULT_CONFIG = Path(os.environ.get("MCP_CONFIG", "mcp-config.json"))
SELLER_URL = os.environ.get("BOND_DEMO_URL", "http://127.0.0.1:8791")
RPC_URL = os.environ.get("BOND_RPC", "http://127.0.0.1:8899")
ADVANCE_URL = f"{SELLER_URL}/fork/advance"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

EXPECTED_TOOLS = {
    "bond_v2_quote",
    "bond_v2_start",
    "bond_v2_result",
    "bond_v2_accept",
    "bond_v2_settle",
}


def _tool_text(result) -> str:
    """Pull the JSON text out of a CrewAI MCP tool result."""
    content = getattr(result, "content", None)
    if content:
        first = content[0]
        return getattr(first, "text", str(first))
    return str(result)


# --- balances: read-only, solana-py against the local fork -------------------


def _wallet_addresses(config_path: Path) -> tuple[str, str]:
    """Return (buyer, seller) base58 addresses from the printed config."""
    raw = json.loads(Path(config_path).read_text())
    env = raw["mcpServers"]["agent402-pay"]["env"]
    from solders.keypair import Keypair

    key_path = env["X402_KEYPAIR_PATH"]
    buyer = str(Keypair.from_bytes(bytes(json.loads(Path(key_path).read_text()))).pubkey())
    seller = str(env["X402_BOND_SELLERS"]).split(",")[0].strip()
    return buyer, seller


async def _usdc_balance(owner: str) -> float:
    from solders.pubkey import Pubkey
    from solana.rpc.async_api import AsyncClient
    from solana.rpc.types import TokenAccountOpts

    mint = Pubkey.from_string(USDC_MINT)
    client = AsyncClient(RPC_URL)
    try:
        resp = await client.get_token_accounts_by_owner(
            Pubkey.from_string(owner), TokenAccountOpts(mint=mint), commitment="confirmed"
        )
        total = 0
        for acc in resp.value:
            bal = await client.get_token_account_balance(acc.pubkey)
            total += int(bal.value.amount)
        return total / 1_000_000
    finally:
        await client.close()


def _balances(config_path: Path) -> tuple[float, float]:
    import asyncio

    buyer, seller = _wallet_addresses(config_path)
    loop = asyncio.new_event_loop()
    try:
        b = loop.run_until_complete(_usdc_balance(buyer))
        s = loop.run_until_complete(_usdc_balance(seller))
    finally:
        loop.close()
    return b, s


def _fmt(b: float, s: float) -> str:
    return f"buyer {b:.3f} USDC | seller {s:.3f} USDC"


# --- the local-fork advance tool (tested to be local only) -------------------


def advance_fork_clock(deal: str) -> str:
    body = json.dumps({"deal": deal}).encode()
    req = urllib.request.Request(
        ADVANCE_URL, data=body, headers={"content-type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode()


# --- balance-logging wrappers and the advance tool as CrewAI tools ----------

from crewai.tools import BaseTool  # noqa: E402


class BalanceLoggedTool(BaseTool):
    """Wrap one MCP Bond v2 tool and print USDC before/after each call."""

    inner: object
    config_path: Path

    def _run(self, **kwargs):
        before = _balances(self.config_path)
        print(f"[balance] before {self.name}: {_fmt(*before)}")
        try:
            out = self.inner.run(**kwargs)
        finally:
            after = _balances(self.config_path)
            print(f"[balance] after  {self.name}: {_fmt(*after)}")
        return out


class AdvanceForkClockTool(BaseTool):
    """Move the local Surfpool clock past one deal's deliver_by + grace."""

    config_path: Path

    def _run(self, deal: str):
        before = _balances(self.config_path)
        print(f"[balance] before advance_fork_clock: {_fmt(*before)}")
        out = advance_fork_clock(deal)
        after = _balances(self.config_path)
        print(f"[balance] after  advance_fork_clock: {_fmt(*after)}")
        return out


def _wrap_tools(raw_tools, config_path: Path):
    wrapped = [
        BalanceLoggedTool(
            name=t.name, description=t.description, args_schema=t.args_schema,
            inner=t, config_path=config_path,
        )
        for t in raw_tools
    ]
    wrapped.append(
        AdvanceForkClockTool(
            name="advance_fork_clock",
            description=(
                "Local fork only. POST the demo server's /fork/advance with a "
                "deal address to move the Surfpool clock past that deal's "
                "deliver_by + grace, so a no-deliver deal can be settled. "
                "Takes the deal address (base58) from bond_v2_start; returns "
                "the new chain clock and the deal's markDeadline."
            ),
            config_path=config_path,
        )
    )
    return wrapped


# --- smoke ------------------------------------------------------------------


def smoke(config_path: Path = DEFAULT_CONFIG) -> int:
    from agent import mcp_tools

    if not config_path.exists():
        print(f"mcp-config.json not found at {config_path}; run demo.ts --serve first", file=sys.stderr)
        return 2

    with mcp_tools(config_path) as tools:
        names = sorted(t.name for t in tools)
        print("MCP connected. Tools:")
        for n in names:
            print(f"  - {n}")

        missing = EXPECTED_TOOLS - set(names)
        if missing:
            print(f"MISSING tools: {sorted(missing)}", file=sys.stderr)
            return 1
        print("DONE mcp")

        quote_tool = next(t for t in tools if t.name == "bond_v2_quote")
        raw = quote_tool.run(url=SELLER_URL)
        try:
            quote = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            quote = raw
        print("bond_v2_quote result:")
        print(json.dumps(quote, indent=2) if isinstance(quote, dict) else quote)

        terms = quote.get("terms", quote) if isinstance(quote, dict) else {}
        price = terms.get("price") or terms.get("priceUsd") or terms.get("price_usd")
        seller_bond = terms.get("sellerBond") or terms.get("seller_bond")
        buyer_deposit = (
            terms.get("buyerDeposit")
            or terms.get("buyer_deposit")
            or terms.get("depositNow")
        )
        print(f"terms: price={price} seller_bond={seller_bond} buyer_deposit={buyer_deposit}")

        def _n(v):
            try:
                return float(str(v).split()[0])
            except (ValueError, TypeError):
                return None

        ok_terms = _n(price) == 2.5 and _n(seller_bond) == 0.5 and _n(buyer_deposit) == 0.2
        if quote.get("result") == "ok" and ok_terms:
            print("DONE quote")
            return 0
        print("QUOTE NOT OK (expected price 2.5, seller bond 0.5, buyer deposit 0.2)", file=sys.stderr)
        return 1


# --- the two runs -----------------------------------------------------------


class _Tee:
    """Write to stdout and a log file at once, so a run's full output is kept."""

    def __init__(self, *streams):
        self.streams = streams

    def write(self, data):
        for s in self.streams:
            s.write(data)
            s.flush()

    def flush(self):
        for s in self.streams:
            s.flush()


def _run_crew(mode: str, config_path: Path) -> int:
    from crewai import Crew
    from agent import build_agent, mcp_tools, run_one_task, run_two_task

    if not config_path.exists():
        print(f"mcp-config.json not found at {config_path}; run demo.ts --serve first", file=sys.stderr)
        return 2

    out_path = Path(os.environ.get("RUN_OUTPUT", f"run-{mode}-output.txt"))
    with mcp_tools(config_path) as raw_tools:
        tools = _wrap_tools(raw_tools, config_path)
        agent = build_agent(tools)
        task = run_one_task(agent) if mode == "run1" else run_two_task(agent)
        crew = Crew(agents=[agent], tasks=[task], verbose=True)

        print(f"=== {mode}: starting balances: {_fmt(*_balances(config_path))}")
        with open(out_path, "w") as log:
            old = sys.stdout
            sys.stdout = _Tee(old, log)
            try:
                result = crew.kickoff()
            finally:
                sys.stdout = old
        with open(out_path, "a") as log:
            log.write("\n=== final answer ===\n")
            log.write(str(result))
        print(f"=== {mode}: final balances: {_fmt(*_balances(config_path))}")
        print(f"=== {mode}: full output written to {out_path}")
    print(f"DONE {mode}")
    return 0


def main(argv: list[str]) -> int:
    mode = argv[1] if len(argv) > 1 else "smoke"
    if mode == "smoke":
        return smoke(DEFAULT_CONFIG)
    if mode in ("run1", "run2"):
        return _run_crew(mode, DEFAULT_CONFIG)
    print(f"unknown mode: {mode} (use smoke, run1 or run2)", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))