"""CrewAI agent that checks an x402 paid endpoint before anything pays for it.

Usage:
    python main.py https://<a live x402 endpoint>
    python main.py http://127.0.0.1:8402/paid   # with broken402.py running

The agent has exactly one tool (the pre-pay check in tool.py) and no way to
pay: it reports the price and the number of fixes, and states whether it
would pay. It will not pay when fixes > 0.

Needs an OpenAI API key in OPENAI_API_KEY — for the LLM only. The check
itself needs no wallet, key, RPC or paid API key. Model used: gpt-5-mini
(CrewAI 1.15.50, @agent402-dev/pay-server 0.15.0 via npx, Python 3.12).
"""

import sys

from crewai import LLM, Agent, Crew, Process, Task

from tool import Check402Tool

MODEL = "gpt-5-mini"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    url = sys.argv[1]

    checker = Agent(
        role="Pre-pay checker",
        goal=(
            "Check an x402 paid endpoint before any payment and report whether paying it would work. "
            "Rule: do not pay when fixes > 0."
        ),
        backstory=(
            "You are the last stop before an agent wallet spends money. You never pay anything yourself; "
            "you run the pre-pay check, read its findings, and give a clear pay / will-not-pay answer. "
            "When the check reports fixes > 0 you always say you will not pay. When the check itself fails "
            "(fixes is null) you also say you will not pay, because the endpoint could not be checked."
        ),
        tools=[Check402Tool()],
        llm=LLM(model=MODEL),
        verbose=True,
    )
    task = Task(
        description=(
            f"Use the check_x402_endpoint tool to check this paid endpoint before paying it: {url}\n"
            "Then answer with: the price it asks (quote the amount from the findings), the number of "
            "fixes, and whether you would pay it. Rule: do not pay when fixes > 0 — if fixes is greater "
            "than 0, say clearly that you will not pay and name the blocking findings. If the check "
            "itself failed (fixes is null), say you will not pay because the endpoint could not be checked."
        ),
        expected_output=(
            "The price, the fixes count, and a clear pay / will-not-pay statement with the reason."
        ),
        agent=checker,
    )
    result = Crew(agents=[checker], tasks=[task], process=Process.sequential).kickoff()
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
