"""Process-local inventory filters for authorized channel sessions only."""
from collections import OrderedDict
from dataclasses import replace
from threading import Lock
from time import monotonic

from src.core.colors import normalize_color
from src.core.inventory_query import InventoryQuery, parse_inventory
from src.core.session import get_current_session_id

TTL = 15 * 60
MAX_SESSIONS = 4096
ALLOWED_POLICIES = frozenset({"internal_readonly", "external_admin"})
_guard = Lock()
_recent: OrderedDict[tuple[str, str], tuple[float, InventoryQuery]] = OrderedDict()


def session_key(policy):
    if policy == "wecom_readonly":
        policy = "internal_readonly"
    sid = get_current_session_id()
    return (policy, sid) if policy in ALLOWED_POLICIES and sid != "default" else None


def _prune(now):
    while _recent and now - next(iter(_recent.values()))[0] >= TTL:
        _recent.popitem(last=False)


def resolve(key, changes):
    if not key:
        return None
    # Both channel adapters hold session_operation_lock across lookup and commit.
    with _guard:
        _prune(monotonic())
        previous = _recent.get(key)
    if not previous:
        return None
    query = previous[1]
    if "color" in changes or "size" in changes:
        if not query.name:
            return None
        # An exact SKU fixes both dimensions. Only a warehouse change keeps it.
        query = replace(query, sku="")
    return replace(query, **changes)


def remember(key, query, rows, *, is_followup=False, similar=False):
    if not key:
        return
    if rows and not similar and query.sku and len({row.get("sku_no") for row in rows}) == 1:
        row = rows[0]
        product = parse_inventory((row.get("title") or "") + " " + (row.get("size_label") or ""))
        query = replace(
            query,
            name=query.name or row.get("series") or product.name,
            size=query.size or product.size,
            color=query.color or normalize_color(row.get("color")) or product.color,
        )
    with _guard:
        now = monotonic()
        _prune(now)
        if rows and (query.name or query.sku):
            _recent.pop(key, None)
            _recent[key] = (now, query)
        elif not is_followup:
            _recent.pop(key, None)
        if len(_recent) > MAX_SESSIONS:
            _recent.popitem(last=False)
