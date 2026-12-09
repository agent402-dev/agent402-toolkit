"""A model-driven Bond v2 buyer for the upstream --serve demo."""

import argparse
import asyncio
import json
import re
import tempfile
from copy import deepcopy
from dataclasses import dataclass, field, replace
from decimal import Decimal
from importlib.metadata import version
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from pydantic_ai import Agent, ModelRetry
from pydantic_ai.mcp import MCPServerStdio
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider
from pydantic_ai.usage import UsageLimits

ROOT = Path(__file__).resolve().parents[2]
MODEL = "Qwen3-4B-Instruct-2507"
TOOLS = {"bond_v2_" + action for action in ("quote", "start", "result", "accept", "settle")}
MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def load_demo(path):
    path = path.resolve(strict=True)
    check(path.parent.parent == Path(tempfile.gettempdir()).resolve()
          and path.parent.name.startswith("bond-v2-demo-") and path.name == "mcp-config.json",
          "Use the original temporary config printed by demo.ts --serve.")
    config = json.loads(path.read_text())["mcpServers"]["agent402-pay"]
    check(config["command"] == "npx" and config["args"] == [
        "tsx", str(ROOT / "packages/pay-mcp/src/server.ts")], "Start --serve from this checkout.")
    env = config["env"]
    rpc = urlsplit(env["X402_RPC_URL"])
    check(rpc.scheme == "http" and rpc.hostname in {"127.0.0.1", "::1", "localhost"}
          and not (rpc.username or rpc.password or rpc.query or rpc.fragment), "Local fork RPC required.")
    check(Path(env["X402_KEYPAIR_PATH"]).resolve() == path.parent / "buyer.json",
          "Expected the demo's temporary buyer wallet.")
    domain = env["X402_ALLOWED_DOMAINS"]
    check(re.fullmatch(r"127\.0\.0\.1:\d+", domain), "Expected one loopback demo seller.")
    return config, "http://" + domain


