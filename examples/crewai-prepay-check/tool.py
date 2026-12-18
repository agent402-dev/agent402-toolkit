import json
import os
import subprocess
import tempfile
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field


class PrepayCheckInput(BaseModel):
    url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")


PAY_SERVER_PACKAGE = "@agent402-dev/pay-server@0.15.6"
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
CHECK_TIMEOUT_SECONDS = 120
CHILD_ENV_KEYS = (
    "PATH",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
)
CHILD_ENV_PREFIXES = ("npm_config_", "NPM_CONFIG_")


def _origin(url: str) -> tuple[str, str, int | None] | None:
    try:
        parsed = urlparse(url)
        port = parsed.port or {"https": 443, "http": 80}.get(parsed.scheme)
    except ValueError:
        return None
    return parsed.scheme, (parsed.hostname or "").lower(), port


def _checkable(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return True
    return parsed.scheme == "http" and (parsed.hostname or "") in LOOPBACK_HOSTS


class PrepayCheckTool(BaseTool):
    name: str = "x402 pre-pay check"
    description: str = (
        "Check an x402 paid endpoint before paying it. Returns fixes, findings, "
        "amounts, and signedOrPaid=false. Nothing is signed or paid."
    )
    args_schema: type[BaseModel] = PrepayCheckInput
    allowed_url: str = ""

    def _run(self, url: str) -> str:
        if not self.allowed_url or _origin(url) is None or _origin(url) != _origin(self.allowed_url):
            return json.dumps({
                "url": url,
                "refused": True,
                "reason": "The tool only checks the exact origin approved by the operator.",
                "fixes": 1,
                "findings": [],
                "amounts": [],
            })
        if not _checkable(url):
            return json.dumps({
                "url": url,
                "refused": True,
                "reason": "Only HTTPS URLs and loopback HTTP URLs are checked.",
                "fixes": 1,
                "findings": [],
                "amounts": [],
            })

        try:
            proc = subprocess.run(
                ["npx", "-y", PAY_SERVER_PACKAGE, "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=CHECK_TIMEOUT_SECONDS,
                cwd=tempfile.gettempdir(),
                env={
                    key: value
                    for key, value in os.environ.items()
                    if key in CHILD_ENV_KEYS or key.startswith(CHILD_ENV_PREFIXES)
                },
            )
        except FileNotFoundError:
            return json.dumps({
                "url": url,
                "error": "npx not found: Node 18+ is required.",
                "fixes": 1,
                "findings": [],
                "amounts": [],
            })
        except subprocess.TimeoutExpired:
            return json.dumps({
                "url": url,
                "error": f"Check timed out after {CHECK_TIMEOUT_SECONDS}s.",
                "fixes": 1,
                "findings": [],
                "amounts": [],
            })

        try:
            return json.dumps(json.loads(proc.stdout))
        except json.JSONDecodeError:
            return json.dumps({
                "url": url,
                "error": "The check produced no JSON report.",
                "stderr": proc.stderr.strip()[-500:],
                "fixes": 1,
                "findings": [],
                "amounts": [],
            })
