"""Shared execution for confirmed workflow deletions. Sales stock is untouched."""

from src.core.tools.caller import ToolCaller


def delete_confirmed_workflow_orders(caller: ToolCaller, workflow_ids: list[str]) -> str:
    results = []
    errors = []
    for wid in workflow_ids:
        try:
            result = caller.call("workflow_order_delete", ids=str(wid))
            if isinstance(result, dict) and result.get("error"):
                errors.append(f"{wid}: {result['error']}")
            elif isinstance(result, dict) and result.get("code") not in (None, 0):
                errors.append(f"{wid}: {result.get('msg', result)}")
            else:
                results.append(str(wid))
        except Exception as e:
            errors.append(f"{wid}: {str(e)}")

    lines = []
    if results:
        lines.append(f"已删除 {len(results)} 个工作流订单：{'、'.join(results)}。")
    if errors:
        lines.append("以下删除失败：")
        lines.extend(errors)
    return "\n".join(lines) if lines else "没有执行删除。"
