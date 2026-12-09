"""Offline tests for localhost guards, zero key-file reads, balance math, and goal-level prompts."""

from __future__ import annotations

import asyncio
import builtins
import json
import re
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from pydantic_ai.tools import ToolDefinition

from agent import (
    DEFAULT_LLM_BASE_URL,
    DEFAULT_LLM_MODEL,
    SYSTEM_PROMPT,
    ToolTraceRecorder,
    build_deliver_prompt,
    build_no_deliver_open_prompt,
    build_no_deliver_settle_prompt,
    build_subprocess_env,
    is_bond_v2_or_wallet_tool,
    load_mcp_server_config,
    parse_wallet_status,
    require_loopback_domain_list,
    require_loopback_url,
    resolve_llm_config,
    verify_deliver_balances,
    verify_no_deliver_balances,
)

FORBIDDEN_MCP_TOOL_NAMES = (
    "bond_v2_quote",
    "bond_v2_start",
    "bond_v2_result",
    "bond_v2_accept",
    "bond_v2_settle",
    "bond_v2_job_status",
    "bond_v2_reject",
    "bond_v2_wait_result",
    "wallet_status",
    "bond_job_quote",
    "bond_job_start",
    "bond_job_result",
    "bond_open",
    "bond_confirm_and_pay",
    "bond_settle",
    "bond_deal_status",
    "bond_find_sellers",
    "x402_fetch",
    "x402_quote",
    "x402_trust",
    "x402_untrust",
    "payment_history",
    "spending_report",
    "verify_receipt",
)


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8791",
        "http://127.0.0.1:8899/",
        "http://localhost:8791",
        "http://[::1]:8899",
        "https://localhost:8443",
    ],
)
def test_require_loopback_url_accepts_loopback(url: str) -> None:
    assert require_loopback_url(url) == url.rstrip("/")


@pytest.mark.parametrize(
    "url",
    [
        "https://api.mainnet-beta.solana.com",
        "https://example.com/quote",
        "http://192.168.1.10:8899",
        "http://10.0.0.5:8791",
        "http://127.0.0.1.attacker.example:8791",
        "ftp://127.0.0.1:8791",
        "http://user:pass@127.0.0.1:8791",
        "not-a-url",
    ],
)
def test_require_loopback_url_rejects_non_loopback(url: str) -> None:
    with pytest.raises(ValueError):
        require_loopback_url(url)


def test_require_loopback_domain_list() -> None:
    require_loopback_domain_list("127.0.0.1:8791, localhost:8792, [::1]:8793")
    with pytest.raises(ValueError):
        require_loopback_domain_list("127.0.0.1:8791,api.example.com")
    with pytest.raises(ValueError):
        require_loopback_domain_list("")


