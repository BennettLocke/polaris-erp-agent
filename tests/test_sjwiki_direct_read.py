"""Unit and integration tests for minimalist private Markdown Wiki (`SJWIKI_DIR`) direct read."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from src.core import channel_policy, llm, session, wecom_readonly
from src.core.agent import Agent
from src.core.config import Config, get_config
from src.core.tools import register_all_tools
from src.core.tools.caller import ToolCaller
from src.core.tools.registry import ToolRegistry
from src.knowledge.sjwiki import (
    DEFAULT_SJWIKI_DIR,
    MAX_DOC_BYTES,
    format_wiki_tool_result,
    get_sjwiki_dir,
    read_wiki_doc,
    read_wiki_index,
)


def _reset_config():
    Config._instance = None
    get_config.cache_clear()


@pytest.fixture
def sample_wiki(tmp_path: Path, monkeypatch) -> Path:
    wiki = tmp_path / "sjwiki"
    wiki.mkdir()
    (wiki / "index.md").write_text(
        "# 肆计包装私有知识库总目录\n\n"
        "- `rules.md`：核心业务规则与起订量\n"
        "- `ops/factory_sop.md`：加工厂实操与定制例外条款\n"
        "- `roadmap.md`：产品路线图\n",
        encoding="utf-8",
    )
    (wiki / "rules.md").write_text(
        "# 核心业务规则\n\n"
        "常规礼盒按整件起订。\n\n"
        "## 末尾例外条款\n"
        "例外条款-ROOT-999：老客户补单满 50 套可走零散出库通道。\n",
        encoding="utf-8",
    )
    ops_dir = wiki / "ops"
    ops_dir.mkdir()
    long_middle = "\n".join(f"第 {i} 条操作步骤：按标准工单核对版面、颜色与数量。" for i in range(1, 120))
    (ops_dir / "factory_sop.md").write_text(
        "# 加工厂实操 SOP\n\n"
        f"{long_middle}\n\n"
        "## 定价例外条款（末尾完整校验）\n"
        "例外条款-TAIL-888：加急单 24 小时出货免收第二次调机版费。\n",
        encoding="utf-8",
    )
    # Non-markdown files inside wiki should never be readable.
    (wiki / "secret.env").write_text("API_KEY=should_never_read\n", encoding="utf-8")
    (wiki / "helper.py").write_text("print('nope')\n", encoding="utf-8")
    (wiki / "notes.txt").write_text("plain text\n", encoding="utf-8")
    (wiki / "README").write_text("no suffix\n", encoding="utf-8")

    monkeypatch.setenv("SJWIKI_DIR", str(wiki))
    return wiki


def test_default_sjwiki_dir_and_env_override(monkeypatch, tmp_path):
    monkeypatch.delenv("SJWIKI_DIR", raising=False)
    _reset_config()
    assert get_sjwiki_dir() == Path(DEFAULT_SJWIKI_DIR)
    assert str(get_sjwiki_dir()) == "/opt/sjwiki"
    assert get_config().sjwiki_dir == "/opt/sjwiki"

    custom = tmp_path / "custom_wiki"
    monkeypatch.setenv("SJWIKI_DIR", str(custom))
    _reset_config()
    assert get_sjwiki_dir() == custom
    assert get_config().sjwiki_dir == str(custom)


def test_read_index_and_full_doc_root_and_subdir_preserves_tail_exceptions(sample_wiki: Path):
    idx = read_wiki_index()
    assert idx["ok"] is True
    assert idx["path"] == "index.md"
    assert idx["truncated"] is False
    assert "ops/factory_sop.md" in idx["content"]

    root_doc = read_wiki_doc("rules.md")
    assert root_doc["ok"] is True
    assert root_doc["path"] == "rules.md"
    assert root_doc["truncated"] is False
    assert "例外条款-ROOT-999" in root_doc["content"]

    sub_doc = read_wiki_doc("ops/factory_sop.md")
    assert sub_doc["ok"] is True
    assert sub_doc["path"] == "ops/factory_sop.md"
    assert sub_doc["truncated"] is False
    assert "第 1 条操作步骤" in sub_doc["content"]
    assert "第 119 条操作步骤" in sub_doc["content"]
    assert "例外条款-TAIL-888：加急单 24 小时出货免收第二次调机版费。" in sub_doc["content"]


def test_oversized_markdown_triggers_200kb_guard_with_explicit_notice(sample_wiki: Path):
    huge_file = sample_wiki / "huge.md"
    huge_file.write_bytes(b"# Huge\n" + (b"a" * (MAX_DOC_BYTES + 1024)))

    res = read_wiki_doc("huge.md")
    assert res["ok"] is True
    assert res["truncated"] is True
    assert res["size_bytes"] > MAX_DOC_BYTES
    assert "防爆保护上限" in res["content"]


@pytest.mark.parametrize(
    "bad_path",
    [
        "",
        "   ",
        "../outside.md",
        "ops/../../outside.md",
        "ops/../rules.md",
        "/etc/passwd",
        "/etc/passwd.md",
        "/opt/sjwiki/index.md",
        r"ops\..\rules.md",
        "rules.md\x00.txt",
        "rules.md\n",
        "C:/Windows/win.md",
        "secret.env",
        "helper.py",
        "notes.txt",
        "README",
        "./rules.md",
        "ops//factory_sop.md",
    ],
)
def test_path_security_blocks_traversal_absolute_non_md_and_illegal_chars(sample_wiki: Path, bad_path: str):
    res = read_wiki_doc(bad_path)
    assert res["ok"] is False
    assert res["error"] == "invalid_path"
    formatted = format_wiki_tool_result(res)
    assert "[WIKI_UNAVAILABLE: invalid_path]" in formatted
    assert not channel_policy.contains_sensitive_leak(formatted)


def test_symlink_escape_and_non_md_symlink_are_blocked(sample_wiki: Path, tmp_path: Path):
    outside_md = tmp_path / "outside_secret.md"
    outside_md.write_text("# Outside Secret\nSHOULD NEVER BE READ\n", encoding="utf-8")

    escape_link = sample_wiki / "escape.md"
    escape_link.symlink_to(outside_md)

    non_md_link = sample_wiki / "sneaky.md"
    non_md_link.symlink_to(sample_wiki / "secret.env")

    broken_link = sample_wiki / "broken.md"
    broken_link.symlink_to(tmp_path / "nonexistent_outside.md")

    for target in ("escape.md", "sneaky.md", "broken.md"):
        res = read_wiki_doc(target)
        assert res["ok"] is False
        assert res["error"] == "invalid_path"
        assert "SHOULD NEVER BE READ" not in str(res)
        assert "should_never_read" not in str(res)


def test_graceful_degradation_missing_dir_missing_index_missing_doc(tmp_path: Path, monkeypatch):
    # 1. SJWIKI_DIR does not exist at all
    missing_dir = tmp_path / "does_not_exist"
    monkeypatch.setenv("SJWIKI_DIR", str(missing_dir))
    idx_res = read_wiki_index()
    assert idx_res["ok"] is False
    assert idx_res["error"] == "wiki_dir_missing"
    assert not channel_policy.contains_sensitive_leak(format_wiki_tool_result(idx_res))

    doc_res = read_wiki_doc("rules.md")
    assert doc_res["ok"] is False
    assert doc_res["error"] == "wiki_dir_missing"

    # 2. SJWIKI_DIR is a regular file, not a directory
    not_a_dir = tmp_path / "not_a_dir"
    not_a_dir.write_text("file", encoding="utf-8")
    monkeypatch.setenv("SJWIKI_DIR", str(not_a_dir))
    assert read_wiki_index()["error"] == "wiki_dir_unavailable"

    # 3. SJWIKI_DIR exists, but index.md and target doc are missing
    empty_wiki = tmp_path / "empty_wiki"
    empty_wiki.mkdir()
    monkeypatch.setenv("SJWIKI_DIR", str(empty_wiki))
    missing_idx = read_wiki_index()
    assert missing_idx["ok"] is False
    assert missing_idx["error"] == "index_missing"
    assert not channel_policy.contains_sensitive_leak(format_wiki_tool_result(missing_idx))

    missing_doc = read_wiki_doc("ops/not_found.md")
    assert missing_doc["ok"] is False
    assert missing_doc["error"] == "doc_missing"
    assert not channel_policy.contains_sensitive_leak(format_wiki_tool_result(missing_doc))


def test_tool_registry_and_tool_caller_integration(sample_wiki: Path):
    register_all_tools()
    tools = ToolRegistry.list_tools()
    assert "read_wiki_index" in tools
    assert "read_wiki_doc" in tools

    caller = ToolCaller()
    idx = caller.call("read_wiki_index")
    assert idx["ok"] is True and "ops/factory_sop.md" in idx["content"]

    doc = caller.call("read_wiki_doc", path="ops/factory_sop.md")
    assert doc["ok"] is True and "例外条款-TAIL-888" in doc["content"]

    blocked = caller.call("read_wiki_doc", path="../etc/passwd")
    assert blocked["ok"] is False and blocked["error"] == "invalid_path"


def test_channel_agent_two_step_wiki_index_then_full_doc_and_whitelist_isolation(
    sample_wiki: Path, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr(session, "HISTORY_DIR", tmp_path / "history")
    monkeypatch.setattr(wecom_readonly, "get_native_db_client", Mock(side_effect=AssertionError))

    tool_outputs: list[tuple[str, str]] = []
    exposed_by_policy: dict[str, list[str]] = {}

    def two_step_wiki_llm(messages, tools=None):
        tool_names = [t["function"]["name"] for t in (tools or [])]
        if isinstance(messages[-1], ToolMessage):
            tool_outputs.append((messages[-1].name, messages[-1].content))
            if messages[-1].name == "read_wiki_index":
                assert "ops/factory_sop.md" in messages[-1].content
                return AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "c_doc", "name": "read_wiki_doc", "args": {"path": "ops/factory_sop.md"}}
                    ],
                )
            if messages[-1].name == "read_wiki_doc":
                assert "例外条款-TAIL-888" in messages[-1].content
                return AIMessage(content="根据加工厂 SOP，加急单 24 小时出货免收第二次调机版费。")
            return AIMessage(content=channel_policy.DENIED)

        exposed_by_policy["last"] = tool_names
        user_text = next(m.content for m in reversed(messages) if isinstance(m, HumanMessage))
        if "加工厂" in user_text:
            return AIMessage(
                content="",
                tool_calls=[{"id": "c_idx", "name": "read_wiki_index", "args": {}}],
            )
        return AIMessage(content="ok")

    monkeypatch.setattr(llm, "llm_chat_with_tools", two_step_wiki_llm)
    agent = Agent()

    # 1. Internal readonly channel gets full 2-step index -> full-doc flow
    res = agent.run_channel("加工厂加急单版费有什么例外条款？", session_id="wiki_int_1", channel_policy="internal_readonly")
    assert not res.denied
    assert res.tools_called == ("read_wiki_index", "read_wiki_doc")
    assert "免收第二次调机版费" in res.reply
    assert "read_wiki_index" in exposed_by_policy["last"]
    assert "read_wiki_doc" in exposed_by_policy["last"]
    assert any(name == "read_wiki_doc" and "例外条款-TAIL-888" in content for name, content in tool_outputs)

    # 2. External customer channels MUST NOT expose or allow private Wiki tools
    for cust_policy in ("external_customer", "qianniu_cs"):
        schemas = channel_policy.get_policy_tool_schemas(cust_policy)
        names = [s["function"]["name"] for s in schemas]
        assert names == ["search_knowledge"]
        assert "read_wiki_index" not in names and "read_wiki_doc" not in names
        assert ToolCaller().call("read_wiki_index", channel_policy=cust_policy) == channel_policy.DENIED
        assert ToolCaller().call("read_wiki_doc", channel_policy=cust_policy, path="rules.md") == channel_policy.DENIED

    # 3. Missing SJWIKI_DIR degrades gracefully in ChannelAgent without breaking normal conversation
    monkeypatch.setenv("SJWIKI_DIR", str(tmp_path / "missing_wiki_dir"))
    degraded_out = ToolCaller().call("read_wiki_index", channel_policy="internal_readonly")
    assert "[WIKI_UNAVAILABLE: wiki_dir_missing]" in degraded_out
    assert degraded_out != channel_policy.DENIED
