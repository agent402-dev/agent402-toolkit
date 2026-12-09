"""Run a CrewAI agent that buys Agent402 Bond v2 jobs through the real
`@agent402-dev/pay-mcp` tools over MCP, against a local Surfpool mainnet fork.

The agent has only the pay-mcp tools (bond_v2_quote/start/result/accept/settle
and wallet_status). No wallet code lives here: the tools sign from the throwaway
key the demo created, and every bond rule is enforced inside pay-mcp.

Two scenes, matching bond-v2-demo:
  A  "no-deliver": the seller never delivers; after the harness advances the
     fork clock, the buyer's own tool settles and the buyer gets its deposit
     plus the seller's bond back (net +0.5 USDC).
  B  delivered: verified, accepted, paid (buyer net -2.5 USDC).

Usage:
    python main.py --config <mcp-config.json> --scene A|B|all [--seller-url http://127.0.0.1:8791]

The MCP config path is the one printed by `demo.ts --serve`. The API key is read
at runtime from PINAT_ENV_FILE (default ~/.hermes/profiles/buzz/.env); it is
never stored in this directory.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request

from crewai import Agent, Crew, LLM, Task

from bond_mcp import BondMcp, make_tools

DEFAULT_KEY_ENV = os.path.expanduser("~/.hermes/profiles/buzz/.env")
DEFAULT_BASE_URL = "https://way.pinat.nl/v1"
DEFAULT_MODEL = "openai/deepseek-v4.1-flash"


def load_api_key() -> str:
    key = os.environ.get("OPENAI_API_KEY")
    if key:
        return key
    path = os.environ.get("PINAT_ENV_FILE", DEFAULT_KEY_ENV)
    try:
        with open(path) as fh:
            for line in fh:
                if line.startswith("HERMES_CUSTOM_AI_PINAT_NL_API_KEY="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    raise SystemExit("no API key: set OPENAI_API_KEY or PINAT_ENV_FILE -> HERMES_CUSTOM_AI_PINAT_NL_API_KEY")


def make_llm() -> LLM:
    key = load_api_key()
    base = os.environ.get("CREWAI_BASE_URL", DEFAULT_BASE_URL)
    # also expose the OpenAI-compatible vars so any LiteLLM path finds them
    os.environ.setdefault("OPENAI_API_KEY", key)
    os.environ.setdefault("OPENAI_API_BASE", base)
    return LLM(
        model=os.environ.get("CREWAI_MODEL", DEFAULT_MODEL),
        base_url=base,
        api_key=key,
    )


def usdc_of(status: dict) -> float | None:
    bal = (status.get("balances") or {}).get("USDC")
    if not bal:
        return None
    return float(str(bal).split()[0])


def deal_from_start(bond: BondMcp) -> str | None:
    for c in reversed(bond.calls):
        if c["tool"] == "bond_v2_start" and c["result"].get("deal"):
            return c["result"]["deal"]
    return None


def last_status(bond: BondMcp) -> dict | None:
    for c in reversed(bond.calls):
        if c["tool"] == "wallet_status":
            return c["result"]
    return None


def fork_advance(base: str, deal: str) -> dict:
    req = urllib.request.Request(
        base + "/fork/advance",
        data=json.dumps({"deal": deal}).encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def kick(agent: Agent, description: str, expected: str):
    task = Task(description=description, expected_output=expected, agent=agent)
    return Crew(agents=[agent], tasks=[task]).kickoff()


def scene_a(agent: Agent, bond: BondMcp, url: str) -> bool:
    print("\n===== SCENE A: seller does NOT deliver =====", flush=True)
    kick(agent,
         "You are a buyer agent for the Agent402 demo seller at %s.\n"
         "Do exactly these steps, one tool call at a time, then answer:\n"
         "1. Call wallet_status and note the buyer's USDC balance (balance before open).\n"
         "2. Call bond_v2_quote with url \"%s\".\n"
         "3. Call bond_v2_start with url \"%s\" and input "
         "\"Agent402 demo: no-deliver (the seller will not deliver)\".\n"
         "4. Call wallet_status again and note the buyer's USDC balance (after open; "
         "it should be 0.2 USDC lower).\n"
         "Answer with: the deal address from bond_v2_start, the USDC balance before open, "
         "and the USDC balance after open." % (url, url, url),
         "The deal address and the buyer USDC balances.")

    deal = deal_from_start(bond)
    if not deal:
        print("!! Scene A: bond_v2_start produced no deal address", flush=True)
        return False
    print("\n[a-harness] advancing the fork clock past deliver_by + grace for deal %s" % deal, flush=True)
    print("[a-harness] POST %s/fork/advance {\"deal\": \"%s\"} -> %s"
          % (url, deal, fork_advance(url, deal)), flush=True)

    kick(agent,
         "The Bond v2 deal %s was opened but the seller never delivered and the "
         "deadline has passed on the fork (the harness moved the clock forward).\n"
         "1. Call bond_v2_settle with deal \"%s\".\n"
         "2. Call wallet_status and note the buyer's USDC balance after settle.\n"
         "Answer with the settle result and the buyer USDC balance after settle." % (deal, deal),
         "The settle result and the buyer USDC balance after settle.")

    after = usdc_of(last_status(bond) or {})
    before_open = None
    for c in bond.calls:
        if c["tool"] == "wallet_status":
            before_open = usdc_of(c["result"])
            break
    net = None if before_open is None or after is None else round(after - before_open, 6)
    print("\n[Scene A result] before open: %s USDC | after settle: %s USDC | net: %s"
          % (before_open, after, net), flush=True)
    ok = net is not None and abs(net - 0.5) < 1e-9
    print("[Scene A] expected before 5.0 / after 5.5 (net +0.5) -> %s" % ("PASS" if ok else "FAIL"), flush=True)
    return ok


def scene_b(agent: Agent, bond: BondMcp, url: str) -> bool:
    print("\n===== SCENE B: seller delivers, work accepted and paid =====", flush=True)
    kick(agent,
         "You are a buyer agent for the Agent402 demo seller at %s. This seller WILL deliver.\n"
         "Do exactly these steps, one tool call at a time, then answer:\n"
         "1. Call wallet_status and note the buyer's USDC balance (balance before open).\n"
         "2. Call bond_v2_quote with url \"%s\".\n"
         "3. Call bond_v2_start with url \"%s\" and input "
         "\"Agent402 demo: delivered work for scene B\".\n"
         "4. Call bond_v2_result with url \"%s\" and deal = the deal address returned by "
         "bond_v2_start (verify the delivery against the on-chain output hash).\n"
         "Answer with the deal address, the balance before open, and the bond_v2_result value."
         % (url, url, url, url),
         "The deal address, the balance before open, and the verified result.")

    deal = deal_from_start(bond)
    if not deal:
        print("!! Scene B: bond_v2_start produced no deal address", flush=True)
        return False

    kick(agent,
         "The seller delivered and bond_v2_result verified the work for Bond v2 deal %s.\n"
         "1. Call bond_v2_accept with url \"%s\" and deal \"%s\" (pays the balance to the seller).\n"
         "2. Call bond_v2_settle with deal \"%s\" (claims and closes the deal).\n"
         "3. Call wallet_status and note the buyer's USDC balance after settle.\n"
         "Answer with the accept result, the settle result, and the buyer USDC balance after settle."
         % (deal, url, deal, deal),
         "The accept result, the settle result, and the buyer USDC balance after settle.")

    before_open = None
    for c in bond.calls:
        if c["tool"] == "wallet_status":
            before_open = usdc_of(c["result"])
            break
    after = usdc_of(last_status(bond) or {})
    net = None if before_open is None or after is None else round(after - before_open, 6)
    print("\n[Scene B result] before open: %s USDC | after settle: %s USDC | net: %s"
          % (before_open, after, net), flush=True)
    ok = net is not None and abs(net - (-2.5)) < 1e-9
    print("[Scene B] expected before 5.0 / after 2.5 (net -2.5) -> %s" % ("PASS" if ok else "FAIL"), flush=True)
    return ok


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True, help="path to the demo's mcp-config.json")
    ap.add_argument("--scene", choices=["A", "B", "all"], default="all")
    ap.add_argument("--seller-url", default=os.environ.get("BOND_SELLER_URL", "http://127.0.0.1:8791"))
    args = ap.parse_args()

    bond = BondMcp(args.config).start()
    print("pay-mcp tools over MCP: %s" % ", ".join(t.name for t in bond.tools), flush=True)

    agent = Agent(
        role="Agent402 Bond v2 buyer",
        goal=(
            "Buy jobs from a seller using the Agent402 Bond v2 tools and follow the "
            "protocol exactly: quote, then start; verify deliveries; accept only "
            "verified work; settle when the protocol says to. Report balances honestly."
        ),
        backstory=(
            "You are a buyer's agent on a local Solana mainnet fork. You hold no key "
            "yourself: the pay-mcp tools sign from your wallet within the limits set "
            "for this fork. You never invent tool output; you run the tools and report "
            "what they return."
        ),
        tools=make_tools(bond),
        llm=make_llm(),
        allow_delegation=False,
        max_iter=20,
        verbose=True,
    )

    results = {}
    try:
        if args.scene in ("A", "all"):
            results["A"] = scene_a(agent, bond, args.seller_url)
        if args.scene in ("B", "all"):
            results["B"] = scene_b(agent, bond, args.seller_url)
    finally:
        bond.close()

    print("\n===== SUMMARY =====", flush=True)
    for k in sorted(results):
        print("Scene %s: %s" % (k, "PASS" if results[k] else "FAIL"), flush=True)
    return 0 if all(results.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
