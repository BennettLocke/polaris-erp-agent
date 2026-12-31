"""Read enabled product units from sjagent_core."""

from src.core.tools.registry import tool
from src.engine.native_db import get_native_db_client
from src.utils import get_logger

logger = get_logger("sjagent.tools.db")


def _native_db():
    return get_native_db_client()


@tool("get_unit_list", "查询单位列表")
def get_unit_list() -> list[dict]:
    """Return enabled product units from sjagent_core."""
    try:
        rows = _native_db().query(
            "SELECT id, name, code FROM product_unit WHERE is_enabled=1 ORDER BY id ASC"
        )
        logger.info(f"native unit list returned {len(rows)} rows")
        return rows
    except Exception as e:
        logger.error(f"native unit list failed: {e}")
        return []
