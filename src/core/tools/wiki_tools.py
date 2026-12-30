"""Minimalist private Markdown Wiki tools registered in ToolRegistry."""

from __future__ import annotations

from typing import Any

from src.core.tools.registry import tool
from src.knowledge.sjwiki import read_wiki_doc as _read_wiki_doc
from src.knowledge.sjwiki import read_wiki_index as _read_wiki_index


@tool(
    "read_wiki_index",
    "读取私有 Markdown 知识库总目录 index.md，定位应查阅的静态业务规则、加工厂实操、客服 SOP 或路线图文档；动态 ERP 数据请使用 ERP 工具",
)
def read_wiki_index() -> dict[str, Any]:
    """读取私有 Markdown Wiki 总目录 `index.md`。"""
    return _read_wiki_index()


@tool(
    "read_wiki_doc",
    "按相对路径整篇直读私有 Markdown 知识库中的指定 .md 文档全文（先读 index.md 定位路径；禁止路径穿越与非 .md 文件）",
)
def read_wiki_doc(path: str) -> dict[str, Any]:
    """按相对路径整篇直读私有 Markdown Wiki 文档。"""
    return _read_wiki_doc(path)
