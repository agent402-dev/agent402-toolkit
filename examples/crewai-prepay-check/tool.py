import json
import subprocess
from urllib.parse import urlparse
from crewai.tools import BaseTool
from pydantic import BaseModel, Field


class PrepayCheckInput(BaseModel):
    url: str = Field(..., description="HTTPS URL of the x402 endpoint to inspect.")


class Agent402PrepayCheckTool(BaseTool):
    name: str = "agent402_prepay_check"
    description: str = (
        "Checks an x402 paid endpoint without sending any payment header, key, or signature. "
        "Returns JSON with fixes, findings, and amounts. Rejects non-HTTPS URLs before running the CLI."
    )
    args_schema: type[BaseModel] = PrepayCheckInput

    def _run(self, url: str) -> str:
        parsed = urlparse(url.strip())
        if parsed.scheme.lower() != "https":
            return json.dumps({
                "error": "Rejected non-HTTPS URL before running check.",
                "url": url,
                "fixes": 1,
                "findings": [{"message": "Only HTTPS URLs are allowed."}],
                "amounts": []
            })

        try:
            proc = subprocess.run(
                ["npx", "-y", "@agent402-dev/pay-server", "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
        except Exception as exc:
            return json.dumps({
                "error": f"Failed to execute check CLI: {exc}",
                "fixes": 1,
                "findings": [],
                "amounts": []
            })

        output = proc.stdout.strip() or proc.stderr.strip()
        return output if output else json.dumps({
            "error": f"CLI exited with code {proc.returncode} and empty output",
            "fixes": 1,
            "findings": [],
            "amounts": []
        })
