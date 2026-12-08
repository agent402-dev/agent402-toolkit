"""A CrewAI buyer agent for Agent402 Bond v2, driven over MCP.

The agent gets the five Bond v2 tools (bond_v2_quote, bond_v2_start,
bond_v2_result, bond_v2_accept, bond_v2_settle) from the pay-mcp stdio
MCP server that `demo.ts --serve` prints, plus a local-fork-only
`advance_fork_clock` tool that moves the Surfpool clock past one deal's
deadline. The MCP client is built from the printed command/args/env
unchanged (plus X402_BOND_CONFIRM_ABOVE_USD=3 on the local fork, where the
CrewAI client cannot show the purchase confirmation form).

run.py wraps each tool so it prints the buyer and seller USDC balance
before and after every call, and drives the two runs described here.
"""

import json
import os
from pathlib import Path

from crewai import Agent, Task
from crewai_tools import MCPServerAdapter
from mcp import StdioServerParameters

BOND_V2_TOOLS = (
    "bond_v2_quote",
    "bond_v2_start",
    "bond_v2_result",
    "bond_v2_accept",
    "bond_v2_settle",
)

DEFAULT_CONFIG = Path(os.environ.get("MCP_CONFIG", "mcp-config.json"))
MODEL = os.environ.get("CREWAI_MODEL", "openai/sn-deepseek-v4-1-flash-1017")
GATEWAY_BASE_URL = os.environ.get("OPENAI_BASE_URL", "http://100.87.83.110:3065/v1")
SELLER_URL = os.environ.get("BOND_DEMO_URL", "http://127.0.0.1:8791")


def load_server_params(config_path: Path = DEFAULT_CONFIG) -> StdioServerParameters:
    """Read the printed mcp-config.json and build stdio server parameters.

    command/args/env are passed unchanged except for the local-fork-only
    X402_BOND_CONFIRM_ABOVE_USD=3 added on top, exactly as the demo
    README allows for a client that cannot show the confirmation form.
    """
    raw = json.loads(Path(config_path).read_text())
    server = raw["mcpServers"]["agent402-pay"]
    env = dict(server.get("env", {}))
    env["X402_BOND_CONFIRM_ABOVE_USD"] = "3"
    return StdioServerParameters(command=server["command"], args=list(server["args"]), env=env)


def mcp_tools(config_path: Path = DEFAULT_CONFIG) -> MCPServerAdapter:
    """Start the stdio MCP client and expose only the five Bond v2 tools."""
    return MCPServerAdapter(load_server_params(config_path), *BOND_V2_TOOLS)


def build_agent(tools) -> Agent:
    return Agent(
        role="Agent402 Bond v2 buyer agent",
        goal=(
            "Quote a job from the local demo seller, open the deal only "
            "when the terms and the wallet rules accept them, watch for "
            "delivery, accept good work or settle when the seller does "
            "not deliver, and report the USDC balance change for each run."
        ),
        backstory=(
            "You are a buyer's agent on a local Surfpool fork of Solana "
            "mainnet. You use the five Bond v2 tools from pay-mcp and one "
            "local-fork helper, advance_fork_clock. You never invent "
            "amounts or addresses: every action goes through a tool "
            f"against {SELLER_URL}, and you read the terms and results "
            "the tools return. Call the tools one at a time, in order, "
            "and pass the deal address that bond_v2_start returns to "
            "every later call."
        ),
        tools=tools,
        llm=MODEL,
        verbose=True,
    )


def run_one_task(agent: Agent) -> Task:
    """Run 1: open a no-deliver deal, let the deadline pass, settle."""
    return Task(
        description=(
            "Run 1 (the seller defaults). Work in this exact order and "
            "report each step's result:\n"
            f"1. bond_v2_quote on {SELLER_URL}; report the terms.\n"
            "2. bond_v2_start on the same URL with input "
            '"no-deliver demo job". The seller never delivers. Keep the '
            "returned deal address.\n"
            "3. bond_v2_result on the same URL and deal. It should say "
            "the work is not delivered / not marked (the seller broke its "
            "promise). Report what it says.\n"
            "4. bond_v2_settle on the deal now. It should be refused "
            "because the deadline has not passed yet. Report the refusal.\n"
            "5. advance_fork_clock on the deal to move the fork clock "
            "past deliver_by + grace. Report the returned clock.\n"
            "6. bond_v2_settle on the deal again. It should return done "
            "and close the deal, returning the buyer deposit and the "
            "seller bond. Report the result."
        ),
        expected_output=(
            "The quote terms; the deal address; the not-delivered result; "
            "the refused early settle; the advanced clock; and the final "
            "settle result (done) with the buyer and seller USDC balances "
            "after each step."
        ),
        agent=agent,
    )


def run_two_task(agent: Agent) -> Task:
    """Run 2: open a delivered deal, verify, accept, settle and close."""
    return Task(
        description=(
            "Run 2 (the seller delivers). Work in this exact order and "
            "report each step's result:\n"
            f"1. bond_v2_start on {SELLER_URL} with input "
            '"Agent402 demo: delivered". Keep the returned deal address.\n'
            "2. bond_v2_result on the same URL and deal. It should be "
            "verified, and the work should be the input in upper case. "
            "Confirm the on-chain output hash matches.\n"
            "3. bond_v2_accept on the deal to accept the work and pay the "
            "balance.\n"
            "4. bond_v2_settle on the deal to claim and close it. Report "
            "the result."
        ),
        expected_output=(
            "The deal address; the verified work (input in upper case); "
            "the accept result; and the final settle result that closes "
            "the deal, with the buyer and seller USDC balances after each "
            "step."
        ),
        agent=agent,
    )