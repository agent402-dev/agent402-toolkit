import json
import os
import shutil
import subprocess
import tempfile

from pathlib import Path
from typing import Type
from urllib.parse import urlsplit

from crewai.tools import BaseTool
from pydantic import BaseModel, Field, PrivateAttr


class PrepayCheckInput(BaseModel):
    url: str = Field(
        ...,
        description="HTTPS URL of the x402 endpoint to inspect.",
    )


class PrepayCheckTool(BaseTool):
    name: str = "x402_prepay_check"

    description: str = (
        "Inspect an x402 endpoint before payment. "
        "Returns a JSON report containing required fixes, findings "
        "and available pricing information. "
        "Never signs or performs payments."
    )

    args_schema: Type[BaseModel] = PrepayCheckInput

    _cache: dict = PrivateAttr(default_factory=dict)

    @staticmethod
    def validate_url(url: str) -> None:
        try:
            parsed = urlsplit(url)

            if (
                parsed.scheme.lower() != "https"
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or any(ord(char) < 32 for char in url)
            ):
                raise ValueError

            # Accessing port also validates its numeric range.
            _ = parsed.port

        except ValueError:
            raise ValueError(
                "Only valid HTTPS URLs without embedded credentials "
                "are allowed."
            )

    @staticmethod
    def _build_command(url: str) -> list[str]:
        npx = shutil.which("npx")

        if not npx:
            raise RuntimeError(
                "npx was not found. Install Node.js 20 or later."
            )

        arguments = [
            "-y",
            "@agent402-dev/pay-server@0.15.0",
            "check",
            url,
            "--json",
        ]

        if os.name == "nt":
            node = shutil.which("node")

            npx_cli = (
                Path(npx).parent
                / "node_modules"
                / "npm"
                / "bin"
                / "npx-cli.js"
            )

            if not node or not npx_cli.is_file():
                raise RuntimeError(
                    "Unable to locate the npm CLI. "
                    "Check your Node.js installation."
                )

            return [
                node,
                str(npx_cli),
                *arguments,
            ]

        return [npx, *arguments]

    def _run(self, url: str) -> str:
        try:
            self.validate_url(url)

            if url in self._cache:
                return self._cache[url]

            report = self._execute_check(url)

            # Repeated requests for the same URL reuse the report.
            self._cache[url] = report

            return report

        except (ValueError, RuntimeError, OSError) as exc:
            return self._error(url, str(exc))

    def _execute_check(self, url: str) -> str:
        try:
            with tempfile.TemporaryDirectory(
                prefix="agent402-prepay-"
            ) as working_dir:
                result = subprocess.run(
                    self._build_command(url),
                    cwd=working_dir,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=120,
                    shell=False,
                    check=False,
                )

        except subprocess.TimeoutExpired:
            return self._error(
                url,
                "The endpoint check timed out.",
            )

        try:
            report = json.loads(result.stdout)

        except json.JSONDecodeError:
            return self._error(
                url,
                result.stderr.strip()
                or "The CLI did not return valid JSON.",
            )

        if not isinstance(report, dict):
            return self._error(
                url,
                "Unexpected CLI response format.",
            )

        if report.get("signedOrPaid") is not False:
            return self._error(
                url,
                "Unexpected payment status in CLI response.",
            )

        fixes = report.get("fixes")

        if (
            fixes is not None
            and (
                type(fixes) is not int
                or fixes < 0
            )
        ):
            return self._error(
                url,
                "Invalid fixes count in CLI response.",
            )

        findings = report.get("findings")

        if not isinstance(findings, list):
            return self._error(
                url,
                "Invalid findings in CLI response.",
            )

        # The CLI reports USDC pricing through price findings,
        # rather than a separate amounts field.
        report["amounts"] = [
            finding["message"]
            for finding in findings
            if isinstance(finding, dict)
            and finding.get("code") == "price"
            and isinstance(finding.get("message"), str)
        ]

        return json.dumps(report, indent=2)

    @staticmethod
    def _error(url: str, message: str) -> str:
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "findings": [],
                "amounts": [],
                "error": message,
                "signedOrPaid": False,
            },
            indent=2,
        )