def test_load_mcp_config_never_reads_key_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    key_path = tmp_path / "buyer.json"
    key_path.write_text("[1,2,3,4]", encoding="utf-8")
    solana_key_path = tmp_path / "solana-id.json"
    solana_key_path.write_text("[9,9,9,9]", encoding="utf-8")

    config_path = tmp_path / "mcp-config.json"
    raw_env = {
        "X402_BOND_SELLERS": "SellerPubkey1111111111111111111111111111111",
        "X402_BOND_MAX_USD": "3",
        "X402_MAX_USD_PER_DAY": "5",
        "X402_ALLOWED_DOMAINS": "127.0.0.1:8791",
        "X402_BOND_V2_PROGRAM": "Dpvdw53zwFbNhNp4KiTBXS1SNge467M8frtHn2Gr36Ev",
        "X402_KEYPAIR_PATH": str(key_path),
        "SOLANA_KEYPAIR_PATH": str(solana_key_path),
        "X402_RPC_URL": "http://127.0.0.1:8899",
        "X402_HISTORY_PATH": str(tmp_path / "history.jsonl"),
    }
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "agent402-pay": {
                        "command": "npx",
                        "args": ["tsx", "/abs/path/to/server.ts"],
                        "env": raw_env,
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    real_open = builtins.open

    def guarded_open(file: Any, *args: Any, **kwargs: Any) -> Any:
        resolved = Path(file).resolve() if isinstance(file, (str, Path)) else None
        if resolved in (key_path.resolve(), solana_key_path.resolve()):
            raise AssertionError(f"Secret key file must never be opened: {resolved}")
        return real_open(file, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", guarded_open)

    cfg = load_mcp_server_config(config_path)
    assert cfg.command == "npx"
    assert cfg.args == ["tsx", "/abs/path/to/server.ts"]
    for k, v in raw_env.items():
        assert cfg.env[k] == v
    assert cfg.env["X402_BOND_CONFIRM_ABOVE_USD"] == "3"


def test_load_mcp_config_rejects_non_local_rpc_or_domains(tmp_path: Path) -> None:
    bad_rpc = tmp_path / "bad-rpc.json"
    bad_rpc.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "agent402-pay": {
                        "command": "npx",
                        "args": ["tsx", "server.ts"],
                        "env": {
                            "X402_RPC_URL": "https://api.mainnet-beta.solana.com",
                            "X402_ALLOWED_DOMAINS": "127.0.0.1:8791",
                        },
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="X402_RPC_URL"):
        load_mcp_server_config(bad_rpc)

    bad_domain = tmp_path / "bad-domain.json"
    bad_domain.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "agent402-pay": {
                        "command": "npx",
                        "args": ["tsx", "server.ts"],
                        "env": {
                            "X402_RPC_URL": "http://127.0.0.1:8899",
                            "X402_ALLOWED_DOMAINS": "seller.example.com",
                        },
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="X402_ALLOWED_DOMAINS"):
        load_mcp_server_config(bad_domain)


def test_build_subprocess_env_excludes_llm_secrets() -> None:
    base_env = {
        "PATH": "/usr/bin",
        "HOME": "/tmp/home",
        "LLM_API_KEY": "sk-secret-must-not-leak",
        "OPENAI_API_KEY": "sk-openai-must-not-leak",
    }
    mcp_env = {"X402_RPC_URL": "http://127.0.0.1:8899"}
    sub_env = build_subprocess_env(mcp_env, base_env=base_env)
    assert sub_env["PATH"] == "/usr/bin"
    assert sub_env["X402_RPC_URL"] == "http://127.0.0.1:8899"
    assert "LLM_API_KEY" not in sub_env
    assert "OPENAI_API_KEY" not in sub_env


def test_resolve_llm_config_defaults_and_hosted_key_requirement() -> None:
    local_cfg = resolve_llm_config({})
    assert local_cfg.base_url == DEFAULT_LLM_BASE_URL
    assert local_cfg.model == DEFAULT_LLM_MODEL
    assert local_cfg.is_local is True
    assert local_cfg.api_key == "ollama"

    with pytest.raises(ValueError, match="LLM_API_KEY"):
        resolve_llm_config({"LLM_BASE_URL": "https://api.openai.com/v1", "LLM_MODEL": "gpt-4o-mini"})

    hosted_cfg = resolve_llm_config(
        {
            "LLM_BASE_URL": "https://api.openai.com/v1",
            "LLM_MODEL": "gpt-4o-mini",
            "LLM_API_KEY": "test-hosted-key",
        }
    )
    assert hosted_cfg.is_local is False
    assert hosted_cfg.model == "gpt-4o-mini"
    assert hosted_cfg.api_key == "test-hosted-key"


def test_tool_trace_recorder_blocks_non_loopback_urls() -> None:
    recorder = ToolTraceRecorder()
    called = False

    async def fake_call_tool(
        name: str, args: dict[str, Any], *, metadata: dict[str, Any] | None = None
    ) -> str:
        nonlocal called
        del name, args, metadata
        called = True
        return '{"result": "ok"}'

    with pytest.raises(ValueError, match="local fork only"):
        asyncio.run(
            recorder.process_tool_call(
                None,  # type: ignore[arg-type]
                fake_call_tool,
                "bond_v2_quote",
                {"url": "https://seller.example.com"},
            )
        )
    assert called is False
    assert recorder.events == []

    res = asyncio.run(
        recorder.process_tool_call(
            None,  # type: ignore[arg-type]
            fake_call_tool,
            "bond_v2_quote",
            {"url": "http://127.0.0.1:8791"},
        )
    )
    assert called is True
    assert res == '{"result": "ok"}'
    assert len(recorder.events) == 1
    assert recorder.events[0].parsed == {"result": "ok"}


def test_parse_wallet_status_and_balance_verification() -> None:
    snap = parse_wallet_status(
        json.dumps(
            {
                "address": "8gxycbsYz9yboTPgbEQypMitCRhT2GrG3toRJJeTi6UN",
                "balances": {"USDC": "5 USDC", "PREQ": "0 PREQ"},
            }
        )
    )
    assert snap.address == "8gxycbsYz9yboTPgbEQypMitCRhT2GrG3toRJJeTi6UN"
    assert snap.usdc == Decimal("5")

    r1_ok = verify_no_deliver_balances(
        before=Decimal("5"),
        after_open=Decimal("4.8"),
        after_settle=Decimal("5.5"),
    )
    assert all(c.ok for c in r1_ok)

    r1_bad = verify_no_deliver_balances(
        before=Decimal("5"),
        after_open=Decimal("4.8"),
        after_settle=Decimal("5.0"),
    )
    assert r1_bad[0].ok is True
    assert r1_bad[1].ok is False
    assert r1_bad[2].ok is False

    r2_ok = verify_deliver_balances(before=Decimal("5.5"), after=Decimal("3"))
    assert all(c.ok for c in r2_ok)

    r2_bad = verify_deliver_balances(before=Decimal("5.5"), after=Decimal("5.3"))
    assert all(not c.ok for c in r2_bad)


def test_prompts_are_pure_goal_level_with_no_hardcoded_tool_names() -> None:
    prompts = [
        SYSTEM_PROMPT,
        build_no_deliver_open_prompt("http://127.0.0.1:8791", "no-deliver"),
        build_no_deliver_settle_prompt("Deal111111111111111111111111111111111111111"),
        build_deliver_prompt("http://127.0.0.1:8791", "hello bond v2"),
    ]
    for prompt in prompts:
        lowered = prompt.lower()
        for tool_name in FORBIDDEN_MCP_TOOL_NAMES:
            assert tool_name not in lowered, (
                f"Prompt must not hardcode MCP tool name {tool_name!r}: {prompt!r}"
            )
        assert not re.search(r"(?m)^\s*\d+\.\s", prompt), (
            f"Prompt must not prescribe a numbered step sequence: {prompt!r}"
        )


def test_tool_filter_exposes_all_bond_v2_and_wallet_tools() -> None:
    expected_included = (
        "wallet_status",
        "bond_v2_quote",
        "bond_v2_start",
        "bond_v2_result",
        "bond_v2_accept",
        "bond_v2_job_status",
        "bond_v2_reject",
        "bond_v2_settle",
    )
    expected_excluded = (
        "x402_fetch",
        "x402_quote",
        "bond_job_quote",
        "bond_job_start",
        "bond_open",
        "bond_settle",
    )
    for name in expected_included:
        assert is_bond_v2_or_wallet_tool(None, ToolDefinition(name=name)) is True
    for name in expected_excluded:
        assert is_bond_v2_or_wallet_tool(None, ToolDefinition(name=name)) is False


def test_tool_trace_recorder_serializes_concurrent_calls() -> None:
    recorder = ToolTraceRecorder()
    order: list[str] = []

    async def slow_call_tool(
        name: str, args: dict[str, Any], *, metadata: dict[str, Any] | None = None
    ) -> str:
        del args, metadata
        order.append(f"start:{name}")
        await asyncio.sleep(0.02 if name == "first" else 0.0)
        order.append(f"end:{name}")
        return '{"result": "ok"}'

    async def run_both() -> None:
        await asyncio.gather(
            recorder.process_tool_call(None, slow_call_tool, "first", {}),  # type: ignore[arg-type]
            recorder.process_tool_call(None, slow_call_tool, "second", {}),  # type: ignore[arg-type]
        )

    asyncio.run(run_both())
    assert order == ["start:first", "end:first", "start:second", "end:second"]


