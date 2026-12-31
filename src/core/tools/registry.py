"""工具注册器 - 统一管理所有业务工具"""
from typing import Any, Callable
from src.utils import get_logger

logger = get_logger("sjagent.tools.registry")

_WRITE_EXACT_NAMES = frozenset({
    "sales_print_task",
    "script_call",
    # Keep retired script names classified as writes even when unregistered.
    "oss_upload",
    "run_print_task",
})
_WRITE_SUFFIXES = (
    "_create",
    "_add",
    "_delete",
    "_save",
    "_update",
    "_sync",
    "_transfer",
    "_done",
    "_correct_product",
)


def classify_tool_access(name: str, explicit: str | None = None) -> str:
    """Classify a tool as 'readonly' or 'controlled_write' dynamically."""
    if explicit in ("readonly", "controlled_write"):
        return explicit
    clean = str(name or "").strip()
    if clean in _WRITE_EXACT_NAMES or clean.endswith(_WRITE_SUFFIXES):
        return "controlled_write"
    return "readonly"


class ToolRegistry:
    """
    工具注册中心
    所有业务工具在这里注册，Agent 通过工具名调用
    """

    _tools: dict[str, Callable] = {}
    _descriptions: dict[str, str] = {}
    _access_modes: dict[str, str] = {}

    @classmethod
    def register(
        cls,
        name: str,
        func: Callable,
        description: str = "",
        *,
        access: str | None = None,
    ) -> None:
        """注册一个工具"""
        cls._tools[name] = func
        desc = str(description or "").strip()
        if not desc and getattr(func, "__doc__", None):
            desc = str(func.__doc__).strip().splitlines()[0].strip()
        cls._descriptions[name] = desc
        cls._access_modes[name] = classify_tool_access(name, explicit=access)
        logger.info(f"工具注册: {name}")

    @classmethod
    def get(cls, name: str) -> Callable | None:
        """获取工具"""
        return cls._tools.get(name)

    @classmethod
    def get_description(cls, name: str) -> str:
        """获取工具中文说明"""
        return cls._descriptions.get(name, "")

    @classmethod
    def get_access(cls, name: str) -> str:
        """获取工具读写性质"""
        return cls._access_modes.get(name, classify_tool_access(name))

    @classmethod
    def list_tools(cls) -> list[str]:
        """列出所有已注册工具"""
        return list(cls._tools.keys())

    @classmethod
    def list_tool_metadata(cls) -> list[dict[str, Any]]:
        """运行时动态返回所有已注册工具的元数据（名称、说明、读写性质、模块来源）。"""
        items: list[dict[str, Any]] = []
        for name, func in cls._tools.items():
            module_full = str(getattr(func, "__module__", "") or "")
            module_short = module_full.rsplit(".", 1)[-1] if module_full else "core"
            items.append({
                "name": name,
                "description": cls._descriptions.get(name, ""),
                "access": cls._access_modes.get(name, classify_tool_access(name)),
                "module": module_short,
            })
        return items


def tool(name: str, description: str = "", *, access: str | None = None):
    """
    工具装饰器
    用法:
        @tool("inventory_query", "查询库存")
        def inventory_query(product_id: int):
            ...
    """
    def decorator(func: Callable) -> Callable:
        ToolRegistry.register(name, func, description, access=access)
        return func
    return decorator
