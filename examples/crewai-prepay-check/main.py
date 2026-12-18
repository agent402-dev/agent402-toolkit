import os
import sys

from crewai import Agent, Crew, Task

from tool import PrepayCheckTool


MODEL = os.environ.get("CREWAI_MODEL") or (
    "gemini/gemini-3.5-flash-lite"
    if os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
    else "gpt-4o-mini"
)


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: python main.py <https://endpoint or http://127.0.0.1:8402/paid>")
        return 2

    target_url = sys.argv[1]
    check_tool = PrepayCheckTool(allowed_url=target_url)

    inspector = Agent(
        role="x402 payment preflight checker",
        goal="Check the endpoint before any payment is considered and report a payable or will-not-pay verdict.",
        backstory=(
            "You have no wallet and no payment tool. Never recommend paying "
            "when fixes > 0 or when the pre-pay check refuses or errors."
        ),
        tools=[check_tool],
        llm=MODEL,
        verbose=True,
        allow_delegation=False,
    )

    task = Task(
        description=(
            f"Run the x402 pre-pay check on {target_url}. "
            "Summarize the returned JSON (fixes, findings, amounts). "
            "Report the price, fixes count, and clear payable/will-not-pay verdict."
        ),
        expected_output="A concise audit decision including fixes count, amounts/price, and pay/do-not-pay decision.",
        agent=inspector,
    )

    crew = Crew(agents=[inspector], tasks=[task], verbose=False)
    result = crew.kickoff()
    print("\n=== AGENT DECISION ===")
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
