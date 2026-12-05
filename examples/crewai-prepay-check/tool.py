"""CrewAI tool: check an x402 paid endpoint BEFORE paying it.

Runs the read-only check from @agent402-dev/pay-server:

    npx -y @agent402-dev/pay-server check <url> --json

The check sends exactly one request to the endpoint, without a payment
header. Nothing is signed or paid, and no key or wallet is read. The tool
returns the CLI's JSON report to the agent: `fixes` (how many findings a
buyer would fail on), `findings` (level/code/message), the price findings
with the amounts asked, and `signedOrPaid: false`.
"""

import json
import re
import subprocess
import tempfile
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

PAY_SERVER_PACKAGE = "@agent402-dev/pay-server"
LOCAL_HOSTS = {"localhost", "127.0.0.1"}


class PrePayCheckInput(BaseModel):
    url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")


def url_problem(url: str) -> str | None:
    """Why this URL is refused before the check runs, or None to allow it.

    Only https URLs are checked. The one exception is http on localhost /
    127.0.0.1, so the check can be tried against a local test server; the
    pay-server CLI itself never sends a payment header either way.
    """
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "https" and host:
        return None
    if parsed.scheme == "http" and host in LOCAL_HOSTS:
        return None
    return (
        "Refused: only https URLs are checked (http is allowed only for "
        f"localhost / 127.0.0.1 test servers). Got: {url!r}. Nothing was requested."
    )


class PrePayCheckTool(BaseTool):
    name: str = "prepay_check"
    description: str = (
        "Check an x402 paid endpoint before paying it. Sends one request "
        "without a payment header and returns the check report as JSON: "
        "fixes (number of problems a buyer would fail on), findings, and "
        "the price asked. Nothing is signed or paid. Do not pay when fixes > 0."
    )
    args_schema: type[BaseModel] = PrePayCheckInput

    def _run(self, url: str) -> str:
        problem = url_problem(url)
        if problem:
            return json.dumps({"url": url, "fixes": None, "error": problem, "findings": [], "signedOrPaid": False})
        try:
            # Run npx from a neutral directory, not from this repo: inside
            # the toolkit tree npm resolves @agent402-dev/pay-server to the
            # workspace's own TypeScript source instead of the published
            # package, and the CLI shim ends up "not found".
            proc = subprocess.run(
                ["npx", "-y", PAY_SERVER_PACKAGE, "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=120,
                cwd=tempfile.gettempdir(),
            )
        except FileNotFoundError:
            return json.dumps({"url": url, "fixes": None, "error": "npx not found: Node.js 18+ is required.", "findings": [], "signedOrPaid": False})
        except subprocess.TimeoutExpired:
            return json.dumps({"url": url, "fixes": None, "error": "The check timed out after 120 seconds.", "findings": [], "signedOrPaid": False})
        # The CLI exits 1 when fixes > 0; that is a report, not a crash.
        out = proc.stdout.strip()
        try:
            report = json.loads(out)
        except json.JSONDecodeError:
            detail = out[:500] if out else proc.stderr.strip()[:500]
            return json.dumps({"url": url, "fixes": None, "error": f"Could not parse the check output: {detail}", "findings": [], "signedOrPaid": False})
        # Surface the amounts asked as their own field, lifted from the
        # "price" findings (e.g. 'accepts[0]: Solana mainnet, 0.05 USDC
        # (amount "50000")'), so the agent can quote the price directly.
        amounts = []
        for finding in report.get("findings", []):
            if finding.get("code") == "price":
                amounts.append(finding.get("message", ""))
                m = re.search(r'amount "(\d+)"', finding.get("message", ""))
                if m:
                    amounts.append(f"amount {m.group(1)} (base units)")
        report["amounts"] = amounts
        return json.dumps(report)
