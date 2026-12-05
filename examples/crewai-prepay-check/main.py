"""Run a CrewAI agent that checks an x402 endpoint before paying it.

    python main.py https://your-endpoint.example.com/paid

The agent has one tool, prepay_check, and no way to pay: it reads the 402 the way a buyer's
agent reads it, reports the price and the number of fixes, and refuses to pay when fixes > 0.
One request without a payment header; nothing is signed or paid.
"""

import os
import sys

# The example sends no traces: one request to the endpoint, then the answer.
os.environ.setdefault("CREWAI_TRACING_ENABLED", "false")

from crewai import Agent, Crew, LLM, Task  # noqa: E402

from tool import PrePayCheckTool


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python main.py <https URL of a paid x402 endpoint>")
    url = sys.argv[1]
    model = os.environ.get("MODEL", "gpt-4o-mini")

    agent = Agent(
        role="Buyer agent for x402 APIs",
        goal=(
            "Decide from an endpoint's 402 whether it is safe to pay. "
            "Never pay when the check reports fixes, and never pay when the check itself failed."
        ),
        backstory=(
            "You pay for APIs on behalf of a user. Before anything pays, you run prepay_check: "
            "one request without a payment header, nothing signed, nothing paid, no key read. "
            "Its JSON has `fixes` (things that stop a buyer), `findings`, and the USDC amounts. "
            "You have no payment tool; the check is all you can do."
        ),
        tools=[PrePayCheckTool()],
        llm=LLM(model=model),
        verbose=False,
    )
    task = Task(
        description=(
            f"Check {url} with prepay_check. Then answer with exactly two lines:\n"
            "Price: <the USDC amount the endpoint asks, or 'unknown'>\n"
            "Pay: <yes or no>\n"
            "Add one sentence on the fixes. Say Pay: no when fixes > 0 or when the check returned an error."
        ),
        expected_output="Two lines, Price: and Pay:, then one sentence on the fixes.",
        agent=agent,
    )
    crew = Crew(agents=[agent], tasks=[task])
    print(crew.kickoff().raw)


if __name__ == "__main__":
    main()
