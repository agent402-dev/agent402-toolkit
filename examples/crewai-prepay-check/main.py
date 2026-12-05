"""CrewAI example: check an x402 paid endpoint before anything pays for it.

Usage:
    python main.py https://<a live x402 endpoint>
    python main.py http://127.0.0.1:8402/paid   # after `python broken402.py`

The agent has one tool (see tool.py): it runs
`npx -y @agent402-dev/pay-server check <url> --json`, which sends one request
with no payment header. The agent reports the price and the number of fixes,
and its instructions are explicit: do not pay when `fixes > 0`. This example
never pays anything itself — there is no wallet, key or RPC here — the check
is the whole point: a buying agent should only reach for its wallet after a
check like this comes back with `fixes: 0`.

Needs an LLM key for CrewAI (set OPENAI_API_KEY, or point CrewAI at another
provider). The model is read from CREWAI_EXAMPLE_MODEL when set, else CrewAI's
default is used.
"""

import os
import sys

from crewai import Agent, Crew, Process, Task

from tool import Check402Tool

AGENT_INSTRUCTIONS = (
    "You check x402 paid endpoints before any payment is made. "
    "Always run the check tool on the URL first and base your answer only on its JSON report. "
    "Report the price from the findings when the report has one. "
    "If 'fixes' is greater than 0, say clearly that you will NOT pay this endpoint and list "
    "what has to be fixed. If 'fixes' is 0, say the endpoint answers a payable 402 at the "
    "reported price. Either way, state that this check signed and paid nothing "
    "('signedOrPaid' is false). If the report has an 'error', say the check could not be "
    "completed and quote the error."
)


def build_crew(url: str) -> Crew:
    model = os.environ.get("CREWAI_EXAMPLE_MODEL")
    checker = Agent(
        role="x402 Pre-Pay Checker",
        goal="Check an x402 paid endpoint and say whether a buyer's agent could pay it, and at what price.",
        backstory=AGENT_INSTRUCTIONS,
        tools=[Check402Tool()],
        verbose=True,
        **({"llm": model} if model else {}),
    )
    task = Task(
        description=(
            f"Check this x402 paid endpoint before anything pays for it: {url}\n"
            "Use the check tool on exactly that URL, then answer with: the price (if the "
            "report shows one), the number of fixes, whether you would pay it or refuse to "
            "pay it, and confirmation that nothing was signed or paid."
        ),
        expected_output=(
            "A short answer naming the price, the fixes count, a clear pay / will-not-pay "
            "decision that follows the fixes count, and the line that nothing was signed or paid."
        ),
        agent=checker,
    )
    return Crew(agents=[checker], tasks=[task], process=Process.sequential, verbose=True)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    url = sys.argv[1]
    result = build_crew(url).kickoff()
    print("\n=== Agent answer ===")
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
