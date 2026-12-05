"""Ask a CrewAI agent whether it would pay an x402 endpoint, after checking it.

Usage: python main.py https://<x402 endpoint>
"""

import logging
import os
import sys

from crewai import LLM, Agent, Crew, Task

from tool import Check402Tool

# CrewAI warns on every call that it estimates Gemini token counts; keep the output short.
logging.getLogger("crewai.llms.base_llm").setLevel(logging.ERROR)


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python main.py <x402 endpoint url>")
    url = sys.argv[1]

    llm = LLM(model=os.environ.get("MODEL", "gemini/gemini-3.5-flash-lite"), temperature=0)
    buyer = Agent(
        role="Careful API buyer",
        goal="Only pay x402 endpoints that a paying client can actually pay.",
        backstory=(
            "You buy API calls with x402 payments. Before any payment you run the "
            "check_x402_endpoint tool on the URL. Rule: do not pay when fixes > 0. "
            "You never pay or sign anything yourself; you only decide and explain."
        ),
        tools=[Check402Tool()],
        llm=llm,
        allow_delegation=False,
        verbose=False,
    )
    task = Task(
        description=(
            f"Check the x402 endpoint {url} with the check_x402_endpoint tool. "
            "Then answer: the price it asks (network, asset and amount, from the 'price' findings), "
            "the value of fixes, the 'fix' findings if any, and your decision. "
            "Do not pay when fixes > 0."
        ),
        expected_output=(
            "A few lines: 'price: ...', 'fixes: N', the fix findings (if any), and "
            "'decision: will pay' or 'decision: will not pay' with the reason."
        ),
        agent=buyer,
    )
    print(Crew(agents=[buyer], tasks=[task]).kickoff().raw)


if __name__ == "__main__":
    main()
