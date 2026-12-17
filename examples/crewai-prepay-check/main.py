import sys
from crewai import Agent, Task, Crew
from tool import Agent402PrepayCheckTool


def main():
    if len(sys.argv) < 2:
        print("Usage: python main.py <url>")
        sys.exit(1)

    target_url = sys.argv[1]
    check_tool = Agent402PrepayCheckTool()

    inspector = Agent(
        role="x402 Pre-Pay Safety Auditor",
        goal="Inspect x402 endpoints before any payment is made and refuse to pay when fixes > 0.",
        backstory=(
            "You always run the agent402_prepay_check tool first. "
            "Rule: NEVER pay or recommend paying when fixes > 0 or when a URL is rejected. "
            "Report the price/amounts, findings, and fixes count clearly."
        ),
        tools=[check_tool],
        verbose=True,
        allow_delegation=False,
    )

    task = Task(
        description=(
            f"Run agent402_prepay_check on {target_url}. "
            "Summarize the returned JSON (fixes, findings, amounts). "
            "State clearly whether it is safe to proceed or that you WILL NOT PAY because fixes > 0."
        ),
        expected_output="A concise audit decision including fixes count, amounts/price, and pay/do-not-pay decision.",
        agent=inspector,
    )

    crew = Crew(agents=[inspector], tasks=[task], verbose=False)
    result = crew.kickoff()
    print("\n=== AGENT DECISION ===")
    print(result)


if __name__ == "__main__":
    main()
