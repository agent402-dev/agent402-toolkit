"""Run one CrewAI agent that checks an x402 endpoint before paying it.

Usage:
    python main.py https://<a live x402 endpoint>
    python main.py http://127.0.0.1:8402/paid   # with local_broken402.py
    python main.py --check-only https://<endpoint>

The agent has only the pre-pay check tool. It has no wallet and no way
to pay: it reports the price and the check findings, and it will not
pay — and says so — whenever the check reports fixes > 0.

With --check-only the check runs without CrewAI and without an LLM:
the full JSON result is printed and the exit code is the verdict —
0 for `ok` (payable as listed), 3 for `fixes` (must not be paid), 1
for `unknown` (refused, error, or no parseable report). This needs a
bare Python 3.10+ interpreter; crewai is not imported.

Without --check-only, needs an LLM key for CrewAI in the environment
(for example OPENAI_API_KEY). The model defaults to gpt-4o-mini; set
CREWAI_MODEL to use another one.
"""

import sys


def main() -> int:
    args = list(sys.argv[1:])
    if "--check-only" in args:
        args.remove("--check-only")
        if len(args) != 1:
            print("usage: python main.py --check-only <url>")
            return 2
        from tool import cli_check_only

        return cli_check_only(args[0])
    if len(args) != 1:
        print(__doc__)
        return 2
    url = args[0]

    from crewai import Agent, Crew, Task

    from tool import PrepayCheckTool

    MODEL = __import__("os").environ.get("CREWAI_MODEL", "gpt-4o-mini")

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
        tools=[PrepayCheckTool(allowed_url=url)],
        llm=MODEL,
        verbose=True,
    )

    task = Task(
        description=(
            f"Run the x402 pre-pay check on {url} and report the result.\n"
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
    raise SystemExit(main())
