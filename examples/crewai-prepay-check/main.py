"""CrewAI agent that checks an x402 endpoint BEFORE paying.
Refuses non-https URLs and refuses to pay when fixes > 0."""
import subprocess
import sys

from crewai import Agent, Task, Crew
from crewai.tools import BaseTool


class X402PrePayCheckTool(BaseTool):
    name: str = "x402_prepay_check"
    description: str = ("Check an x402 endpoint payment requirements before paying. "
                        "Accepts only https URLs. Returns the JSON (fixes, findings, amounts).")

    def _run(self, url: str) -> str:
        if not str(url).startswith("https://"):
            return "Error: only https URLs are allowed; the check was not started."
        result = subprocess.run(
            ["npx", "-y", "@agent402-dev/pay-server", "check", url, "--json"],
            capture_output=True,
            text=True,
            timeout=60,
        )
        return result.stdout.strip() or result.stderr.strip()


agent = Agent(
    role="x402 pre-payment checker",
    goal="Check the endpoint before paying, and refuse to pay when fixes > 0.",
    backstory="You are a cautious agent. You run the x402 pre-pay check exactly once, never sign or pay, and never pay when fixes > 0.",
    tools=[X402PrePayCheckTool()],
    verbose=True,
)

task = Task(
    description=(
        "Run the x402 pre-pay check on {url}. If the result reports fixes > 0, clearly say you will NOT pay. "
        "Otherwise report the price and state fixes: 0."
    ),
    expected_output="A short answer stating the price, the fixes count, and whether to pay.",
    agent=agent,
)

crew = Crew(agents=[agent], tasks=[task])


def main() -> None:
    url = sys.argv[1] if len(sys.argv) > 1 else "https://example.com"
    print(crew.kickoff(inputs={"url": url}))


if __name__ == "__main__":
    main()
