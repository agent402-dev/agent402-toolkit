"""Run one CrewAI agent that checks an x402 endpoint before paying it."""

import argparse
import json
import os
import sys

from crewai import Agent, Crew, Task

from tool import PrepayCheckTool

MODEL = os.environ.get("CREWAI_MODEL", "gpt-4o-mini")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check an x402 endpoint before paying it."
    )
    parser.add_argument("url", help="Target x402 endpoint URL")
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Run the pre-pay check tool directly and print JSON without running the LLM agent",
    )
    parser.add_argument(
        "--strict-https",
        action="store_true",
        help="Reject plain http URLs even on loopback hosts",
    )
    args = parser.parse_args(argv)

    tool = PrepayCheckTool(allowed_url=args.url, strict_https=args.strict_https)
    if args.check_only:
        raw = tool._run(args.url)
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"url": args.url, "refused": True, "error": "Invalid JSON output"}
        print(json.dumps(parsed, indent=2))
        fixes = parsed.get("fixes")
        if parsed.get("refused") or parsed.get("error"):
            return 1
        if isinstance(fixes, int) and fixes > 0:
            return 1
        return 0

    checker = Agent(
        role="x402 payment preflight checker",
        goal=(
            "Check a paid endpoint with the x402 pre-pay check tool before "
            "any payment is considered, and report the price and the "
            "verdict. Never pay, and never recommend paying, when the "
            "check reports fixes > 0."
        ),
        backstory=(
            "You are a buyer's agent with a strict rule: no endpoint gets "
            "paid until the pre-pay check comes back clean. You have no "
            "wallet and no payment tool — checking and reporting is all "
            "you do. One request without a payment header is all the "
            "check sends; nothing is signed or paid."
        ),
        tools=[tool],
        llm=MODEL,
        verbose=True,
    )

    task = Task(
        description=(
            f"Run the x402 pre-pay check on {args.url} and report the result.\n"
            "Your report must state:\n"
            "1. The price of each payment option the check found "
            "(from the findings; say if none was found).\n"
            "2. The value of `fixes`.\n"
            "3. The verdict: if fixes is 0, the endpoint is payable as "
            "listed. If fixes is greater than 0, or the tool refused or "
            "errored, state clearly that you will not pay, and list the "
            "reasons from the findings."
        ),
        expected_output=(
            "A short report with the price(s), the fixes count, and a "
            "clear payable / will-not-pay verdict with reasons."
        ),
        agent=checker,
    )

    result = Crew(agents=[checker], tasks=[task]).kickoff()
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
