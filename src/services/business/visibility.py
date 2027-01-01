"""Shared projection for operational clients and agent lookups."""

_PRIVATE_FIELDS = frozenset(
    """
    cost_price cost_price_snapshot unit_cost purchase_price profit gross_profit
    latest_order_at latest_order_amount year_amount year_order_count month1_amount month3_amount
    wallet_amount debt_amount balance_amount credit_amount debt normal_debt monthly_debt credit
    opening_amount opening_remaining opening_paid opening_balance total_debt
    sales_count sales_amount total_sales sold_qty latest_sales_at
""".split()
)


def _manufacturer_field(key):
    name = str(key).lower()
    return name in {"manufacturer", "manufacturers", "supplier", "suppliers", "default_supplier"} or name.startswith(
        ("default_supplier_", "manufacturer_", "supplier_")
    )


def _project(value, private):
    if isinstance(value, (list, tuple)):
        return [_project(item, private) for item in value]
    if isinstance(value, dict):
        return {
            key: _project(item, private)
            for key, item in value.items()
            if key not in private and not _manufacturer_field(key)
        }
    return value


def public_product_payload(value):
    return _project(value, ())


def operational_payload(value):
    return _project(value, _PRIVATE_FIELDS)
