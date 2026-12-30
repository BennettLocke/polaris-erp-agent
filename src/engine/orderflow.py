"""Shared work order search and progress. SQL aliases wo and bp refer to the two 1:1 rows."""
BAG_JOIN = """LEFT JOIN bag_print_workorders bp
    ON bp.source_workflow_order_id=wo.id AND bp.status<>'canceled'"""
UV_PHASE = """CASE WHEN wo.status='completed' OR wo.is_delivered=1 THEN 'done'
    WHEN wo.is_made=1 THEN 'printing' ELSE 'waiting' END"""
OVERALL_PHASE = f"""CASE
    WHEN ({UV_PHASE})='done' THEN
      CASE WHEN bp.status='done' OR (bp.id IS NULL AND COALESCE(wo.is_screen_print,0)=0)
           THEN 'done' ELSE 'partial' END
    WHEN bp.status='done' THEN 'partial'
    WHEN wo.is_made=1 OR bp.status='printing' THEN 'printing'
    ELSE 'waiting' END"""
PROGRESS_FIELDS = f"""wo.status uv_status, wo.updated_at uv_updated, ({UV_PHASE}) uv_phase,
    bp.id bag_id, bp.status bag_status, bp.updated_at bag_updated"""


def literal_like(value: str) -> str:
    """Bind a substring pattern for LIKE %s ESCAPE '='."""
    return "%" + value.replace("=", "==").replace("%", "=%").replace("_", "=_") + "%"


def progress(row, *, admin=False):
    uv = dict(line="uv", id=row["id"], status=row["uv_status"], phase=row["uv_phase"],
              updated_at=str(row["uv_updated"] or ""))
    lines = [uv]
    if admin:
        uv["revision"] = None  # UV uses the existing stage API without a revision.
    if row["bag_id"] is not None or int(row["is_screen_print"] or 0):
        status = row["bag_status"] or "missing"
        bag = dict(line="bag", id=row["bag_id"], status=status, phase=status,
                   updated_at=str(row["bag_updated"] or ""))
        if admin:
            bag["revision"] = row["bag_revision"]
        lines.append(bag)

    complete = sum(item["phase"] == "done" for item in lines)
    if complete == len(lines):
        state, label, summary = "done", "整单已完成", "全部产线已完成"
    elif complete:
        state, label = "partial", "部分完成 1/2"
        if uv["phase"] == "done":
            summary = "礼盒已好，提袋" + {"missing": "待核", "printing": "印刷中", "waiting": "待印刷"}[lines[1]["phase"]]
        else:
            summary = "提袋已好，礼盒" + ("待配送" if uv["phase"] == "printing" else "制作中")
    else:
        state, label = "active", "生产进行中"
        summary = "提袋待核" if lines[-1]["phase"] == "missing" else ""
    return dict(lines=lines, overall_status=state, overall_label=label, overall_summary=summary)
