"""Command-line entry for the CrewAI Bond v2 buyer agent.

Segment 1 mode (`smoke`): start the pay-mcp stdio MCP client from the
printed mcp-config.json, list the Bond v2 tools, and call bond_v2_quote
once against the demo seller. No deal is opened and nothing is paid.

    python run.py smoke

The two-round driver is added in the next segment.
"""

import json
import os
import sys
from pathlib import Path

DEFAULT_CONFIG = Path(os.environ.get("MCP_CONFIG", "mcp-config.json"))
SELLER_URL = os.environ.get("BOND_DEMO_URL", "http://127.0.0.1:8791")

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
        print("QUOTE NOT OK", file=sys.stderr)
        return 1


def main(argv: list[str]) -> int:
    mode = argv[1] if len(argv) > 1 else "smoke"
    if mode == "smoke":
        return smoke(DEFAULT_CONFIG)
    print(f"unknown mode: {mode} (only 'smoke' in segment 1)", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
