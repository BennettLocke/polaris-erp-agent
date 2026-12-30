"""Minimalist private Markdown Wiki reader (index + full-doc direct read).

Design principles:
- Zero vector DB, zero embeddings, zero chunking RAG, zero third-party deps.
- Two-step workflow: read `index.md` to locate the right doc, then direct-read
  the entire `.md` document intact so trailing exception clauses are never lost.
- Strict path-traversal, symlink-escape, and `.md`-only security enforcement.
- Graceful degradation: missing directory, missing `index.md`, missing doc, or
  permission errors always return structured dicts without raising exceptions.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from src.utils import get_logger

logger = get_logger("sjagent.knowledge.sjwiki")

DEFAULT_SJWIKI_DIR = "/opt/sjwiki"
INDEX_FILENAME = "index.md"
# Anti-explosion guard only for abnormally huge files (>200KB).
# Normal business Markdown documents are always returned 100% intact.
MAX_DOC_BYTES = 200 * 1024


def get_sjwiki_dir() -> Path:
    """Resolve the private Wiki root directory from `SJWIKI_DIR` (default `/opt/sjwiki`)."""
    raw = str(os.environ.get("SJWIKI_DIR") or "").strip()
    target = raw if raw else DEFAULT_SJWIKI_DIR
    return Path(target).expanduser()


def _error_result(error: str, message: str, *, path: str = "") -> dict[str, Any]:
    return {
        "ok": False,
        "error": error,
        "path": path,
        "message": message,
    }


def _validate_relative_md_path(raw_path: Any) -> tuple[str | None, str | None]:
    """Validate and normalize a relative `.md` path before touching the filesystem.

    Returns `(normalized_path, error_message)`.
    """
    if not isinstance(raw_path, str):
        return None, "文档路径必须为非空字符串。"

    if "\x00" in raw_path or "\r" in raw_path or "\n" in raw_path:
        return None, "文档路径包含非法控制字符，已拒绝读取。"

    if "\\" in raw_path:
        return None, "文档路径禁止包含反斜杠，请使用正斜杠相对路径。"

    cleaned = raw_path.strip()
    if not cleaned:
        return None, "文档路径不能为空，请先读取 index.md 确认目标文档路径。"

    # Reject absolute POSIX/Windows paths or drive-letter prefixes (e.g. /etc/passwd, C:/foo.md).
    if cleaned.startswith("/") or Path(cleaned).is_absolute():
        return None, "禁止使用绝对路径，请传入相对于知识库根目录的 .md 路径。"

    segments = cleaned.split("/")
    if any(seg == "" or seg in {".", ".."} for seg in segments):
        return None, "文档路径包含非法目录段（如 ..、. 或空段），已拒绝读取。"

    if ":" in segments[0]:
        return None, "文档路径包含非法盘符或协议前缀，已拒绝读取。"

    normalized = "/".join(segments)
    if not normalized.lower().endswith(".md"):
        return None, "仅允许读取 .md 格式的 Markdown 文档。"

    return normalized, None


def _resolve_wiki_root(wiki_dir: Path | str | None = None) -> tuple[Path | None, dict[str, Any] | None]:
    """Resolve and validate the Wiki root directory with graceful degradation."""
    root = Path(wiki_dir).expanduser() if wiki_dir is not None else get_sjwiki_dir()
    try:
        if not root.exists():
            return None, _error_result(
                "wiki_dir_missing",
                "私有知识库目录暂不存在，已跳过 Wiki 读取，请继续使用其他工具或联系管理员检查。",
            )
        if not root.is_dir():
            return None, _error_result(
                "wiki_dir_unavailable",
                "私有知识库路径不是有效目录，已跳过 Wiki 读取。",
            )
        resolved = root.resolve(strict=True)
    except PermissionError:
        return None, _error_result(
            "wiki_dir_unavailable",
            "私有知识库目录无读取权限，已跳过 Wiki 读取。",
        )
    except OSError as exc:
        logger.warning(f"sjwiki root unavailable: {exc}")
        return None, _error_result(
            "wiki_dir_unavailable",
            "私有知识库目录暂不可访问，已跳过 Wiki 读取。",
        )
    return resolved, None


def _read_md_file(
    relative_path: str,
    *,
    wiki_dir: Path | str | None = None,
    missing_error: str = "doc_missing",
    missing_message: str | None = None,
) -> dict[str, Any]:
    normalized, path_err = _validate_relative_md_path(relative_path)
    if path_err or not normalized:
        return _error_result("invalid_path", path_err or "无效文档路径。", path=str(relative_path or ""))

    resolved_root, root_err = _resolve_wiki_root(wiki_dir)
    if root_err or resolved_root is None:
        return {**root_err, "path": normalized}

    candidate = resolved_root / normalized
    try:
        # Check lexically & via resolve(strict=True) to block any symlink escaping wiki_root.
        if not candidate.exists() and not candidate.is_symlink():
            return _error_result(
                missing_error,
                missing_message or f"未找到知识库文档：{normalized}。请先读取 index.md 确认准确路径。",
                path=normalized,
            )

        resolved_target = candidate.resolve(strict=True)
    except FileNotFoundError:
        # Broken symlink or missing file
        if candidate.is_symlink():
            return _error_result(
                "invalid_path",
                "目标路径为无效符号链接，已拒绝读取。",
                path=normalized,
            )
        return _error_result(
            missing_error,
            missing_message or f"未找到知识库文档：{normalized}。请先读取 index.md 确认准确路径。",
            path=normalized,
        )
    except PermissionError:
        return _error_result(
            "read_error",
            f"无权限读取知识库文档：{normalized}。",
            path=normalized,
        )
    except OSError as exc:
        logger.warning(f"sjwiki resolve failed path={normalized!r}: {exc}")
        return _error_result(
            "read_error",
            f"读取知识库文档失败：{normalized}。",
            path=normalized,
        )

    # Double-check resolved path stays strictly inside resolved_root AND remains a .md file.
    if not resolved_target.is_relative_to(resolved_root):
        logger.warning(f"sjwiki blocked symlink/path escape: {normalized!r}")
        return _error_result(
            "invalid_path",
            "目标路径超出知识库目录边界（含外部符号链接），已拒绝读取。",
            path=normalized,
        )

    if not resolved_target.is_file():
        return _error_result(
            "invalid_path",
            f"目标路径不是可读文件：{normalized}。",
            path=normalized,
        )

    if resolved_target.suffix.lower() != ".md":
        logger.warning(f"sjwiki blocked non-md symlink target: {normalized!r}")
        return _error_result(
            "invalid_path",
            "仅允许读取 .md 格式的 Markdown 文档。",
            path=normalized,
        )

    try:
        size_bytes = resolved_target.stat().st_size
        with open(resolved_target, "rb") as fh:
            raw_bytes = fh.read(MAX_DOC_BYTES + 1)
    except PermissionError:
        return _error_result(
            "read_error",
            f"无权限读取知识库文档：{normalized}。",
            path=normalized,
        )
    except OSError as exc:
        logger.warning(f"sjwiki read failed path={normalized!r}: {exc}")
        return _error_result(
            "read_error",
            f"读取知识库文档失败：{normalized}。",
            path=normalized,
        )

    truncated = len(raw_bytes) > MAX_DOC_BYTES
    if truncated:
        raw_bytes = raw_bytes[:MAX_DOC_BYTES]

    content = raw_bytes.decode("utf-8", errors="replace")
    if truncated:
        content += (
            f"\n\n[注意：文档原始大小为 {size_bytes} 字节，超过单篇 {MAX_DOC_BYTES // 1024}KB 防爆保护上限，"
            "以上仅展示前段内容，请通知管理员拆分过大的 Markdown 文件。]"
        )

    return {
        "ok": True,
        "path": normalized,
        "content": content,
        "truncated": truncated,
        "size_bytes": size_bytes,
    }


def read_wiki_index(*, wiki_dir: Path | str | None = None) -> dict[str, Any]:
    """Read `index.md` from `SJWIKI_DIR` (or explicit `wiki_dir`)."""
    return _read_md_file(
        INDEX_FILENAME,
        wiki_dir=wiki_dir,
        missing_error="index_missing",
        missing_message="私有知识库暂未找到总目录 index.md，请继续使用其他工具或联系管理员补充目录。",
    )


def read_wiki_doc(path: str, *, wiki_dir: Path | str | None = None) -> dict[str, Any]:
    """Direct-read a full `.md` document by relative path inside `SJWIKI_DIR`."""
    return _read_md_file(
        path,
        wiki_dir=wiki_dir,
        missing_error="doc_missing",
    )


def format_wiki_tool_result(result: dict[str, Any]) -> str:
    """Format a structured Wiki read result into clean text for LLM ToolMessages."""
    if not isinstance(result, dict):
        return "[WIKI_UNAVAILABLE: read_error] 知识库返回格式异常。"

    if result.get("ok"):
        doc_path = str(result.get("path") or "").strip()
        content = str(result.get("content") or "")
        if doc_path:
            return f"# Wiki 文档：{doc_path}\n\n{content}".strip()
        return content.strip() or "（文档为空）"

    error_code = str(result.get("error") or "read_error").strip()
    message = str(result.get("message") or "私有知识库暂不可用。").strip()
    return f"[WIKI_UNAVAILABLE: {error_code}] {message}"
