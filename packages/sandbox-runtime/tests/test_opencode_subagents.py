import asyncio
from unittest.mock import MagicMock

import pytest

from sandbox_runtime.opencode_server import OpenCodeServer
from sandbox_runtime.runtime_config import OpenCodeConfig


def opencode_config_for(provider: str, model: str, tmp_path) -> dict:
    config = OpenCodeConfig(
        provider=provider,
        model=model,
        mcp_servers=(),
        has_repository=True,
        workspace_path=tmp_path,
        session_id="sess-1",
    )
    server = OpenCodeServer(config, asyncio.Event(), MagicMock(), MagicMock(), environ={})
    return server.build_config({})


@pytest.mark.parametrize(
    ("provider", "model", "expected"),
    [
        ("openai", "gpt-5.6-sol", "openai/gpt-5.6-terra"),
        ("anthropic", "claude-opus-5-5", "anthropic/claude-sonnet-5-5"),
        ("xai", "grok-4.7", "xai/grok-4.7"),
    ],
)
def test_mid_subagent_runs_on_the_providers_mid_tier(provider, model, expected, tmp_path):
    config = opencode_config_for(provider, model, tmp_path)

    assert config["agents"]["mid"]["mode"] == "subagent"
    assert config["agents"]["mid"]["model"] == expected
