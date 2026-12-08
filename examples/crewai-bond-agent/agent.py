"""A CrewAI buyer agent for Agent402 Bond v2, driven over MCP.

The agent gets the five Bond v2 tools (bond_v2_quote, bond_v2_start,
bond_v2_result, bond_v2_accept, bond_v2_settle) from the pay-mcp stdio
MCP server that `demo.ts --serve` prints. The client is built from the
printed command/args/env unchanged (plus X402_BOND_CONFIRM_ABOVE_USD=3
on the local fork, where the CrewAI client cannot show the purchase
confirmation form).

This segment wires the agent and the two run tasks; the two-round
driver lives in run.py.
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
            "mainnet. You use only the five Bond v2 tools from pay-mcp. "
            "You never invent amounts or addresses: every action goes "
            "through a tool against http://127.0.0.1:8791, and you read "
            "the terms and results the tools return."
        ),
        tools=tools,
        llm=MODEL,
        verbose=True,
    )


def run_one_task(agent: Agent) -> Task:
    """Run 1 skeleton: open a no-deliver deal, watch, settle. Not run yet."""
    return Task(
        description=(
            "Run 1 (seller default). Call bond_v2_quote on "
            "http://127.0.0.1:8791 and report the terms (price, seller "
            "bond, buyer deposit). If accepted, call bond_v2_start with "
            "input containing 'no-deliver'. The seller will not deliver. "
            "Report the deal address. (Watching and settling are wired "
            "in the next segment.)"
        ),
        expected_output=(
            "The quote terms and, if the deal opened, the deal address."
        ),
        agent=agent,
    )


def run_two_task(agent: Agent) -> Task:
    """Run 2 skeleton: open a delivered deal, verify, accept, settle."""
    return Task(
        description=(
            "Run 2 (delivered). Call bond_v2_quote and open a deal with a "
            "delivery input. Once the fork clock passes the deadline, "
            "call bond_v2_result to verify the work, bond_v2_accept good "
            "work, then bond_v2_settle to claim and close. Report the "
            "USDC balance change. (Wired in the next segment.)"
        ),
        expected_output=(
            "The verified work, the accept result, and the buyer's net "
            "USDC change for the delivered run."
        ),
        agent=agent,
    )