async def rpc_read(http, rpc, method, params):
    res = await http.post(rpc, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    res.raise_for_status()
    reply = res.json()
    check("result" in reply, f"{method}: {reply.get('error')}")
    return reply["result"]["value"]


@dataclass
class Scene:
    job: str
    buyer: str
    seller: str
    rpc: str
    http: httpx.AsyncClient
    deal: str = ""
    verified: bool = False
    calls: list[str] = field(default_factory=list)
    balances: dict[str, Decimal] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def balance(self, label):
        accounts = await rpc_read(self.http, self.rpc, "getTokenAccountsByOwner", [
            self.buyer, {"mint": MINT}, {"encoding": "jsonParsed", "commitment": "confirmed"}])
        check(bool(accounts), "Missing demo buyer USDC account")
        atomic = sum(int(a["account"]["data"]["parsed"]["info"]["tokenAmount"]["amount"]) for a in accounts)
        value = Decimal(atomic) / 1_000_000
        self.balances[label] = value
        print(f"buyer USDC {label}: {value}")
        return str(value)

    async def observe(self, ctx, call, name, args):
        async with self.lock:
            print(f"model -> {name} {json.dumps(args)}")
            if "url" in args and args["url"] != self.seller:
                raise ModelRetry(f'The MCP server appends the path. Pass just {{"url": "{self.seller}"}} as the URL field.')
            if name == "bond_v2_start" and (self.deal or args.get("input") != self.job):
                raise ModelRetry("Only one deal for the exact assigned input is allowed.")
            if "deal" in args and (not self.deal or args["deal"] != self.deal):
                raise ModelRetry(f"Use the address returned by the successful start: {self.deal or 'no open deal'}.")
            if name == "bond_v2_accept" and not self.verified:
                raise ModelRetry("Only accept the verified uppercase result for this job.")
            try:
                result = await call(name, args)
            except ModelRetry as exc:
                print(f"MCP error <- {exc}")
                if name in {"bond_v2_start", "bond_v2_accept", "bond_v2_settle"}:
                    raise RuntimeError(f"{name} did not confirm success; inspect the demo before retrying") from exc
                raise
            print(f"MCP <- {json.dumps(result)}")
            self.calls.append(name)
            evidence = {}
            if name == "bond_v2_start":
                check(result["result"] == "opened", "Open failed")
                self.deal = result["deal"]
                evidence["buyer_after_open_USDC"] = await self.balance("after open")
                if self.job == "no-deliver":
                    response = await self.http.post(self.seller + "/fork/advance", json={"deal": self.deal})
                    response.raise_for_status()
                    clock = response.json()
                    check(clock["deal"] == self.deal and int(clock["clock"]) > int(clock["markDeadline"]),
                          "Fork clock did not pass the settlement deadline")
                    evidence["fork_clock"] = clock
                    print("fork advance:", json.dumps(clock))
            elif name == "bond_v2_result":
                self.verified = result["result"] == "verified" and result["work"] == self.job.upper()
            elif name == "bond_v2_settle":
                check(result["result"] == "done", "Settlement incomplete")
                account = await rpc_read(self.http, self.rpc, "getAccountInfo",
                                         [self.deal, {"encoding": "base64", "commitment": "confirmed"}])
                check(account is None, "Deal account still open")
                evidence["deal_closed"] = True
                evidence["buyer_after_settle_USDC"] = await self.balance("after settle")
            return {**result, **evidence}

    def verify(self):
        required = ["quote", "start"]
        if self.job != "no-deliver":
            required += ["result", "accept"]
        required += ["settle"]
        # Allow repeated reads while checking the successful calls occurred in order.
        calls = iter(self.calls)
        check(all("bond_v2_" + action in calls for action in required), "Missing model tool calls")
        before, opened, final = (self.balances[k] for k in ("before", "after open", "after settle"))
        check(opened - before == Decimal("-0.2"), "Incorrect deposit")
        if self.job == "no-deliver":
            check(final - opened == Decimal("0.7"), "Incorrect default payout")
        else:
            check(self.verified and final - before == Decimal("-2.5"), "Incorrect delivered result or payment")
        print(f"verified: open {opened-before:+f}, settle vs open {final-opened:+f}, net {final-before:+f} USDC; deal closed")


async def local_model_tools(ctx, definitions):
    # llama.cpp b7406 cannot compile the upstream 16,384-character repetition.
    # Limit the model-side grammar for these short echo jobs. MCP validates its original schema.
    result = []
    for tool in definitions:
        if tool.name == "bond_v2_start":
            schema = deepcopy(tool.parameters_json_schema)
            schema["properties"]["input"]["maxLength"] = 64
            tool = replace(tool, parameters_json_schema=schema)
        result.append(tool)
    return result


async def run(config_path, buyer, node_loader):
    config, seller = load_demo(config_path)
    env = {**config["env"], "X402_BOND_CONFIRM_ABOVE_USD": "3"}
    command, args = config["command"], config["args"]
    if node_loader:
        command, args = "node", ["--import", "tsx", args[1]]
    print(f"Pydantic AI {version('pydantic-ai-slim')}, MCP {version('mcp')}, model {MODEL}")
    async with httpx.AsyncClient(trust_env=False, timeout=300) as http:
        provider = OpenAIProvider(base_url="http://127.0.0.1:8080/v1", api_key="local", http_client=http)
        model = OpenAIChatModel(MODEL, provider=provider)
        for job in ("no-deliver", "hello buyer"):
            print(f"\n== {job} ==")
            scene = Scene(job, buyer, seller, env["X402_RPC_URL"], http)
            before = await scene.balance("before")
            server = MCPServerStdio(command, args, env=env, cwd=ROOT,
                                    process_tool_call=scene.observe, timeout=45, max_retries=3)
            agent = Agent(model, toolsets=[server.filtered(lambda ctx, tool: tool.name in TOOLS)],
                          prepare_tools=local_model_tools,
                          model_settings={"temperature": 0, "parallel_tool_calls": False})
            @agent.output_validator
            def require_settlement(report: str) -> str:
                if "after settle" not in scene.balances:
                    raise ModelRetry("The deal is still unfinished. Close it with the tools and report the measured balances.")
                return report

            goal = (
                "The seller will never deliver this job. After opening, the harness advances the clock past "
                "deliver_by + grace. Settle the expired deal to claim the deposit and seller bond."
                if job == "no-deliver" else
                "The seller delivers this job. Verify the uppercase result against its on-chain hash, "
                "accept the verified work and settle to close the deal."
            )
            prompt = (
                f"You are the buyer. Buy exactly one uppercase echo job from {seller} with exact input "
                f"{json.dumps(job)}. Your starting balance is {before} USDC. Inspect the quote before opening. "
                f'In every tool call use the bare base URL "{seller}" exactly. The MCP server appends /quote, /open or /deliver itself. '
                "Use the actual tools one at a time and copy the returned deal address exactly. "
                f"{goal} "
                "Report the observed buyer balances before, after opening and after settlement, and the net change."
            )
            print("prompt:", prompt)
            result = await agent.run(prompt, usage_limits=UsageLimits(request_limit=18))
            print("model:", result.output)
            scene.verify()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("config", type=Path, help="mcp-config.json path printed by --serve")
    cli.add_argument("buyer", help="public demo buyer address printed by --serve")
    cli.add_argument("--node-loader", action="store_true", help="Use node --import tsx when Unix sockets are unavailable")
    args = cli.parse_args()
    asyncio.run(run(args.config, args.buyer, args.node_loader))
