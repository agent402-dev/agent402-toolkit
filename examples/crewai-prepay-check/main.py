"""CrewAI pre-pay check example.

Usage:
    python main.py https://<a live x402 endpoint>

The agent checks the endpoint with the prepay_check tool (one unpaid
request, nothing signed or paid) and answers with the price asked and the
number of fixes. Its instructions forbid paying anything, and forbid
paying at all when the check reports fixes > 0.

LLM configuration (environment variables, LiteLLM model names):

    PREPAY_LLM        model name, default "openai/qwen2.5-1.5b-instruct"
    PREPAY_LLM_BASE   API base URL, default "http://localhost:11434/v1"
    PREPAY_LLM_KEY    API key, default "sk-local" (a local server ignores it)

The defaults point at a local Ollama server running
Qwen2.5-1.5B-Instruct, so no paid API key is needed. Any other
OpenAI-compatible endpoint or hosted model works too, e.g.
PREPAY_LLM=openai/gpt-4o-mini with a real OPENAI_API_KEY.
"""

import os
import sys

from crewai import LLM, Agent, Crew, Task

from tool import PrePayCheckTool

MODEL = os.environ.get("PREPAY_LLM", "openai/qwen2.5-1.5b-instruct")
BASE_URL = os.environ.get("PREPAY_LLM_BASE", "http://localhost:11434/v1")
API_KEY = os.environ.get("PREPAY_LLM_KEY", "sk-local")


def build_crew(url: str) -> Crew:
    llm = LLM(model=MODEL, base_url=BASE_URL, api_key=API_KEY, temperature=0)
    checker = Agent(
        role="Pre-pay endpoint checker",
        goal=(
            "Check an x402 paid endpoint with the prepay_check tool before "
            "anyone pays it, and report the price asked and the fixes count."
        ),
        backstory=(
            "You are a careful buyer-side checker. You never pay anything, "
            "you never sign anything, and you hold no wallet or keys. "
            "Your hard rule: do not pay when fixes > 0. If the check reports "
            "fixes > 0, say clearly that you will not pay and name the fixes. "
            "If fixes is 0, report the price from the findings."
        ),
        tools=[PrePayCheckTool()],
        llm=llm,
        max_iter=6,
        verbose=False,
    )
    task = Task(
        description=(
            f"Use the prepay_check tool exactly once on this URL: {url}\n"
            "The tool returns a JSON report. Read its \"amounts\" field for "
            "the price the endpoint asks for, and its \"fixes\" field for the "
            "number of fixes. Then answer with: (1) the price, copied exactly "
            "from the amounts field; (2) the fixes count as a number; "
            "(3) whether you would pay. Remember: do not pay when fixes > 0, "
            "and never pay anything in this example. If fixes is 0, say the "
            "check passes and name the price."
        ),
        expected_output=(
            "A short answer naming the price asked, the fixes count, and "
            "whether payment would proceed (it must not when fixes > 0)."
        ),
        agent=checker,
    )
    return Crew(agents=[checker], tasks=[task], verbose=False)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    url = sys.argv[1]
    result = build_crew(url).kickoff()
    print(result.raw if hasattr(result, "raw") else result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
