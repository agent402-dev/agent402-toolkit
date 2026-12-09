"""Bridge a CrewAI agent to the @agent402-dev/pay-mcp MCP server (stdio).

This runs the pay-mcp stdio server (the one `demo.ts --serve` prints as an
mcp-config.json) as a child process, speaks MCP over stdio, and exposes its
Bond v2 tools to a CrewAI agent as ordinary CrewAI tools.

Most framework MCP clients cannot answer MCP elicitation (a form), so the
purchase confirmation the pay-mcp server would otherwise ask for is turned off
for this local-fork example by adding X402_BOND_CONFIRM_ABOVE_USD=3 to the
server environment (the issue's documented carve-out). Every on-chain bond
rule still applies; only the extra human form is skipped, and only below $3.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
from contextlib import AsyncExitStack
from typing import Optional, Type

from pydantic import BaseModel, Field

from crewai.tools import BaseTool
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class BondMcp:
    """Owns the pay-mcp stdio server; exposes synchronous `call()`."""

    def __init__(self, config_path: str, extra_env: Optional[dict] = None):
        cfg = json.loads(open(config_path).read())
        srv = cfg["mcpServers"]["agent402-pay"]
        self.command = srv["command"]
        self.args = list(srv["args"])
        env = dict(os.environ)
        env.update(srv.get("env") or {})
        # Framework MCP clients here cannot answer elicitation; the issue allows
        # this local-fork-only override so the agent never blocks on a form.
        env.setdefault("X402_BOND_CONFIRM_ABOVE_USD", "3")
        if extra_env:
            env.update(extra_env)
        self.env = env
        self.calls: list[dict] = []  # ordered {tool, args, result}
        self.tools: list = []  # MCP Tool defs (name/description/inputSchema)
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._session: Optional[ClientSession] = None
        self._stop: Optional[asyncio.Event] = None
        self._ready = threading.Event()
        self._err: Optional[BaseException] = None
        self._thread: Optional[threading.Thread] = None

    # -- lifecycle ---------------------------------------------------------
    def start(self, timeout: float = 240.0) -> "BondMcp":
        self._thread = threading.Thread(target=self._run, name="bond-mcp", daemon=True)
        self._thread.start()
        if not self._ready.wait(timeout):
            raise RuntimeError(f"pay-mcp MCP server did not start within {timeout:.0f}s: {self._err}")
        if self._err is not None:
            raise self._err
        return self

    def _run(self) -> None:
        try:
            asyncio.run(self._amain())
        except BaseException as e:  # noqa: BLE001 - surfaced to the caller
            self._err = e
            self._ready.set()

    async def _amain(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._stop = asyncio.Event()
        params = StdioServerParameters(command=self.command, args=self.args, env=self.env)
        async with AsyncExitStack() as stack:
            read, write = await stack.enter_async_context(stdio_client(params))
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
            self._session = session
            self.tools = (await session.list_tools()).tools
            self._ready.set()
            await self._stop.wait()

    def close(self) -> None:
        if self._loop and self._stop:
            try:
                self._loop.call_soon_threadsafe(self._stop.set)
            except RuntimeError:
                pass

    # -- calls -------------------------------------------------------------
    def call(self, tool: str, arguments: dict, timeout: float = 300.0) -> dict:
        if self._err is not None:
            raise self._err
        fut = asyncio.run_coroutine_threadsafe(self._acall(tool, arguments), self._loop)
        return fut.result(timeout=timeout)

    async def _acall(self, tool: str, arguments: dict) -> dict:
        res = await self._session.call_tool(tool, arguments)
        text = "".join(c.text for c in res.content if getattr(c, "type", None) == "text")
        try:
            parsed = json.loads(text) if text else {"raw": None}
        except json.JSONDecodeError:
            parsed = {"raw": text}
        if getattr(res, "isError", False):
            parsed = {"isError": True, **parsed}
        self.calls.append({"tool": tool, "args": arguments, "result": parsed})
        return parsed


# -- CrewAI tool wrappers --------------------------------------------------
class _NoArgs(BaseModel):
    """No arguments."""


class _Url(BaseModel):
    url: str = Field(..., description="Seller job base URL, e.g. http://127.0.0.1:8791")


class _UrlInput(BaseModel):
    url: str = Field(..., description="Seller job base URL, e.g. http://127.0.0.1:8791")
    input: str = Field(..., description="The job input text; its hash is recorded with the deal")


class _UrlDeal(BaseModel):
    url: str = Field(..., description="Seller job base URL, e.g. http://127.0.0.1:8791")
    deal: str = Field(..., description="Bond v2 deal account address (base58) from bond_v2_start")


class _Deal(BaseModel):
    deal: str = Field(..., description="Bond v2 deal account address (base58) from bond_v2_start")


# name -> (args schema, description shown to the agent)
TOOL_SPECS: dict[str, tuple[Type[BaseModel], str]] = {
    "bond_v2_quote": (_Url,
        "Read the seller's Bond v2 job quote (GET /quote) and check it against this wallet's rules. "
        "Never signs. Returns result 'ok' with the terms, or 'refused' with reasons."),
    "bond_v2_start": (_UrlInput,
        "Buy the job: POST /open, verify the seller-signed open against your own terms, and lock your "
        "deposit on chain. Returns result 'opened' and the deal address, or 'refused'/'failed'/'unknown'."),
    "bond_v2_result": (_UrlDeal,
        "Fetch the delivered work and verify it against the output hash stored on chain and the seller "
        "signature. Never pays. Returns result 'verified' with the work, else 'working'/'not_delivered'/refused."),
    "bond_v2_accept": (_UrlDeal,
        "Accept verified work: pay the balance to the seller in one instruction. Returns result 'accepted' "
        "with the transaction, else 'refused'/'failed'."),
    "bond_v2_settle": (_Deal,
        "Once time or a decision has fixed the outcome, settle and claim what each side is owed to its "
        "payout account; the last claim closes the deal. Returns result 'done'."),
    "wallet_status": (_NoArgs,
        "Read-only: the buyer wallet address, its USDC balance, and the active limits and allowlists."),
}


def _build(bond: BondMcp, name: str, desc: str, schema: Type[BaseModel]) -> BaseTool:
    def _run(self, *args, **kwargs):  # noqa: ANN001
        payload = kwargs if kwargs else (args[0] if args and isinstance(args[0], dict) else {})
        payload = {k: v for k, v in payload.items() if v is not None}
        return json.dumps(bond.call(name, payload))

    cls = type(f"BondTool_{name}", (BaseTool,), {"_run": _run})
    return cls(name=name, description=desc, args_schema=schema)


def make_tools(bond: BondMcp) -> list[BaseTool]:
    return [_build(bond, name, desc, schema) for name, (schema, desc) in TOOL_SPECS.items()]
